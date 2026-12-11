mod admin;
mod reports;

use std::time::Duration;

use axum::{
    Router,
    extract::{MatchedPath, State},
    http::{Request, StatusCode},
    routing::{get, post},
};
use sqlx::PgPool;
use tower_http::{timeout::TimeoutLayer, trace::TraceLayer};

use crate::db;

pub fn public(pool: PgPool) -> Router {
    let ingestion = Router::new()
        .route("/v1/projects/{project}/reports", post(reports::ingest))
        .layer(axum::extract::DefaultBodyLimit::max(64 * 1024));
    http_layers(
        Router::new()
            .route("/livez", get(livez))
            .merge(ingestion)
            .with_state(reports::IngestState::new(pool)),
    )
}

pub fn internal(pool: PgPool) -> Router {
    http_layers(
        Router::new()
            .route("/readyz", get(readyz))
            .with_state(pool.clone())
            .nest("/api/admin/v1", admin::router(pool)),
    )
}

fn http_layers(router: Router) -> Router {
    router
        .layer(TimeoutLayer::with_status_code(
            StatusCode::SERVICE_UNAVAILABLE,
            Duration::from_secs(8),
        ))
        .layer(
            TraceLayer::new_for_http()
                .make_span_with(|request: &Request<_>| {
                    let route = request
                        .extensions()
                        .get::<MatchedPath>()
                        .map_or("<unmatched>", MatchedPath::as_str);
                    tracing::info_span!("http", route)
                })
                .on_response(
                    tower_http::trace::DefaultOnResponse::new().level(tracing::Level::INFO),
                ),
        )
}

async fn livez() -> &'static str {
    "ok"
}

async fn readyz(State(pool): State<PgPool>) -> StatusCode {
    if matches!(
        tokio::time::timeout(Duration::from_secs(2), db::schema_ready(&pool)).await,
        Ok(true)
    ) {
        StatusCode::NO_CONTENT
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    }
}

fn valid_project(project: &str) -> bool {
    let bytes = project.as_bytes();
    bytes.len() <= 48
        && bytes.first().is_some_and(u8::is_ascii_lowercase)
        && bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}
