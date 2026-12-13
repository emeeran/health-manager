//! FastAPI-shaped errors: `{"detail": "..."}` for HTTP errors and
//! `{"detail": [{type, loc, msg, input, ctx?}]}` (pydantic style) for 422s,
//! which the frontend's api-client reads the `msg`s from.

use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};

#[derive(Debug)]
pub enum ApiError {
    Http(StatusCode, String),
    /// 429 with Retry-After seconds.
    TooMany(String, u64),
    Validation(Vec<Value>),
    Internal(String),
}

pub type ApiResult<T> = Result<T, ApiError>;

impl ApiError {
    pub fn new(status: StatusCode, detail: impl Into<String>) -> Self {
        ApiError::Http(status, detail.into())
    }
    pub fn not_found(detail: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, detail)
    }
    pub fn unauthorized(detail: impl Into<String>) -> Self {
        Self::new(StatusCode::UNAUTHORIZED, detail)
    }
    pub fn forbidden(detail: impl Into<String>) -> Self {
        Self::new(StatusCode::FORBIDDEN, detail)
    }
    pub fn conflict(detail: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, detail)
    }
}

impl From<sqlx::Error> for ApiError {
    fn from(e: sqlx::Error) -> Self {
        ApiError::Internal(format!("database error: {e}"))
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        match self {
            ApiError::Http(status, detail) => {
                (status, axum::Json(json!({ "detail": detail }))).into_response()
            }
            ApiError::TooMany(detail, retry) => {
                let mut headers = HeaderMap::new();
                headers.insert("retry-after", HeaderValue::from(retry));
                (
                    StatusCode::TOO_MANY_REQUESTS,
                    headers,
                    axum::Json(json!({ "detail": detail })),
                )
                    .into_response()
            }
            ApiError::Validation(errors) => (
                StatusCode::UNPROCESSABLE_ENTITY,
                axum::Json(json!({ "detail": errors })),
            )
                .into_response(),
            ApiError::Internal(msg) => {
                tracing::error!("{msg}");
                (StatusCode::INTERNAL_SERVER_ERROR, "Internal Server Error").into_response()
            }
        }
    }
}

/// One pydantic-style error entry.
pub fn err_entry(kind: &str, loc: &[Value], msg: impl Into<String>, input: &Value) -> Value {
    json!({ "type": kind, "loc": loc, "msg": msg.into(), "input": input })
}
