use axum::{
    Json, Router,
    extract::{Path, Query, Request, State},
    http::{HeaderValue, StatusCode, header},
    middleware::{Next, from_fn},
    response::Response,
    routing::get,
};
use serde::Deserialize;
use serde_json::Value;
use sqlx::PgPool;
use time::{OffsetDateTime, format_description::well_known::Rfc3339};
use uuid::Uuid;

use crate::{
    db::admin::{self, IssueFilters},
    report::{Kind, Process},
};

type Result<T> = std::result::Result<T, StatusCode>;

pub fn router(pool: PgPool) -> Router {
    Router::new()
        .route("/projects/{project}/issues", get(issues))
        .route("/projects/{project}/issues/{issue}", get(issue))
        .route(
            "/projects/{project}/issues/{issue}/incidents/{incident}",
            get(incident),
        )
        .with_state(pool)
        .layer(from_fn(no_store))
}

async fn no_store(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Sort {
    Count,
    Recent,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListQuery {
    range: Option<i32>,
    kind: Option<Kind>,
    process: Option<Process>,
    version: Option<String>,
    q: Option<String>,
    sort: Option<Sort>,
    after: Option<String>,
    before: Option<String>,
}

async fn issues(
    State(pool): State<PgPool>,
    Path(project): Path<String>,
    Query(query): Query<ListQuery>,
) -> Result<Json<Value>> {
    check_project(&project)?;
    let days = query.range.unwrap_or(7);
    let search = query.q.as_deref().map(str::trim).filter(|q| !q.is_empty());
    if !matches!(days, 1 | 3 | 7)
        || search.is_some_and(|q| q.chars().count() > 120)
        || query
            .version
            .as_ref()
            .is_some_and(|version| version.len() > 48 || semver::Version::parse(version).is_err())
        || (query.after.is_some() && query.before.is_some())
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    let filters = IssueFilters {
        days,
        kind: query.kind.map(Kind::as_str),
        process: query.process.map(Process::as_str),
        version: query.version.as_deref(),
        search,
        recent: matches!(query.sort, Some(Sort::Recent)),
        cursor: query
            .after
            .as_deref()
            .or(query.before.as_deref())
            .map(list_cursor)
            .transpose()?,
        previous: query.before.is_some(),
    };
    found(admin::issues(&pool, &project, filters).await)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TimelineQuery {
    after: Option<String>,
}

async fn issue(
    State(pool): State<PgPool>,
    Path((project, issue)): Path<(String, String)>,
    Query(query): Query<TimelineQuery>,
) -> Result<Json<Value>> {
    check_project(&project)?;
    let id = issue_id(&issue)?;
    let after = query.after.as_deref().map(timeline_cursor).transpose()?;
    found(admin::issue(&pool, &project, id, after).await)
}

async fn incident(
    State(pool): State<PgPool>,
    Path((project, issue, incident)): Path<(String, String, Uuid)>,
) -> Result<Json<Value>> {
    check_project(&project)?;
    issue_id(&issue)?;
    found(admin::incident(&pool, &project, incident).await)
}

fn check_project(project: &str) -> Result<()> {
    super::valid_project(project)
        .then_some(())
        .ok_or(StatusCode::NOT_FOUND)
}

fn found(result: sqlx::Result<Option<Value>>) -> Result<Json<Value>> {
    result
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
        .map(Json)
        .ok_or(StatusCode::NOT_FOUND)
}

fn issue_id(raw: &str) -> Result<i64> {
    raw.strip_prefix("ARK-")
        .and_then(positive)
        .ok_or(StatusCode::NOT_FOUND)
}

fn positive(raw: &str) -> Option<i64> {
    raw.parse().ok().filter(|value| *value > 0)
}

fn list_cursor(raw: &str) -> Result<(i64, i64, i64)> {
    let mut keys = raw.split('.');
    let (Some(first), Some(second), Some(id), None) =
        (keys.next(), keys.next(), keys.next(), keys.next())
    else {
        return Err(StatusCode::BAD_REQUEST);
    };
    positive(first)
        .zip(positive(second))
        .zip(positive(id))
        .map(|((first, second), id)| (first, second, id))
        .ok_or(StatusCode::BAD_REQUEST)
}

fn timeline_cursor(raw: &str) -> Result<(OffsetDateTime, Uuid)> {
    let (time, id) = raw.split_once('~').ok_or(StatusCode::BAD_REQUEST)?;
    OffsetDateTime::parse(time, &Rfc3339)
        .ok()
        .zip(Uuid::parse_str(id).ok())
        .ok_or(StatusCode::BAD_REQUEST)
}
