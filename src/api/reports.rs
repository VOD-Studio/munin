use std::sync::Arc;

use axum::{
    Json,
    body::Bytes,
    extract::{FromRequest, Path, Request, State},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::Serialize;
use sqlx::PgPool;
use time::OffsetDateTime;
use tokio::sync::Semaphore;
use uuid::Uuid;

use crate::{
    db::reports::{self, Admission},
    report::Report,
};

#[derive(Clone)]
pub(super) struct IngestState {
    pool: PgPool,
    slots: Arc<Semaphore>,
}

impl IngestState {
    pub(super) fn new(pool: PgPool) -> Self {
        Self {
            pool,
            slots: Arc::new(Semaphore::new(32)),
        }
    }
}

#[derive(Serialize)]
struct Ack {
    schema_version: u16,
    event_id: Uuid,
    status: &'static str,
}

#[derive(Serialize)]
struct Rejection {
    code: &'static str,
    request_id: Uuid,
}

pub(super) async fn ingest(
    State(state): State<IngestState>,
    Path(project): Path<String>,
    request: Request,
) -> Response {
    if !valid_project(&project) {
        return reject(StatusCode::NOT_FOUND, "unknown_project");
    }
    if !is_json(&request) {
        return reject(StatusCode::UNSUPPORTED_MEDIA_TYPE, "unsupported_media_type");
    }
    let Ok(_slot) = state.slots.try_acquire() else {
        return reject(StatusCode::TOO_MANY_REQUESTS, "ingest_busy");
    };
    let body = match Bytes::from_request(request, &state).await {
        Ok(body) => body,
        Err(error) => {
            let status = error.status();
            let code = if status == StatusCode::PAYLOAD_TOO_LARGE {
                "report_too_large"
            } else {
                "invalid_body"
            };
            return reject(status, code);
        }
    };
    let mut report = match decode_report(&body) {
        Ok(report) => report,
        Err((status, code)) => return reject(status, code),
    };
    if let Err(code) = report.normalize(OffsetDateTime::now_utc()) {
        return reject(StatusCode::UNPROCESSABLE_ENTITY, code);
    }
    match reports::admit(&state.pool, &project, &report).await {
        Ok(Admission::Accepted) => ack(StatusCode::CREATED, report.event_id, "accepted"),
        Ok(Admission::Duplicate) => ack(StatusCode::OK, report.event_id, "duplicate"),
        Ok(Admission::Conflict) => reject(StatusCode::CONFLICT, "event_id_conflict"),
        Ok(Admission::UnknownProject) => reject(StatusCode::NOT_FOUND, "unknown_project"),
        Ok(Admission::Paused) => reject(StatusCode::SERVICE_UNAVAILABLE, "ingest_paused"),
        Err(_) => reject(StatusCode::SERVICE_UNAVAILABLE, "storage_unavailable"),
    }
}

fn decode_report(body: &[u8]) -> Result<Report, (StatusCode, &'static str)> {
    match serde_json::from_slice(body) {
        Ok(report) => Ok(report),
        Err(error)
            if error.is_data()
                && serde_json::from_slice::<&serde_json::value::RawValue>(body).is_ok() =>
        {
            Err((StatusCode::UNPROCESSABLE_ENTITY, "invalid_report_fields"))
        }
        Err(_) => Err((StatusCode::BAD_REQUEST, "invalid_json")),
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

fn is_json(request: &Request) -> bool {
    request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|media_type| media_type.trim().eq_ignore_ascii_case("application/json"))
        && request
            .headers()
            .get_all(header::CONTENT_ENCODING)
            .iter()
            .all(|value| value.as_bytes().eq_ignore_ascii_case(b"identity"))
}

fn ack(http_status: StatusCode, event_id: Uuid, status: &'static str) -> Response {
    (
        http_status,
        Json(Ack {
            schema_version: 1,
            event_id,
            status,
        }),
    )
        .into_response()
}

fn reject(status: StatusCode, code: &'static str) -> Response {
    let request_id = Uuid::new_v4();
    tracing::info!(%request_id, status = status.as_u16(), code, "report rejected");
    let mut response = (status, Json(Rejection { code, request_id })).into_response();
    if matches!(
        status,
        StatusCode::TOO_MANY_REQUESTS | StatusCode::SERVICE_UNAVAILABLE
    ) {
        response
            .headers_mut()
            .insert(header::RETRY_AFTER, HeaderValue::from_static("5"));
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_body_with_an_unknown_key_is_syntax_error() {
        assert!(matches!(
            decode_report(br#"{"unknown":"#),
            Err((StatusCode::BAD_REQUEST, "invalid_json"))
        ));
        assert!(matches!(
            decode_report(br#"{"unknown":"v"}"#),
            Err((StatusCode::UNPROCESSABLE_ENTITY, "invalid_report_fields"))
        ));
    }
}
