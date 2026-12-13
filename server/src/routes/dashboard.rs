//! Household dashboard and the "Today" card (ports of
//! `app/routers/dashboard.py`, `services/dashboard_service.py` and the
//! today-card parts of `services/today.py`). Deterministic aggregation only.

use std::collections::HashMap;

use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{Duration, NaiveDate, TimeZone};
use serde_json::{Map, Value, json};
use sqlx::sqlite::SqliteRow;

use crate::SharedState;
use crate::auth::{User, household_id};
use crate::db::{api_id, iso_z, now_db, to_db};
use crate::error::ApiResult;
use crate::model::{get_f, get_opt, get_s};
use crate::pyjson::float_repr;
use crate::routes::medications::{schedule_for_day, supply, today};

const RECENT_LAB_DAYS: i64 = 90;

pub fn router() -> Router<SharedState> {
    Router::new().route("/", get(dashboard)).route("/today", get(today_card))
}

fn risk_level(score: i64) -> &'static str {
    if score < 40 {
        "high"
    } else if score <= 65 {
        "moderate"
    } else {
        "low"
    }
}

pub struct ScoreInput {
    pub bmi: Option<f64>,
    pub conditions_count: usize,
    pub recent_visit: bool,
    pub lab_normal: usize,
    pub lab_abnormal: usize,
    pub active_meds: usize,
    pub profile_points: i64,
    pub days_since_record: Option<i64>,
}

/// `compute_health_score`: (score, breakdown).
pub fn compute_health_score(i: &ScoreInput) -> (i64, Map<String, Value>) {
    let mut breakdown = Map::new();
    let mut total = 0;
    let mut add = |key: &str, score: i64, max: i64, label: String| {
        total += score;
        breakdown.insert(key.into(), json!({ "score": score, "max": max, "label": label }));
    };

    let (s, l) = match i.bmi {
        None => (10, "No BMI data available".to_string()),
        Some(b) => {
            let r = float_repr(b);
            if (18.5..25.0).contains(&b) {
                (20, format!("BMI {r} — normal range"))
            } else if (25.0..30.0).contains(&b) {
                (14, format!("BMI {r} — overweight"))
            } else if (30.0..35.0).contains(&b) {
                (8, format!("BMI {r} — obese class I"))
            } else {
                (5, format!("BMI {r} — obese class II+"))
            }
        }
    };
    add("bmi", s, 20, l);

    let n = i.conditions_count;
    let (s, l) = if n == 0 {
        (20, "No known chronic conditions".to_string())
    } else if i.recent_visit {
        (16, format!("{n} condition(s), recent checkup within 6 months"))
    } else {
        (8, format!("{n} condition(s), no recent checkup"))
    };
    add("conditions_management", s, 20, l);

    let (ln, la) = (i.lab_normal, i.lab_abnormal);
    let (s, l) = if ln == 0 && la == 0 {
        (10, "No recent lab data".to_string())
    } else if la == 0 {
        (20, "All recent lab results normal".to_string())
    } else if ln >= la {
        (14, format!("Mostly normal ({ln} normal, {la} flagged)"))
    } else {
        (6, format!("{la} abnormal result(s) flagged"))
    };
    add("lab_compliance", s, 20, l);

    let (s, l) = if i.active_meds == 0 {
        (15, "No active medications".to_string())
    } else {
        (12, format!("{} medication(s) actively tracked", i.active_meds))
    };
    add("medication_tracking", s, 15, l);

    let p = i.profile_points;
    add("profile_completeness", p, 15, if p >= 15 { "Complete" } else { "Missing member profile data" }.into());

    let (s, l) = match i.days_since_record {
        None => (0, "No records yet".to_string()),
        Some(d) if d <= 30 => (10, format!("Last record {d} days ago")),
        Some(d) if d <= 90 => (7, format!("Last record {d} days ago")),
        Some(d) if d <= 180 => (4, format!("Last record {} months ago", d.div_euclid(30))),
        Some(d) => (1, format!("Last record over {} months ago", d.div_euclid(30))),
    };
    add("record_recency", s, 10, l);

    (total.min(100), breakdown)
}

fn marks(n: usize) -> String {
    vec!["?"; n].join(", ")
}

async fn rows_in(state: &SharedState, sql: &str, ids: &[String]) -> ApiResult<Vec<SqliteRow>> {
    let sql = sql.replace("{ids}", &marks(ids.len()));
    let mut q = sqlx::query(sqlx::AssertSqlSafe(sql));
    for id in ids {
        q = q.bind(id);
    }
    Ok(q.fetch_all(&state.pool).await?)
}

fn date_of(s: Option<String>) -> Option<NaiveDate> {
    s.and_then(|s| NaiveDate::parse_from_str(s.get(..10)?, "%Y-%m-%d").ok())
}

/// Python truthiness for `x or y or z` over result text / value_num.
fn lab_value(state: &SharedState, lab: &SqliteRow, fallback: &str) -> String {
    if let Some(r) = state.cipher.decrypt_opt(get_opt(lab, "result")).filter(|r| !r.is_empty()) {
        return r;
    }
    match get_f(lab, "value_num") {
        Some(v) if v != 0.0 => float_repr(v),
        _ => fallback.into(),
    }
}

async fn household_name(state: &SharedState, hid: &str) -> ApiResult<String> {
    let name: Option<String> =
        sqlx::query_scalar("SELECT name FROM households WHERE id = ?").bind(hid).fetch_optional(&state.pool).await?;
    Ok(name.unwrap_or_else(|| "My Family".into()))
}

async fn dashboard(State(state): State<SharedState>, user: User) -> ApiResult<Json<Value>> {
    let hid = household_id(&state, &user).await?;
    let day = today();
    let since_30 = day - Duration::days(30);
    let c = &state.cipher;
    let members = sqlx::query("SELECT * FROM family_members WHERE household_id = ? ORDER BY created_at")
        .bind(&hid)
        .fetch_all(&state.pool)
        .await?;
    if members.is_empty() {
        return Ok(Json(json!({
            "alerts": [],
            "medication_summary": {
                "total_active_medications": 0, "members_with_medications": 0, "refill_reminders": [],
            },
            "scores": [],
            "record_activity": { "total_last_30_days": 0, "by_type": {} },
            "activity_feed": [],
            "risk_summary": { "high_risk_members": 0, "moderate_risk_members": 0, "low_risk_members": 0 },
            "members": [],
            "household_name": household_name(&state, &hid).await?,
            "providers_count": 0,
            "unread_notifications": 0,
            "upcoming_reminders": [],
            "recent_records": [],
        })));
    }
    let ids: Vec<String> = members.iter().map(|m| get_s(m, "id")).collect();
    let name_of: HashMap<String, String> = members.iter().map(|m| (get_s(m, "id"), get_s(m, "name"))).collect();
    let name = |id: &str| name_of.get(id).cloned().unwrap_or_else(|| "—".into());

    let mut q = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT * FROM health_records WHERE member_id IN ({}) AND is_deleted = 0 ORDER BY record_date DESC LIMIT ?",
        marks(ids.len())
    )));
    for id in &ids {
        q = q.bind(id);
    }
    let records = q.bind((ids.len() * 20 + 30) as i64).fetch_all(&state.pool).await?;
    let meds = rows_in(&state, "SELECT * FROM medications WHERE member_id IN ({ids}) ORDER BY rowid", &ids).await?;
    let labs = rows_in(&state, "SELECT * FROM lab_results WHERE member_id IN ({ids}) ORDER BY rowid", &ids).await?;
    let vitals =
        rows_in(&state, "SELECT * FROM vital_measurements WHERE member_id IN ({ids}) ORDER BY measured_at DESC", &ids)
            .await?;
    let conditions = rows_in(
        &state,
        "SELECT * FROM condition_episodes WHERE member_id IN ({ids}) AND status != 'resolved' ORDER BY rowid",
        &ids,
    )
    .await?;
    let allergies = rows_in(&state, "SELECT * FROM allergies WHERE member_id IN ({ids}) ORDER BY rowid", &ids).await?;
    let active_meds: Vec<&SqliteRow> = meds.iter().filter(|m| get_s(m, "status") == "active").collect();

    // --- alerts ---
    let mut alerts: Vec<Value> = Vec::new();
    let lab_cutoff = day - Duration::days(RECENT_LAB_DAYS);
    for lab in &labs {
        let flag = get_s(lab, "flag");
        if flag != "low" && flag != "high" {
            continue;
        }
        if date_of(get_opt(lab, "record_date")).is_some_and(|d| d < lab_cutoff) {
            continue;
        }
        let v = get_f(lab, "value_num");
        let truthy = |x: Option<f64>| x.filter(|x| *x != 0.0);
        let high = match (v, truthy(get_f(lab, "ref_high_num")), truthy(get_f(lab, "ref_low_num"))) {
            (Some(v), Some(h), _) if v >= 1.5 * h => true,
            (Some(v), _, Some(l)) if v <= 0.5 * l => true,
            _ => false,
        };
        let test = get_s(lab, "test_name");
        let units = get_opt(lab, "units").unwrap_or_default();
        let mid = get_s(lab, "member_id");
        alerts.push(json!({
            "id": api_id(&get_s(lab, "id")),
            "member_id": api_id(&mid),
            "member_name": name(&mid),
            "alert_type": "abnormal_lab",
            "severity": if high { "high" } else { "medium" },
            "title": format!("{test} {flag}"),
            "message": format!("{test} = {} {units} flagged {flag}", lab_value(&state, lab, "?")).trim().to_string(),
            "test_name": test,
            "value": lab_value(&state, lab, ""),
            "reference": c.decrypt_opt(get_opt(lab, "ref_value")),
        }));
    }
    let key = |s: &str| -> String { s.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect() };
    for a in &allergies {
        let substance = c.decrypt_opt(get_opt(a, "substance")).unwrap_or_default();
        let token = key(&substance);
        let mid = get_s(a, "member_id");
        for med in &active_meds {
            let medicine = get_s(med, "medicine");
            if !token.is_empty() && key(&medicine).contains(&token) {
                alerts.push(json!({
                    "id": format!("allergy-{}-{}", api_id(&get_s(a, "id")), api_id(&get_s(med, "id"))),
                    "member_id": api_id(&mid),
                    "member_name": name(&mid),
                    "alert_type": "allergy_conflict",
                    "severity": "high",
                    "title": "Allergy conflict",
                    "message": format!(
                        "{} is allergic to {substance} but has active medication {medicine}",
                        name_of.get(&mid).cloned().unwrap_or_else(|| "This member".into())
                    ),
                    "test_name": null,
                    "value": medicine,
                    "reference": substance,
                }));
            }
        }
    }
    alerts.truncate(10);

    // --- scores ---
    let mut scores: Vec<Value> = Vec::new();
    let mut score_of: HashMap<String, i64> = HashMap::new();
    for m in &members {
        let mid = get_s(m, "id");
        let my_records: Vec<&SqliteRow> = records.iter().filter(|r| get_s(r, "member_id") == mid).collect();
        let my_labs: Vec<&SqliteRow> = labs
            .iter()
            .filter(|l| get_s(l, "member_id") == mid && date_of(get_opt(l, "record_date")).is_some_and(|d| d >= lab_cutoff))
            .collect();
        let lab_normal =
            my_labs.iter().filter(|l| matches!(get_opt(l, "flag").as_deref(), None | Some("normal"))).count();
        let lab_abnormal = my_labs.iter().filter(|l| matches!(get_opt(l, "flag").as_deref(), Some("low" | "high"))).count();
        let visit_cutoff = day - Duration::days(182);
        let recent_visit = my_records.iter().any(|r| {
            get_s(r, "record_type") == "doctor_visit" && date_of(get_opt(r, "record_date")).is_some_and(|d| d >= visit_cutoff)
        });
        let (mut height, mut weight) = (None, None);
        for v in vitals.iter().filter(|v| get_s(v, "member_id") == mid) {
            match get_s(v, "vital_type").as_str() {
                "height" if height.is_none() => height = Some(get_f(v, "value_num")),
                "weight" if weight.is_none() => weight = Some(get_f(v, "value_num")),
                _ => {}
            }
        }
        let bmi = match (height.flatten(), weight.flatten()) {
            (Some(h), Some(w)) if h != 0.0 && w != 0.0 && h > 0.0 => {
                let raw = w / (h / 100.0).powi(2);
                Some(format!("{raw:.1}").parse::<f64>().unwrap_or(raw))
            }
            _ => None,
        };
        let present = |col: &str| c.decrypt_opt(get_opt(m, col)).is_some_and(|v| !v.is_empty());
        let mut profile = 0;
        if get_opt(m, "blood_group").is_some_and(|v| !v.is_empty()) {
            profile += 5;
        }
        if present("emergency_contact_name") || present("emergency_contact_phone") {
            profile += 5;
        }
        if present("medical_history") {
            profile += 5;
        }
        let days_since = my_records.iter().filter_map(|r| date_of(get_opt(r, "record_date"))).max().map(|d| (day - d).num_days());
        let (score, breakdown) = compute_health_score(&ScoreInput {
            bmi,
            conditions_count: conditions.iter().filter(|x| get_s(x, "member_id") == mid).count(),
            recent_visit,
            lab_normal,
            lab_abnormal,
            active_meds: active_meds.iter().filter(|x| get_s(x, "member_id") == mid).count(),
            profile_points: profile,
            days_since_record: days_since,
        });
        score_of.insert(mid.clone(), score);
        scores.push(json!({
            "member_id": api_id(&mid),
            "name": get_s(m, "name"),
            "health_score": score,
            "risk_level": risk_level(score),
            "score_breakdown": breakdown,
        }));
    }

    // --- record activity (last 30 days), insertion-ordered like a dict ---
    let mut by_type = Map::new();
    for r in &records {
        if date_of(get_opt(r, "record_date")).is_some_and(|d| d >= since_30) {
            let t = get_s(r, "record_type");
            let n = by_type.get(&t).and_then(Value::as_i64).unwrap_or(0);
            by_type.insert(t, json!(n + 1));
        }
    }
    let total_30: i64 = by_type.values().filter_map(Value::as_i64).sum();

    // --- activity feed ---
    let mut feed: Vec<Value> = Vec::new();
    for r in records.iter().take(40) {
        let mid = get_s(r, "member_id");
        let diagnosis = c.decrypt_opt(get_opt(r, "diagnosis")).filter(|d| !d.is_empty());
        feed.push(json!({
            "id": api_id(&get_s(r, "id")),
            "kind": "record",
            "member_id": api_id(&mid),
            "member_name": name(&mid),
            "title": diagnosis.unwrap_or_else(|| get_s(r, "record_type")),
            "occurred_at": get_opt(r, "record_date"),
        }));
    }
    for lab in &labs {
        let mid = get_s(lab, "member_id");
        let flag = get_opt(lab, "flag").filter(|f| !f.is_empty()).map(|f| format!(" ({f})")).unwrap_or_default();
        feed.push(json!({
            "id": api_id(&get_s(lab, "id")),
            "kind": "lab",
            "member_id": api_id(&mid),
            "member_name": name(&mid),
            "title": format!("{} = {}{flag}", get_s(lab, "test_name"), lab_value(&state, lab, "?")),
            "occurred_at": get_opt(lab, "record_date"),
        }));
    }
    for v in vitals.iter().take(40) {
        let mid = get_s(v, "member_id");
        let value = get_f(v, "value_num").map(float_repr).unwrap_or_else(|| "None".into());
        let secondary = get_f(v, "value_secondary").filter(|s| *s != 0.0).map(|s| format!("/{}", float_repr(s))).unwrap_or_default();
        feed.push(json!({
            "id": api_id(&get_s(v, "id")),
            "kind": "vital",
            "member_id": api_id(&mid),
            "member_name": name(&mid),
            "title": format!("{} = {value}{secondary}", get_s(v, "vital_type")),
            "occurred_at": get_opt(v, "measured_at").and_then(|m| m.get(..10).map(String::from)),
        }));
    }
    let occurred = |v: &Value| v["occurred_at"].as_str().unwrap_or("").to_string();
    feed.sort_by_key(|v| std::cmp::Reverse(occurred(v)));
    feed.truncate(30);

    // --- medication summary ---
    let mut due: Vec<(&SqliteRow, Option<NaiveDate>, Option<i64>)> = active_meds
        .iter()
        .map(|m| {
            let (ends, remaining) = supply(m, day);
            (*m, ends, remaining)
        })
        .filter(|(_, _, r)| r.is_some_and(|r| r <= state.cfg.refill_alert_days))
        .collect();
    due.sort_by_key(|(_, _, r)| r.unwrap_or(0));
    let refill_reminders: Vec<Value> = due
        .iter()
        .take(5)
        .map(|(m, ends, remaining)| {
            let mid = get_s(m, "member_id");
            json!({
                "member_id": api_id(&mid),
                "member_name": name(&mid),
                "medicine": get_s(m, "medicine"),
                "dosage": get_opt(m, "dosage"),
                "end_date": get_opt(m, "end_date"),
                "supply_ends_on": ends.map(|d| d.to_string()),
                "days_remaining": remaining,
            })
        })
        .collect();
    let mut with_meds: Vec<String> = active_meds.iter().map(|m| get_s(m, "member_id")).collect();
    with_meds.sort();
    with_meds.dedup();

    // --- scalars ---
    let providers: i64 = sqlx::query_scalar("SELECT count(*) FROM providers WHERE household_id = ?")
        .bind(&hid)
        .fetch_one(&state.pool)
        .await?;
    let unread: i64 = sqlx::query_scalar("SELECT count(*) FROM notifications WHERE household_id = ? AND read_at IS NULL")
        .bind(&hid)
        .fetch_one(&state.pool)
        .await?;
    let mut q = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT * FROM reminders WHERE member_id IN ({}) AND done = 0 AND remind_at >= ? ORDER BY remind_at ASC LIMIT 5",
        marks(ids.len())
    )));
    for id in &ids {
        q = q.bind(id);
    }
    let reminders = q.bind(now_db()).fetch_all(&state.pool).await?;

    let recent_records: Vec<Value> = records
        .iter()
        .take(30)
        .map(|r| {
            let mid = get_s(r, "member_id");
            let summary: String =
                c.decrypt_opt(get_opt(r, "summary")).unwrap_or_default().chars().take(120).collect();
            json!({
                "id": api_id(&get_s(r, "id")),
                "member_id": api_id(&mid),
                "member_name": name(&mid),
                "record_type": get_s(r, "record_type"),
                "record_date": get_opt(r, "record_date"),
                "diagnosis": c.decrypt_opt(get_opt(r, "diagnosis")),
                "summary": (!summary.is_empty()).then_some(summary),
            })
        })
        .collect();

    let count_risk = |level: &str| scores.iter().filter(|s| s["risk_level"] == level).count();
    Ok(Json(json!({
        "alerts": alerts,
        "medication_summary": {
            "total_active_medications": active_meds.len(),
            "members_with_medications": with_meds.len(),
            "refill_reminders": refill_reminders,
        },
        "record_activity": { "total_last_30_days": total_30, "by_type": by_type },
        "activity_feed": feed,
        "risk_summary": {
            "high_risk_members": count_risk("high"),
            "moderate_risk_members": count_risk("moderate"),
            "low_risk_members": count_risk("low"),
        },
        "members": members.iter().map(|m| {
            let mid = get_s(m, "id");
            json!({
                "id": api_id(&mid),
                "name": get_s(m, "name"),
                "relationship": get_opt(m, "relationship"),
                "birth_date": get_opt(m, "birth_date"),
                "blood_group": get_opt(m, "blood_group"),
                "health_score": score_of.get(&mid),
            })
        }).collect::<Vec<_>>(),
        "scores": scores,
        "household_name": household_name(&state, &hid).await?,
        "providers_count": providers,
        "unread_notifications": unread,
        "upcoming_reminders": reminders.iter().map(|r| json!({
            "id": api_id(&get_s(r, "id")),
            "title": get_s(r, "title"),
            "remind_at": get_opt(r, "remind_at").map(|t| iso_z(&t)),
            "repeat": get_s(r, "repeat"),
        })).collect::<Vec<_>>(),
        "recent_records": recent_records,
    })))
}

/// Start of tomorrow in the local zone, as naive UTC.
fn end_of_local_day_utc() -> chrono::NaiveDateTime {
    let midnight = (today() + Duration::days(1)).and_hms_opt(0, 0, 0).expect("valid");
    chrono::Local
        .from_local_datetime(&midnight)
        .earliest()
        .map(|d| d.naive_utc())
        .unwrap_or(midnight)
}

async fn today_card(State(state): State<SharedState>, user: User) -> ApiResult<Json<Value>> {
    let hid = household_id(&state, &user).await?;
    let day = today();
    let members = sqlx::query("SELECT id, name FROM family_members WHERE household_id = ? ORDER BY name")
        .bind(&hid)
        .fetch_all(&state.pool)
        .await?;
    if members.is_empty() {
        return Ok(Json(json!({ "date": day.to_string(), "doses": [], "appointments": [], "reminders": [] })));
    }
    let ids: Vec<String> = members.iter().map(|m| get_s(m, "id")).collect();
    let names: HashMap<String, String> = members.iter().map(|m| (get_s(m, "id"), get_s(m, "name"))).collect();
    let schedule = schedule_for_day(&state, &ids, day).await?;
    let mut doses: Vec<Value> = Vec::new();
    for mid in &ids {
        if let Some((_, member_doses, _)) = schedule.iter().find(|(m, _, _)| m == mid) {
            let mut mine = member_doses.clone();
            mine.sort_by_key(|d| d["scheduled_time"].as_str().unwrap_or("").to_string());
            for mut d in mine {
                let obj = d.as_object_mut().expect("dose object");
                let mut entry = Map::new();
                entry.insert("member_id".into(), json!(api_id(mid)));
                entry.insert("member_name".into(), json!(names[mid]));
                entry.append(obj);
                doses.push(Value::Object(entry));
            }
        }
    }
    doses.sort_by_key(|d| d["scheduled_time"].as_str().unwrap_or("").to_string());

    let now = chrono::Utc::now().naive_utc();
    let c = &state.cipher;
    let mut q = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT * FROM appointments WHERE member_id IN ({}) AND status = 'scheduled' \
         AND scheduled_at >= ? AND scheduled_at <= ? ORDER BY scheduled_at",
        marks(ids.len())
    )));
    for id in &ids {
        q = q.bind(id);
    }
    let appts = q.bind(to_db(now)).bind(to_db(now + Duration::hours(48))).fetch_all(&state.pool).await?;
    let mut q = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT * FROM reminders WHERE member_id IN ({}) AND done = 0 AND remind_at < ? ORDER BY remind_at",
        marks(ids.len())
    )));
    for id in &ids {
        q = q.bind(id);
    }
    let reminders = q.bind(to_db(end_of_local_day_utc())).fetch_all(&state.pool).await?;
    let now_s = to_db(now);
    Ok(Json(json!({
        "date": day.to_string(),
        "doses": doses,
        "appointments": appts.iter().map(|a| {
            let mid = get_s(a, "member_id");
            json!({
                "id": api_id(&get_s(a, "id")),
                "member_id": api_id(&mid),
                "member_name": names[&mid],
                "title": get_s(a, "title"),
                "scheduled_at": iso_z(&get_s(a, "scheduled_at")),
                "location": c.decrypt_opt(get_opt(a, "location")),
            })
        }).collect::<Vec<_>>(),
        "reminders": reminders.iter().map(|r| {
            let mid = get_s(r, "member_id");
            let at = get_s(r, "remind_at");
            json!({
                "id": api_id(&get_s(r, "id")),
                "member_id": api_id(&mid),
                "member_name": names[&mid],
                "title": get_s(r, "title"),
                "remind_at": iso_z(&at),
                "overdue": crate::db::parse_db(&at).is_some_and(|t| t < now) || (crate::db::parse_db(&at).is_none() && at < now_s),
            })
        }).collect::<Vec<_>>(),
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn score_labels_match_python() {
        let (score, b) = compute_health_score(&ScoreInput {
            bmi: Some(25.0),
            conditions_count: 2,
            recent_visit: false,
            lab_normal: 1,
            lab_abnormal: 1,
            active_meds: 3,
            profile_points: 10,
            days_since_record: Some(200),
        });
        assert_eq!(b["bmi"]["label"], "BMI 25.0 — overweight");
        assert_eq!(b["record_recency"]["label"], "Last record over 6 months ago");
        assert_eq!(score, 14 + 8 + 14 + 12 + 10 + 1);
        assert_eq!(risk_level(score), "moderate");
    }
}
