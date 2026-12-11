use std::{
    collections::BTreeMap,
    future::Future,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, PgConnection, PgPool, types::Json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use uuid::Uuid;

use super::{
    Kind,
    resolve::{Resolution, ResolvedFrame, Target, WIRE_LIMIT},
};
use crate::{
    db::reports::ensure_issue,
    report::{Build, Frame},
};

const IDLE: Duration = Duration::from_secs(2);
const TOOL_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(FromRow)]
struct Job {
    project_id: i64,
    event_id: Uuid,
    incident_id: Uuid,
    kind: String,
    process: String,
    token: Uuid,
    build: Json<Build>,
    frames: Json<Vec<Frame>>,
    symbolized_frames: Json<Vec<ResolvedFrame>>,
}

pub async fn run(pool: PgPool, root: PathBuf, stopped: impl Future<Output = ()>) {
    tokio::select! {
        biased;
        () = stopped => {}
        () = work(pool, root) => {}
    }
}

async fn work(pool: PgPool, root: PathBuf) {
    loop {
        match process_one(&pool, &root).await {
            Ok(true) => continue,
            Ok(false) => {}
            Err(_) => tracing::warn!("symbolication job could not be completed"),
        }
        tokio::time::sleep(IDLE).await;
    }
}

async fn process_one(pool: &PgPool, root: &Path) -> Result<bool> {
    let token = Uuid::new_v4();
    let job = sqlx::query_as::<_, Job>(
        "WITH next AS (
             SELECT r.project_id, r.event_id FROM reports r
             JOIN incidents i ON (i.project_id, i.id) = (r.project_id, r.incident_id)
             WHERE r.symbol_next_at <= now() AND i.expires_at > now()
               AND (r.symbol_lease_until IS NULL OR r.symbol_lease_until <= now())
             ORDER BY r.symbol_next_at, r.project_id, r.event_id
             LIMIT 1 FOR UPDATE OF r SKIP LOCKED
         )
         UPDATE reports r SET symbol_token = $1, symbol_lease_until = now() + interval '45 seconds'
         FROM next WHERE (r.project_id, r.event_id) = (next.project_id, next.event_id)
         RETURNING r.project_id, r.event_id, r.incident_id, r.kind, r.process,
                   r.symbol_token AS token, r.build, r.frames, r.symbolized_frames",
    )
    .bind(token)
    .fetch_optional(pool)
    .await?;
    let Some(mut job) = job else { return Ok(false) };
    let (targets, eligible) = targets(pool, &job).await?;
    let registered: usize = targets.iter().map(|target| target.frames.len()).sum();
    let resolved = if targets.is_empty() {
        Resolution {
            frames: Vec::new(),
            retry: false,
        }
    } else {
        match tokio::time::timeout(TOOL_TIMEOUT, run_resolver(root, targets)).await {
            Ok(Ok(resolved)) => resolved,
            _ => {
                tracing::warn!("symbolication tool failed");
                // Preserve prior results when the tool is interrupted or unavailable.
                finish(pool, &job, None, true, "missing").await?;
                return Ok(true);
            }
        }
    };
    let mut frames: BTreeMap<_, _> = std::mem::take(&mut job.symbolized_frames.0)
        .into_iter()
        .map(|frame| (frame.index, frame))
        .collect();
    frames.extend(
        resolved
            .frames
            .into_iter()
            .map(|frame| (frame.index, frame)),
    );
    let status = if eligible == 0 {
        "unavailable"
    } else if frames.is_empty() {
        "missing"
    } else if frames.len() == job.frames.len() {
        "resolved"
    } else {
        "partial"
    };
    let retry = registered < eligible || resolved.retry;
    finish(
        pool,
        &job,
        Some(frames.into_values().collect()),
        retry,
        status,
    )
    .await?;
    Ok(true)
}

async fn targets(pool: &PgPool, job: &Job) -> Result<(Vec<Target>, usize)> {
    let mut frames = BTreeMap::<(String, String), Vec<_>>::new();
    for (index, frame) in job.frames.iter().enumerate() {
        let (kind, key) = match frame {
            Frame::Native {
                elf_build_id: Some(key),
                ..
            } => ("native", key.as_str()),
            Frame::Arkts { .. } if let Some(key) = job.build.release_id.as_deref() => {
                ("arkts", key)
            }
            _ => continue,
        };
        frames
            .entry((kind.to_owned(), key.to_owned()))
            .or_default()
            .push((index, frame.clone()));
    }
    let eligible = frames.values().map(Vec::len).sum();
    if frames.is_empty() {
        return Ok((Vec::new(), eligible));
    }

    let keys: Vec<_> = frames.keys().map(|(_, key)| key.as_str()).collect();
    let artifacts = sqlx::query_as::<_, (String, String, String)>(
        "SELECT kind, build_key, sha256 FROM symbol_artifacts
         WHERE project_id = $1 AND abi = $2 AND build_key = ANY($3)",
    )
    .bind(job.project_id)
    .bind(job.build.abi.as_str())
    .bind(&keys)
    .fetch_all(pool)
    .await?;
    let mut targets = Vec::new();
    for (kind, key, sha256) in artifacts {
        let artifact_kind = Kind::parse(&kind)?;
        if let Some(frames) = frames.remove(&(kind, key)) {
            targets.push(Target {
                kind: artifact_kind,
                sha256,
                frames,
            });
        }
    }
    Ok((targets, eligible))
}

async fn run_resolver(root: &Path, targets: Vec<Target>) -> Result<Resolution> {
    let input = serde_json::to_vec(&targets)?;
    let mut child = tokio::process::Command::new(std::env::current_exe()?)
        .args(["symbols", "resolve"])
        .arg(root)
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    let mut stdin = child
        .stdin
        .take()
        .context("symbol input pipe is unavailable")?;
    let mut stdout = child
        .stdout
        .take()
        .context("symbol output pipe is unavailable")?
        .take(WIRE_LIMIT + 1);
    stdin.write_all(&input).await?;
    drop(stdin);
    let mut output = Vec::new();
    stdout.read_to_end(&mut output).await?;
    ensure!(
        output.len() as u64 <= WIRE_LIMIT,
        "symbol output exceeds the size limit"
    );
    ensure!(
        child.wait().await?.success(),
        "symbol tool returned an error"
    );
    Ok(serde_json::from_slice(&output)?)
}

async fn finish(
    pool: &PgPool,
    job: &Job,
    frames: Option<Vec<ResolvedFrame>>,
    retry: bool,
    status: &str,
) -> Result<()> {
    let fingerprint = frames
        .as_deref()
        .map(|frames| symbol_fingerprint(job, frames))
        .transpose()?
        .flatten();
    let mut tx = pool.begin().await?;
    let representative = if fingerprint.is_some() {
        sqlx::query_scalar::<_, Option<Uuid>>(
            "SELECT representative_event_id FROM incidents
             WHERE project_id = $1 AND id = $2 AND expires_at > now()
             FOR UPDATE",
        )
        .bind(job.project_id)
        .bind(job.incident_id)
        .fetch_optional(&mut *tx)
        .await?
        .flatten()
    } else {
        None
    };
    let updated = sqlx::query(
        "UPDATE reports
         SET symbol_status = CASE WHEN $4::jsonb IS NULL AND symbol_status IN ('resolved', 'partial')
                                  THEN symbol_status ELSE $6 END,
             symbolized_frames = COALESCE($4, symbolized_frames),
             symbol_next_at = CASE WHEN $5 THEN now() + interval '1 minute' ELSE NULL END,
             symbol_lease_until = NULL, symbol_token = NULL
         WHERE project_id = $1 AND event_id = $2 AND symbol_token = $3 AND symbol_lease_until > clock_timestamp()",
    )
    .bind(job.project_id)
    .bind(job.event_id)
    .bind(job.token)
    .bind(frames.map(Json))
    .bind(retry)
    .bind(status)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() == 1
        && representative == Some(job.event_id)
        && let Some(fingerprint) = fingerprint
    {
        let issue = ensure_issue(&mut tx, job.project_id, 2, &fingerprint, &job.kind).await?;
        sqlx::query("UPDATE incidents SET issue_id = $3 WHERE project_id = $1 AND id = $2")
            .bind(job.project_id)
            .bind(job.incident_id)
            .bind(issue)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(())
}

fn symbol_fingerprint(job: &Job, frames: &[ResolvedFrame]) -> Result<Option<[u8; 32]>> {
    let wanted = job.frames.len().min(3);
    if wanted == 0 || frames.len() < wanted {
        return Ok(None);
    }
    let mut identities = Vec::with_capacity(wanted);
    for (index, (collected, resolved)) in job.frames.iter().zip(frames).take(wanted).enumerate() {
        let Some(name) = resolved.name.as_deref().filter(|_| resolved.index == index) else {
            return Ok(None);
        };
        match collected {
            Frame::Native { module, .. } => identities.push(("native", module.as_str(), name)),
            Frame::Arkts { .. } => identities.push(("arkts", resolved.file.as_str(), name)),
            Frame::Go { .. } => return Ok(None),
        }
    }
    let bytes = serde_json::to_vec(&(&job.kind, &job.process, identities))?;
    Ok(Some(Sha256::digest(bytes).into()))
}

pub(super) async fn reschedule(
    connection: &mut PgConnection,
    project_id: i64,
    kind: Kind,
    abi: &str,
    key: &str,
) -> Result<()> {
    sqlx::query(
        "UPDATE reports SET symbol_next_at = now()
         WHERE project_id = $1 AND build ->> 'abi' = $2
           AND symbol_status IN ('missing', 'partial') AND symbol_token IS NULL
           AND CASE $3
                 WHEN 'native' THEN frames @> jsonb_build_array(jsonb_build_object('type', 'native', 'elf_build_id', $4::text))
                 ELSE build ->> 'release_id' = $4 AND frames @> '[{\"type\":\"arkts\"}]'::jsonb
               END",
    )
    .bind(project_id)
    .bind(abi)
    .bind(kind.as_str())
    .bind(key)
    .execute(connection)
    .await?;
    Ok(())
}
