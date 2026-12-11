use serde_json::Value;
use sqlx::{PgPool, Postgres, Transaction, query_scalar};
use time::OffsetDateTime;
use uuid::Uuid;

pub struct IssueFilters<'a> {
    pub days: i32,
    pub kind: Option<&'a str>,
    pub process: Option<&'a str>,
    pub version: Option<&'a str>,
    pub search: Option<&'a str>,
    pub recent: bool,
    pub cursor: Option<(i64, i64, i64)>,
    pub previous: bool,
}

pub async fn issues(
    pool: &PgPool,
    project: &str,
    filters: IssueFilters<'_>,
) -> sqlx::Result<Option<Value>> {
    let mut tx = begin_read(pool).await?;
    let result = query_scalar(include_str!("admin/issue-list.sql"))
        .bind(project)
        .bind(filters.days)
        .bind(filters.kind)
        .bind(filters.process)
        .bind(filters.version)
        .bind(filters.search)
        .bind(filters.recent)
        .bind(filters.cursor.map(|key| key.0))
        .bind(filters.cursor.map(|key| key.1))
        .bind(filters.cursor.map(|key| key.2))
        .bind(filters.previous)
        .fetch_optional(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(result)
}

pub async fn issue(
    pool: &PgPool,
    project: &str,
    issue_id: i64,
    cursor: Option<(OffsetDateTime, Uuid)>,
) -> sqlx::Result<Option<Value>> {
    let mut tx = begin_read(pool).await?;
    let result = query_scalar(include_str!("admin/issue.sql"))
        .bind(project)
        .bind(issue_id)
        .bind(cursor.map(|key| key.0))
        .bind(cursor.map(|key| key.1))
        .fetch_optional(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(result)
}

pub async fn incident(
    pool: &PgPool,
    project: &str,
    issue_id: i64,
    incident_id: Uuid,
) -> sqlx::Result<Option<Value>> {
    let mut tx = begin_read(pool).await?;
    let result = query_scalar(include_str!("admin/incident.sql"))
        .bind(project)
        .bind(issue_id)
        .bind(incident_id)
        .fetch_optional(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(result)
}

async fn begin_read(pool: &PgPool) -> sqlx::Result<Transaction<'_, Postgres>> {
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION READ ONLY")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SET LOCAL statement_timeout = '3s'")
        .execute(&mut *tx)
        .await?;
    Ok(tx)
}
