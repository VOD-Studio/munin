use anyhow::Result;
use sqlx::{FromRow, PgConnection, PgPool, types::Json};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use crate::report::{Kind, Report};

pub enum Admission {
    Accepted,
    Duplicate,
    Conflict,
    UnknownProject,
    Paused,
}

#[derive(FromRow)]
struct Incident {
    id: Uuid,
    occurred_at: OffsetDateTime,
    app_version: String,
    release_id: Option<String>,
    abi: String,
    representative_event_id: Option<Uuid>,
}

pub async fn admit(pool: &PgPool, slug: &str, report: &Report) -> Result<Admission> {
    let digest = report.digest()?;
    let mut tx = pool.begin().await?;
    sqlx::query("SET LOCAL statement_timeout = '3s'")
        .execute(&mut *tx)
        .await?;
    let project =
        sqlx::query_as::<_, (i64, bool)>("SELECT id, ingest_enabled FROM projects WHERE slug = $1")
            .bind(slug)
            .fetch_optional(&mut *tx)
            .await?;
    let project_id = match project {
        None => return Ok(Admission::UnknownProject),
        Some((_, false)) => return Ok(Admission::Paused),
        Some((id, true)) => id,
    };

    if let Some(stored) = stored_digest(&mut tx, project_id, report.event_id).await? {
        return Ok(compare_digest(&stored, &digest));
    }

    let incident = report_incident(&mut tx, project_id, report).await?;
    let inserted = sqlx::query_scalar::<_, Uuid>(
        "INSERT INTO reports
            (project_id, event_id, incident_id, kind, source, process, occurred_at,
             payload_digest, build, signal, frames)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (project_id, event_id) DO NOTHING
         RETURNING event_id",
    )
    .bind(project_id)
    .bind(report.event_id)
    .bind(incident.id)
    .bind(report.kind.as_str())
    .bind(report.source.as_str())
    .bind(report.process.as_str())
    .bind(report.occurred_at)
    .bind(digest.as_slice())
    .bind(Json(&report.build))
    .bind(report.signal.as_ref().map(Json))
    .bind(Json(&report.frames))
    .fetch_optional(&mut *tx)
    .await?;

    if inserted.is_none() {
        let stored = stored_digest(&mut tx, project_id, report.event_id)
            .await?
            .ok_or_else(|| anyhow::anyhow!("concurrent report disappeared"))?;
        tx.rollback().await?;
        return Ok(compare_digest(&stored, &digest));
    }

    if incident.representative_event_id.is_none() || report.kind == Kind::GoPanic {
        let issue_id = report_issue(&mut tx, project_id, report).await?;
        sqlx::query(
            "UPDATE incidents SET issue_id = $3, representative_event_id = $4,
                 occurred_at = LEAST(occurred_at, $5)
             WHERE project_id = $1 AND id = $2",
        )
        .bind(project_id)
        .bind(incident.id)
        .bind(issue_id)
        .bind(report.event_id)
        .bind(report.occurred_at)
        .execute(&mut *tx)
        .await?;
    } else if report.occurred_at < incident.occurred_at {
        sqlx::query("UPDATE incidents SET occurred_at = $3 WHERE project_id = $1 AND id = $2")
            .bind(project_id)
            .bind(incident.id)
            .bind(report.occurred_at)
            .execute(&mut *tx)
            .await?;
    }

    tx.commit().await?;
    Ok(Admission::Accepted)
}

async fn stored_digest(
    connection: &mut PgConnection,
    project_id: i64,
    event_id: Uuid,
) -> sqlx::Result<Option<Vec<u8>>> {
    sqlx::query_scalar("SELECT payload_digest FROM reports WHERE project_id = $1 AND event_id = $2")
        .bind(project_id)
        .bind(event_id)
        .fetch_optional(connection)
        .await
}

fn compare_digest(stored: &[u8], incoming: &[u8; 32]) -> Admission {
    if stored == incoming {
        Admission::Duplicate
    } else {
        Admission::Conflict
    }
}

async fn report_incident(
    connection: &mut PgConnection,
    project_id: i64,
    report: &Report,
) -> Result<Incident> {
    if let Some(key) = report.incident_id {
        let linked = lock_incident(connection, project_id, report, key, true).await?;
        let compatible = linked.app_version == report.build.app_version
            && linked.abi == report.build.abi.as_str()
            && (linked.release_id.is_none()
                || report.build.release_id.is_none()
                || linked.release_id == report.build.release_id)
            && (linked.occurred_at - report.occurred_at).abs() <= Duration::seconds(15);

        if compatible {
            let same_kind: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM reports
                 WHERE project_id = $1 AND incident_id = $2 AND kind = $3)",
            )
            .bind(project_id)
            .bind(linked.id)
            .bind(report.kind.as_str())
            .fetch_one(&mut *connection)
            .await?;
            if !same_kind {
                return Ok(linked);
            }
        }
    }

    Ok(lock_incident(connection, project_id, report, report.event_id, false).await?)
}

async fn lock_incident(
    connection: &mut PgConnection,
    project_id: i64,
    report: &Report,
    key: Uuid,
    correlated: bool,
) -> sqlx::Result<Incident> {
    sqlx::query(
        "INSERT INTO incidents
            (project_id, association_key, correlated, app_version, release_id, abi, occurred_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (project_id, correlated, association_key) DO NOTHING",
    )
    .bind(project_id)
    .bind(key)
    .bind(correlated)
    .bind(&report.build.app_version)
    .bind(&report.build.release_id)
    .bind(report.build.abi.as_str())
    .bind(report.occurred_at)
    .execute(&mut *connection)
    .await?;

    sqlx::query_as(
        "SELECT id, occurred_at, app_version, release_id, abi, representative_event_id
         FROM incidents
         WHERE project_id = $1 AND association_key = $2 AND correlated = $3
         FOR UPDATE",
    )
    .bind(project_id)
    .bind(key)
    .bind(correlated)
    .fetch_one(connection)
    .await
}

async fn report_issue(
    connection: &mut PgConnection,
    project_id: i64,
    report: &Report,
) -> Result<i64> {
    let fingerprint = report.fingerprint()?;
    Ok(ensure_issue(
        connection,
        project_id,
        1,
        &fingerprint,
        report.kind.as_str(),
    )
    .await?)
}

pub async fn ensure_issue(
    connection: &mut PgConnection,
    project_id: i64,
    version: i16,
    fingerprint: &[u8; 32],
    kind: &str,
) -> sqlx::Result<i64> {
    let inserted: Option<i64> = sqlx::query_scalar(
        "INSERT INTO issues (project_id, fingerprint_version, fingerprint, kind)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (project_id, fingerprint_version, fingerprint) DO NOTHING
         RETURNING id",
    )
    .bind(project_id)
    .bind(version)
    .bind(fingerprint.as_slice())
    .bind(kind)
    .fetch_optional(&mut *connection)
    .await?;
    if let Some(id) = inserted {
        return Ok(id);
    }

    sqlx::query_scalar(
        "SELECT id FROM issues WHERE project_id = $1 AND fingerprint_version = $2 AND fingerprint = $3",
    )
    .bind(project_id)
    .bind(version)
    .bind(fingerprint.as_slice())
    .fetch_one(connection)
    .await
}
