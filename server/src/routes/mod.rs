//! `/api/v1` routers, one module per Python router in `backend/app/routers`.

pub mod allergies;
pub mod appointments;
pub mod conditions;
pub mod labs;
pub mod vitals;
pub mod medications;
pub mod reminders;
pub mod scan_ai;
pub mod notifications;
pub mod dashboard;
pub mod backup;
pub mod database;
pub mod attachments;
pub mod auth;
pub mod health;
pub mod household;
pub mod members;
pub mod people;
pub mod providers;
pub mod records;
pub mod spa;
pub mod sync;

use axum::Router;

use crate::SharedState;

pub fn api() -> Router<SharedState> {
    Router::new()
        .nest("/health", health::router())
        .nest("/auth", auth::router())
        .nest("/household", household::router())
        .nest("/members", members::router())
        .nest("/providers", providers::router())
        .nest("/members/{member_id}/providers", providers::member_router())
        .nest("/members/{member_id}/emergency", people::emergency_router())
        .nest("/members/{member_id}/history", people::history_router())
        .nest("/members/{member_id}/records", records::router())
        .nest("/members/{member_id}/vitals", vitals::router())
        .nest("/members/{member_id}/labs", labs::router())
        .nest("/members/{member_id}/allergies", allergies::router())
        .nest("/members/{member_id}/allergy-conflicts", allergies::conflicts_router())
        .nest("/members/{member_id}/conditions", conditions::router())
        .nest("/members/{member_id}/appointments", appointments::router())
        .nest("/appointments", appointments::upcoming_router())
        .nest("/reference-ranges", labs::reference_router())
        .nest("/members/{member_id}/medications", medications::router())
        .nest("/members/{member_id}/adherence", medications::adherence_router())
        .nest("/reminders", reminders::router())
        .nest("/notifications", notifications::router())
        .nest("/dashboard", dashboard::router())
        .nest("/database", database::router())
        .nest("/backup", backup::router())
        .nest("/scan-ai", scan_ai::router())
        .nest("/sync", sync::router())
        .merge(attachments::router())
}
