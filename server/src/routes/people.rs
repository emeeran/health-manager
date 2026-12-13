//! Emergency ICE card and the cross-domain history feed (ports of
//! `app/routers/member_emergency.py` and `member_history.py`).

use axum::extract::{Path, RawQuery, State};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{Value, json};

use crate::SharedState;
use crate::auth::{User, scoped_member};
use crate::db::api_id;
use crate::error::ApiResult;
use crate::model::{get_f, get_opt, get_s};
use crate::pyjson::float_repr;
use crate::validate::{Query, int};

pub fn emergency_router() -> Router<SharedState> {
    Router::new().route("/", get(emergency_card))
}

pub fn history_router() -> Router<SharedState> {
    Router::new().route("/", get(member_history))
}

async fn emergency_card(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let m = scoped_member(&state, &user, &member_id).await?;
    let mid = get_s(&m, "id");
    let c = &state.cipher;
    let dec = |col: &str| c.decrypt_opt(get_opt(&m, col));
    let allergies = sqlx::query("SELECT * FROM allergies WHERE member_id = ? ORDER BY severity DESC")
        .bind(&mid)
        .fetch_all(&state.pool)
        .await?;
    let conditions =
        sqlx::query("SELECT * FROM condition_episodes WHERE member_id = ? AND status IN ('active', 'chronic')")
            .bind(&mid)
            .fetch_all(&state.pool)
            .await?;
    let meds = sqlx::query("SELECT * FROM medications WHERE member_id = ? AND status = 'active'")
        .bind(&mid)
        .fetch_all(&state.pool)
        .await?;
    let providers = sqlx::query(
        "SELECT p.name, p.specialty, p.hospital, a.uhid FROM providers p \
         JOIN provider_assignments a ON a.provider_id = p.id WHERE a.member_id = ?",
    )
    .bind(&mid)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(json!({
        "member": {
            "name": get_s(&m, "name"),
            "birth_date": get_opt(&m, "birth_date"),
            "blood_group": get_opt(&m, "blood_group"),
            "phone": dec("phone"),
            "address": dec("address"),
            "emergency_contact_name": dec("emergency_contact_name"),
            "emergency_contact_phone": dec("emergency_contact_phone"),
            "medical_history": dec("medical_history"),
        },
        "allergies": allergies.iter().map(|a| json!({
            "substance": c.decrypt_opt(get_opt(a, "substance")),
            "severity": get_opt(a, "severity"),
            "reaction": c.decrypt_opt(get_opt(a, "reaction")),
        })).collect::<Vec<_>>(),
        "conditions": conditions.iter().map(|r| json!({
            "name": get_s(r, "name"), "status": get_s(r, "status"),
        })).collect::<Vec<_>>(),
        "active_medications": meds.iter().map(|r| json!({
            "medicine": get_s(r, "medicine"), "dosage": get_opt(r, "dosage"),
        })).collect::<Vec<_>>(),
        "providers": providers.iter().map(|r| json!({
            "name": get_s(r, "name"),
            "specialty": get_opt(r, "specialty"),
            "hospital": get_opt(r, "hospital"),
            "uhid": get_opt(r, "uhid"),
        })).collect::<Vec<_>>(),
    })))
}

/// Python `str.title()` for snake-case words joined by spaces.
pub fn py_title(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_alpha = false;
    for ch in s.chars() {
        if prev_alpha {
            out.extend(ch.to_lowercase());
        } else {
            out.extend(ch.to_uppercase());
        }
        prev_alpha = ch.is_alphabetic();
    }
    out
}

fn today() -> String {
    chrono::Local::now().date_naive().format("%Y-%m-%d").to_string()
}

async fn member_history(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Json<Value>> {
    let mut q = Query::new(raw);
    let limit = q.opt("limit", int(None, Some(200))).unwrap_or(50);
    let offset = q.opt("offset", int(Some(0), None)).unwrap_or(0);
    q.finish()?;
    let m = scoped_member(&state, &user, &member_id).await?;
    let mid = get_s(&m, "id");
    let c = &state.cipher;
    let fetch = |sql: &'static str| sqlx::query(sql).bind(mid.clone()).bind(limit).fetch_all(&state.pool);

    let records = fetch(
        "SELECT * FROM health_records WHERE member_id = ? AND is_deleted = 0 ORDER BY record_date DESC LIMIT ?",
    )
    .await?;
    let meds = fetch(
        "SELECT * FROM medications WHERE member_id = ? AND start_date IS NOT NULL ORDER BY start_date DESC LIMIT ?",
    )
    .await?;
    let labs = fetch(
        "SELECT * FROM lab_results WHERE member_id = ? AND record_date IS NOT NULL ORDER BY record_date DESC LIMIT ?",
    )
    .await?;
    let vitals =
        fetch("SELECT * FROM vital_measurements WHERE member_id = ? ORDER BY measured_at DESC LIMIT ?").await?;

    // (date, item) — sorted newest first, stable within a date.
    let mut items: Vec<(String, Value)> = Vec::new();
    for r in &records {
        let diagnosis = c.decrypt_opt(get_opt(r, "diagnosis"));
        let title = c
            .decrypt_opt(get_opt(r, "summary"))
            .filter(|s| !s.is_empty())
            .or_else(|| diagnosis.clone().filter(|s| !s.is_empty()))
            .unwrap_or_else(|| get_s(r, "record_type"));
        let date = get_s(r, "record_date");
        items.push((date.clone(), json!({
            "type": "record", "date": date, "title": title, "detail": diagnosis, "ref_id": api_id(&get_s(r, "id")),
        })));
    }
    for r in &meds {
        let date = get_opt(r, "start_date").unwrap_or_else(today);
        items.push((date.clone(), json!({
            "type": "medication", "date": date, "title": get_s(r, "medicine"),
            "detail": get_opt(r, "dosage"), "ref_id": api_id(&get_s(r, "id")),
        })));
    }
    for r in &labs {
        let result = c.decrypt_opt(get_opt(r, "result")).unwrap_or_default();
        let units = get_opt(r, "units").unwrap_or_default();
        let detail = format!("{result} {units}").trim().to_string();
        let date = get_opt(r, "record_date").unwrap_or_else(today);
        items.push((date.clone(), json!({
            "type": "lab", "date": date, "title": get_s(r, "test_name"),
            "detail": if detail.is_empty() { None } else { Some(detail) }, "ref_id": api_id(&get_s(r, "id")),
        })));
    }
    for r in &vitals {
        let mut title = format!(
            "{}: {}",
            py_title(&get_s(r, "vital_type").replace('_', " ")),
            float_repr(get_f(r, "value_num").unwrap_or_default())
        );
        if let Some(sec) = get_f(r, "value_secondary") {
            title += &format!("/{}", float_repr(sec));
        }
        if let Some(unit) = get_opt(r, "unit").filter(|u| !u.is_empty()) {
            title += &format!(" {unit}");
        }
        let date = get_s(r, "measured_at").chars().take(10).collect::<String>();
        items.push((date.clone(), json!({
            "type": "vital", "date": date, "title": title, "detail": null, "ref_id": api_id(&get_s(r, "id")),
        })));
    }
    items.sort_by(|a, b| b.0.cmp(&a.0));
    let page: Vec<Value> = items
        .into_iter()
        .skip(offset.max(0) as usize)
        .take(limit.max(0) as usize)
        .map(|(_, v)| v)
        .collect();
    Ok(Json(Value::Array(page)))
}

#[cfg(test)]
mod tests {
    #[test]
    fn title_case_matches_python() {
        assert_eq!(super::py_title("blood pressure"), "Blood Pressure");
        assert_eq!(super::py_title("spo2"), "Spo2");
    }
}
