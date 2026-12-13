//! Household settings: name (port of `app/routers/household.py`).

use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{Value, json};

use crate::SharedState;
use crate::auth::{Household, User, household_membership};
use crate::db::api_id;
use crate::error::{ApiError, ApiResult};
use crate::validate::{Fields, JsonBody, Str};

pub fn router() -> Router<SharedState> {
    Router::new().route("/", get(get_household).patch(rename_household))
}

fn info(h: &Household) -> Json<Value> {
    Json(json!({ "id": api_id(&h.id), "name": h.name, "my_role": h.role }))
}

async fn get_household(State(state): State<SharedState>, user: User) -> ApiResult<Json<Value>> {
    Ok(info(&household_membership(&state, &user).await?))
}

async fn rename_household(
    State(state): State<SharedState>,
    user: User,
    JsonBody(body): JsonBody,
) -> ApiResult<Json<Value>> {
    let mut household = household_membership(&state, &user).await?;
    if household.role != "admin" {
        return Err(ApiError::forbidden("Household admin role required"));
    }
    let mut f = Fields::new(&body);
    let name = f.req_str("name", Str::range(1, 120));
    f.finish()?;
    sqlx::query("UPDATE households SET name = ? WHERE id = ?")
        .bind(&name)
        .bind(&household.id)
        .execute(&state.pool)
        .await?;
    household.name = name;
    Ok(info(&household))
}
