use std::{
    collections::BTreeMap,
    env,
    fs::OpenOptions,
    io::Read,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, bail, ensure};
use object::{Architecture, Object, ObjectSection};
use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::{config, db, report::valid_release_id};

mod resolve;
pub mod worker;

pub use resolve::resolve_command;

#[derive(Clone, Copy, Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Native,
    Arkts,
}

impl Kind {
    fn parse(value: &str) -> Result<Self> {
        match value {
            "native" => Ok(Self::Native),
            "arkts" => Ok(Self::Arkts),
            _ => bail!("symbol kind must be native or arkts"),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Native => "native",
            Self::Arkts => "arkts",
        }
    }
}

pub async fn register(project: &str, kind: &str, abi: &str, key: &str, sha256: &str) -> Result<()> {
    let kind = Kind::parse(kind)?;
    let architecture = match abi {
        "arm64-v8a" => Architecture::Aarch64,
        "x86_64" => Architecture::X86_64,
        _ => bail!("unsupported symbol ABI"),
    };
    let root = env::var_os("MUNIN_SYMBOL_DIR")
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .context("MUNIN_SYMBOL_DIR must be set")?;
    let bytes = read_artifact(&root, kind, sha256)?;
    match kind {
        Kind::Native => validate_native(&bytes, architecture, key)?,
        Kind::Arkts => {
            ensure!(valid_release_id(key), "invalid release ID");
            validate_source_maps(&bytes)?;
        }
    }

    let pool = db::pool(config::database_options()?, 1);
    let mut tx = pool
        .begin()
        .await
        .context("could not open symbol registration")?;
    sqlx::query("SET LOCAL statement_timeout = '3s'")
        .execute(&mut *tx)
        .await?;
    let project_id: i64 = sqlx::query_scalar("SELECT id FROM projects WHERE slug = $1")
        .bind(project)
        .fetch_optional(&mut *tx)
        .await?
        .context("unknown project")?;
    let inserted = sqlx::query(
        "INSERT INTO symbol_artifacts (project_id, kind, abi, build_key, sha256)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (project_id, kind, abi, build_key) DO NOTHING",
    )
    .bind(project_id)
    .bind(kind.as_str())
    .bind(abi)
    .bind(key)
    .bind(sha256)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    let stored: String = sqlx::query_scalar(
        "SELECT sha256 FROM symbol_artifacts
         WHERE project_id = $1 AND kind = $2 AND abi = $3 AND build_key = $4",
    )
    .bind(project_id)
    .bind(kind.as_str())
    .bind(abi)
    .bind(key)
    .fetch_one(&mut *tx)
    .await?;
    ensure!(
        stored == sha256,
        "symbol build key already has a different digest"
    );
    if inserted != 0 {
        worker::reschedule(&mut tx, project_id, kind, abi, key).await?;
    }
    tx.commit().await?;
    Ok(())
}

fn read_artifact(root: &Path, kind: Kind, sha256: &str) -> Result<Vec<u8>> {
    ensure!(
        sha256.len() == 64
            && sha256
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')),
        "expected a lowercase SHA-256 digest"
    );
    let max_bytes = match kind {
        Kind::Native => 256 * 1024 * 1024,
        Kind::Arkts => 32 * 1024 * 1024,
    };
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options
        .open(root.join(sha256))
        .context("symbol file is unavailable")?;
    let metadata = file.metadata()?;
    ensure!(metadata.is_file(), "symbol file must be a regular file");
    ensure!(
        metadata.len() <= max_bytes,
        "symbol file exceeds the size limit"
    );
    let mut bytes = Vec::new();
    file.take(max_bytes + 1).read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() as u64 <= max_bytes,
        "symbol file exceeds the size limit"
    );
    ensure!(
        hex::encode(Sha256::digest(&bytes)) == sha256,
        "symbol file SHA-256 mismatch"
    );
    Ok(bytes)
}

fn validate_native(bytes: &[u8], architecture: Architecture, key: &str) -> Result<()> {
    let elf = object::File::parse(bytes).context("invalid ELF debug file")?;
    ensure!(
        elf.format() == object::BinaryFormat::Elf && elf.architecture() == architecture,
        "ELF does not match the symbol ABI"
    );
    let id = elf.build_id()?.context("ELF has no GNU Build ID")?;
    ensure!(
        (4..=64).contains(&id.len()) && hex::encode(id) == key,
        "ELF Build ID does not match the build key"
    );
    ensure!(
        [".debug_info", ".debug_line"].iter().all(|name| {
            elf.section_by_name(name)
                .is_some_and(|section| section.size() > 0)
                || elf
                    .section_by_name(&name.replace(".debug_", ".zdebug_"))
                    .is_some_and(|section| section.size() > 0)
        }),
        "ELF has no DWARF line information"
    );
    Ok(())
}

#[derive(Deserialize)]
struct SourceMap<'a> {
    version: u32,
    sources: Vec<String>,
    mappings: &'a str,
}

fn validate_source_maps(bytes: &[u8]) -> Result<()> {
    let maps: BTreeMap<String, SourceMap<'_>> =
        serde_json::from_slice(bytes).context("invalid merged ArkTS source map")?;
    ensure!(
        !maps.is_empty()
            && maps.values().all(|map| map.version == 3)
            && maps
                .values()
                .any(|map| !map.sources.is_empty() && !map.mappings.is_empty()),
        "expected a DevEco sourceMaps.map with v3 mappings"
    );
    Ok(())
}
