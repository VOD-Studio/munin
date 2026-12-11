pub mod admin;
pub mod reports;

use std::time::Duration;

use anyhow::{Context, Result};
use sqlx::{
    PgPool,
    migrate::Migrator,
    postgres::{PgConnectOptions, PgPoolOptions},
};

static MIGRATIONS: Migrator = sqlx::migrate!();

pub fn pool(options: PgConnectOptions, max_connections: u32) -> PgPool {
    PgPoolOptions::new()
        .max_connections(max_connections)
        .acquire_timeout(Duration::from_secs(2))
        .connect_lazy_with(options)
}

pub async fn migrate(options: PgConnectOptions) -> Result<()> {
    let pool = pool(options, 1);
    MIGRATIONS
        .run(&pool)
        .await
        .context("could not apply Munin migrations")
}

pub async fn schema_ready(pool: &PgPool) -> bool {
    let result = sqlx::query_as::<_, (i64, Vec<u8>, bool)>(
        "SELECT version, checksum, success FROM _sqlx_migrations ORDER BY version",
    )
    .fetch_all(pool)
    .await;

    let Ok(applied) = result else {
        return false;
    };
    let expected = MIGRATIONS.iter();
    applied.len() == expected.len()
        && applied
            .into_iter()
            .zip(expected)
            .all(|((version, checksum, success), migration)| {
                success && version == migration.version && checksum == migration.checksum.as_ref()
            })
}
