//! `/api/v1` routers, one module per Python router in `backend/app/routers`.

pub mod auth;
pub mod health;
pub mod household;
pub mod members;
pub mod spa;

use axum::Router;

use crate::SharedState;

pub fn api() -> Router<SharedState> {
    Router::new()
        .nest("/health", health::router())
        .nest("/auth", auth::router())
        .nest("/household", household::router())
        .nest("/members", members::router())
}
