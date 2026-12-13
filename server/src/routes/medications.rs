//! Medications with schedule types (daily/prn/taper/cycle) and the
//! read-only dose schedule (ports of `app/routers/medications.py`,
//! `routers/adherence.py`, `services/dosing.py`, `services/refill.py` and
//! `services/today.schedule_for_day`).
//!
//! "Today" is the device-local date, like Python's `date.today()`; dose
//! times are naive local-clock datetimes rendered with a `Z`, as there.

use std::collections::BTreeSet;

use axum::extract::{Path, RawQuery, State};
use axum::http::StatusCode;
use axum::routing::{get, patch};
use axum::{Json, Router};
use chrono::{NaiveDate, NaiveTime};
use serde_json::{Map, Value, json};
use sqlx::sqlite::SqliteRow;

use crate::auth::{User, scoped_member};
use crate::db::{api_id, iso_z};
use crate::error::{ApiError, ApiResult};
use crate::model::{self, Val, get_opt, get_s};
use crate::validate::{Fields, JsonBody, Pattern, Query, Str, date, dict, enumv, int, list, path_uuid, string, uuid};
use crate::{SharedState, crypto, pyjson};

/// Six daily slots, defaults matching the printed schedule card.
pub const SLOT_TIMES: &[(&str, (u32, u32))] = &[
    ("morning", (8, 30)),
    ("breakfast", (9, 30)),
    ("noon", (13, 0)),
    ("evening", (18, 0)),
    ("dinner", (21, 30)),
    ("bedtime", (22, 30)),
];
const DEFAULT_SLOTS: &[&str] = &["morning", "evening"];
const STATUSES: &[&str] = &["active", "completed", "stopped"];

fn schedule_type_ok(s: &str) -> bool {
    matches!(s, "daily" | "prn" | "taper" | "cycle")
}
const SCHEDULE_TYPE: Pattern = ("^(daily|prn|taper|cycle)$", schedule_type_ok);

fn slot_default(slot: &str) -> Option<NaiveTime> {
    SLOT_TIMES.iter().find(|(s, _)| *s == slot).and_then(|(_, (h, m))| NaiveTime::from_hms_opt(*h, *m, 0))
}

pub fn router() -> Router<SharedState> {
    Router::new()
        .route("/", get(list_medications).post(create_medication))
        .route("/{med_id}", patch(update_medication).delete(delete_medication))
}

pub fn adherence_router() -> Router<SharedState> {
    Router::new().route("/today", get(adherence_today))
}

/// Lowercase alphanumerics only (`normalize_medicine_key`).
pub fn medicine_key(medicine: &str) -> String {
    medicine.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect()
}

/// Python `repr()` of a str (the quoting its error messages show).
pub fn py_repr(s: &str) -> String {
    let quote = if s.contains('\'') && !s.contains('"') { '"' } else { '\'' };
    let mut out = String::from(quote);
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c == quote => {
                out.push('\\');
                out.push(c);
            }
            c if (c as u32) < 0x20 || c as u32 == 0x7f => out.push_str(&format!("\\x{:02x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push(quote);
    out
}

/// `sorted(set)` rendered like a Python list repr.
fn py_sorted_list(items: BTreeSet<&str>) -> String {
    format!("[{}]", items.into_iter().map(py_repr).collect::<Vec<_>>().join(", "))
}

fn clean_slots(slots: &[String]) -> Result<Vec<String>, String> {
    let bad: BTreeSet<&str> = slots.iter().map(String::as_str).filter(|s| slot_default(s).is_none()).collect();
    if !bad.is_empty() {
        return Err(format!("unknown slots: {}", py_sorted_list(bad)));
    }
    Ok(slots.to_vec())
}

fn clean_slot_times(times: &Map<String, Value>) -> Result<Map<String, Value>, String> {
    let bad: BTreeSet<&str> = times.keys().map(String::as_str).filter(|s| slot_default(s).is_none()).collect();
    if !bad.is_empty() {
        return Err(format!("unknown slot_times keys: {}", py_sorted_list(bad)));
    }
    let mut out = Map::new();
    for (key, value) in times {
        let value = value.as_str().unwrap_or_default();
        let invalid = || format!("invalid time for {key}: {}", py_repr(value));
        let parts: Vec<&str> = value.trim().split(':').collect();
        let [hh, mm] = parts[..] else { return Err(invalid()) };
        let (Ok(hour), Ok(minute)) = (hh.trim().parse::<i64>(), mm.trim().parse::<i64>()) else {
            return Err(invalid());
        };
        if !(0..=23).contains(&hour) || !(0..=59).contains(&minute) {
            return Err(invalid());
        }
        out.insert(key.clone(), json!(format!("{hour:02}:{minute:02}")));
    }
    Ok(out)
}

/// `dict[str, str]`: errors at `["body", key, <slot>]`.
fn read_slot_times(f: &mut Fields, key: &str) -> Option<Map<String, Value>> {
    let raw = f.raw(key)?;
    if raw.is_null() {
        return None;
    }
    let m = f.opt(key, dict)?;
    let mut ok = true;
    for (k, v) in &m {
        if !v.is_string() {
            f.error("string_type", &[json!("body"), json!(key), json!(k)], "Input should be a valid string", v);
            ok = false;
        }
    }
    ok.then_some(m)
}

// ── schedule params ───────────────────────────────────────────────────

/// `TaperParams` / `CycleParams` (`model_dump` order, defaults filled).
fn read_params(f: &mut Fields, key: &str, class: &str, spec: &[(&str, i32, i32, Option<i64>)]) -> Option<Map<String, Value>> {
    if f.raw(key).is_none_or(Value::is_null) {
        return None;
    }
    let mut sub = f.nested(key, class)?;
    let mut out = Map::new();
    for &(name, ge, le, default) in spec {
        let v = match default {
            None => sub.req(name, int(Some(ge), Some(le))),
            Some(d) => Some(sub.dflt(name, int(Some(ge), Some(le))).unwrap_or(d)),
        };
        out.insert(name.into(), json!(v));
    }
    let failed = sub.has_errors();
    f.absorb(sub);
    (!failed).then_some(out)
}

const TAPER: &[(&str, i32, i32, Option<i64>)] =
    &[("doses_start", 1, 10, None), ("step", -3, -1, Some(-1)), ("step_every_days", 1, 365, Some(7)), ("floor", 0, 5, Some(0))];
const CYCLE: &[(&str, i32, i32, Option<i64>)] = &[("on_days", 1, 365, None), ("off_days", 0, 365, Some(7))];

fn med_json(state: &SharedState, r: &SqliteRow) -> Value {
    let c = &state.cipher;
    let schedule: Value = get_opt(r, "schedule_json")
        .filter(|s| !s.is_empty())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null);
    let (ends, remaining) = supply(r, today());
    json!({
        "id": api_id(&get_s(r, "id")),
        "member_id": api_id(&get_s(r, "member_id")),
        "record_id": get_opt(r, "record_id").as_deref().map(api_id),
        "medicine": get_s(r, "medicine"),
        "medicine_key": get_s(r, "medicine_key"),
        "dose_form": get_opt(r, "dose_form"),
        "dosage": get_opt(r, "dosage"),
        "timing": get_opt(r, "timing"),
        "duration_days": get_i(r, "duration_days"),
        "start_date": get_opt(r, "start_date"),
        "end_date": get_opt(r, "end_date"),
        "status": get_s(r, "status"),
        "schedule_type": get_s(r, "schedule_type"),
        "schedule_json": schedule,
        "provider_name": c.decrypt_opt(get_opt(r, "provider_name")),
        "notes": c.decrypt_opt(get_opt(r, "notes")),
        "supply_ends_on": ends.map(|d| d.to_string()),
        "days_remaining": remaining,
        "created_at": iso_z(&get_s(r, "created_at")),
    })
}

fn get_i(r: &SqliteRow, name: &str) -> Option<i64> {
    use sqlx::Row;
    r.try_get::<Option<i64>, _>(name).ok().flatten()
}

fn parse_date(s: Option<String>) -> Option<NaiveDate> {
    s.and_then(|s| NaiveDate::parse_from_str(&s, "%Y-%m-%d").ok())
}

/// Device-local today (`date.today()`).
pub fn today() -> NaiveDate {
    chrono::Local::now().date_naive()
}

/// (supply_ends_on, days_remaining) — `services/refill.py`.
pub fn supply(r: &SqliteRow, today: NaiveDate) -> (Option<NaiveDate>, Option<i64>) {
    let ends = parse_date(get_opt(r, "end_date")).or_else(|| {
        let start = parse_date(get_opt(r, "start_date"))?;
        let days = get_i(r, "duration_days").filter(|d| *d != 0)?;
        Some(start + chrono::Duration::days(days - 1))
    });
    (ends, ends.map(|e| (e - today).num_days()))
}

async fn list_medications(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
    RawQuery(raw): RawQuery,
) -> ApiResult<Json<Value>> {
    let q = Query::new(raw);
    let status = q.get_raw("status").filter(|s| !s.is_empty()).map(String::from);
    let m = scoped_member(&state, &user, &member_id).await?;
    let rows = sqlx::query(
        "SELECT * FROM medications WHERE member_id = ? AND (? IS NULL OR status = ?) ORDER BY created_at DESC LIMIT 500",
    )
    .bind(get_s(&m, "id"))
    .bind(&status)
    .bind(&status)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows.iter().map(|r| med_json(&state, r)).collect()))
}

async fn create_medication(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
    JsonBody(body): JsonBody,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let mut f = Fields::new(&body);
    let medicine = f.req_str("medicine", Str::range(1, 200));
    let record_id = f.opt("record_id", uuid);
    let dose_form = f.opt_str("dose_form", Str::max(16));
    let dosage = f.opt_str("dosage", Str::max(120));
    let timing = f.opt_str("timing", Str::max(200));
    let duration_days = f.opt("duration_days", int(Some(1), Some(3650)));
    let start_date = f.opt("start_date", date);
    let schedule_type = f.str_or("schedule_type", Str { pattern: Some(SCHEDULE_TYPE), ..Str::ANY }, "daily");
    let slots = f.opt("slots", list(None, None, string(Str::ANY)));
    let slot_times = read_slot_times(&mut f, "slot_times");
    let provider_name = f.opt_str("provider_name", Str::max(200));
    let notes = f.opt_str("notes", Str::max(1000));
    let taper = read_params(&mut f, "taper", "TaperParams", TAPER);
    let cycle = read_params(&mut f, "cycle", "CycleParams", CYCLE);
    f.finish()?;
    let m = scoped_member(&state, &user, &member_id).await?;
    let mid = get_s(&m, "id");
    if let Some(rid) = &record_id {
        let found: Option<String> = sqlx::query_scalar("SELECT id FROM health_records WHERE id = ? AND member_id = ?")
            .bind(rid)
            .bind(&mid)
            .fetch_optional(&state.pool)
            .await?;
        if found.is_none() {
            return Err(ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "unknown record_id"));
        }
    }
    // MedicationCreate.schedule_payload
    let payload = (|| -> Result<String, String> {
        let mut params = Map::new();
        if let Some(s) = slots.as_ref().filter(|s| !s.is_empty()) {
            params.insert("slots".into(), json!(clean_slots(s)?));
        }
        if let Some(t) = slot_times.as_ref().filter(|t| !t.is_empty()) {
            params.insert("slot_times".into(), Value::Object(clean_slot_times(t)?));
        }
        if schedule_type == "taper" {
            params.extend(taper.clone().ok_or("taper params required for taper schedule")?);
        }
        if schedule_type == "cycle" {
            params.extend(cycle.clone().ok_or("cycle params required for cycle schedule")?);
        }
        Ok(pyjson::dumps(&Value::Object(params), pyjson::DEFAULT))
    })()
    .map_err(|e| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, e))?;
    let c = &state.cipher;
    let id = crypto::uuid_hex();
    let mut conn = state.pool.acquire().await?;
    model::insert(
        &mut conn,
        "medications",
        vec![
            ("id", id.clone().into()),
            ("member_id", mid.into()),
            ("record_id", record_id.into()),
            ("medicine_key", medicine_key(&medicine).into()),
            ("medicine", medicine.into()),
            ("dose_form", dose_form.into()),
            ("dosage", dosage.into()),
            ("timing", timing.into()),
            ("duration_days", duration_days.into()),
            ("start_date", start_date.into()),
            ("status", "active".into()),
            ("schedule_type", schedule_type.into()),
            ("schedule_json", payload.into()),
            ("provider_name", c.encrypt_opt(provider_name.as_deref()).into()),
            ("notes", c.encrypt_opt(notes.as_deref()).into()),
        ],
    )
    .await?;
    let row = model::fetch_by_id(&mut conn, "medications", &id).await?.expect("just inserted");
    Ok((StatusCode::CREATED, Json(med_json(&state, &row))))
}

async fn scoped(state: &SharedState, user: &User, member_id: &str, med_id: &str) -> ApiResult<SqliteRow> {
    let m = scoped_member(state, user, member_id).await?;
    let id = path_uuid("med_id", med_id)?;
    sqlx::query("SELECT * FROM medications WHERE id = ? AND member_id = ?")
        .bind(&id)
        .bind(get_s(&m, "id"))
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| ApiError::not_found("Medication not found"))
}

async fn update_medication(
    State(state): State<SharedState>,
    user: User,
    Path((member_id, med_id)): Path<(String, String)>,
    JsonBody(body): JsonBody,
) -> ApiResult<Json<Value>> {
    let c = &state.cipher;
    let mut f = Fields::new(&body);
    let mut cols: Vec<(&str, Val)> = Vec::new();
    // NOT NULL columns: null leaves them unchanged.
    if let Some(m) = f.opt("medicine", string(Str::range(1, 200))) {
        cols.push(("medicine_key", medicine_key(&m).into()));
        cols.push(("medicine", m.into()));
    }
    for (key, max) in [("dose_form", 16), ("dosage", 120), ("timing", 200)] {
        if f.has(key) {
            cols.push((key, f.opt_str(key, Str::max(max)).into()));
        }
    }
    if f.has("duration_days") {
        cols.push(("duration_days", f.opt("duration_days", int(Some(1), Some(3650))).into()));
    }
    for key in ["start_date", "end_date"] {
        if f.has(key) {
            cols.push((key, f.opt(key, date).into()));
        }
    }
    if let Some(s) = f.opt("status", enumv(STATUSES)) {
        cols.push(("status", s.into()));
    }
    if f.has("provider_name") {
        cols.push(("provider_name", c.encrypt_opt(f.opt_str("provider_name", Str::max(200)).as_deref()).into()));
    }
    let slots = f.opt("slots", list(None, None, string(Str::ANY)));
    let slot_times = read_slot_times(&mut f, "slot_times");
    f.finish()?;
    let row = scoped(&state, &user, &member_id, &med_id).await?;
    if slots.is_some() || slot_times.is_some() {
        // merge_schedule_update: keep stored (taper/cycle) params.
        let merged = (|| -> Result<String, String> {
            let mut params: Map<String, Value> = match get_opt(&row, "schedule_json").filter(|s| !s.is_empty()) {
                Some(s) => serde_json::from_str(&s).map_err(|e| e.to_string())?,
                None => Map::new(),
            };
            if let Some(s) = &slots {
                if s.is_empty() {
                    params.shift_remove("slots");
                } else {
                    params.insert("slots".into(), json!(clean_slots(s)?));
                }
            }
            if let Some(t) = &slot_times {
                if t.is_empty() {
                    params.shift_remove("slot_times");
                } else {
                    params.insert("slot_times".into(), Value::Object(clean_slot_times(t)?));
                }
            }
            Ok(pyjson::dumps(&Value::Object(params), pyjson::DEFAULT))
        })()
        .map_err(|e| ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, e))?;
        cols.push(("schedule_json", merged.into()));
    }
    let id = get_s(&row, "id");
    let mut conn = state.pool.acquire().await?;
    model::update(&mut conn, "medications", &id, cols).await?;
    let row = model::fetch_by_id(&mut conn, "medications", &id).await?.expect("exists");
    Ok(Json(med_json(&state, &row)))
}

async fn delete_medication(
    State(state): State<SharedState>,
    user: User,
    Path((member_id, med_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    let row = scoped(&state, &user, &member_id, &med_id).await?;
    sqlx::query("DELETE FROM medications WHERE id = ?").bind(get_s(&row, "id")).execute(&state.pool).await?;
    Ok(StatusCode::NO_CONTENT)
}

// ── dosing ────────────────────────────────────────────────────────────

pub struct Dose {
    pub slot: String,
    pub scheduled_time: chrono::NaiveDateTime,
    pub dose_count: i64,
    pub annotation: Option<String>,
}

/// The parts of a medication row the dosing rules read.
pub struct MedSchedule {
    pub status: String,
    pub schedule_type: String,
    pub schedule_json: Option<String>,
    pub start_date: Option<NaiveDate>,
}

impl MedSchedule {
    pub fn from_row(r: &SqliteRow) -> Self {
        MedSchedule {
            status: get_s(r, "status"),
            schedule_type: get_s(r, "schedule_type"),
            schedule_json: get_opt(r, "schedule_json"),
            start_date: parse_date(get_opt(r, "start_date")),
        }
    }

    fn params(&self) -> Map<String, Value> {
        let mut p: Map<String, Value> = self
            .schedule_json
            .as_deref()
            .filter(|s| !s.is_empty())
            .and_then(|s| serde_json::from_str(s).ok())
            .unwrap_or_default();
        if !p.contains_key("slots") {
            let default: &[&str] = if self.schedule_type != "prn" { DEFAULT_SLOTS } else { &[] };
            p.insert("slots".into(), json!(default));
        }
        p
    }

    /// Effective dose count per slot; None = cycle off-day.
    fn day_doses(&self, p: &Map<String, Value>, day: NaiveDate) -> Option<i64> {
        let pint = |k: &str, d: i64| {
            p.get(k)
                .and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)).or_else(|| v.as_str()?.trim().parse().ok()))
                .unwrap_or(d)
        };
        let start = self.start_date.unwrap_or(day);
        let elapsed = (day - start).num_days().max(0);
        match self.schedule_type.as_str() {
            "taper" => {
                let step_days = pint("step_every_days", 7).max(1);
                let count = pint("doses_start", 1) + pint("step", -1) * (elapsed / step_days);
                Some(count.max(pint("floor", 0)))
            }
            "cycle" => {
                let on = pint("on_days", 21).max(1);
                let off = pint("off_days", 7).max(0);
                (elapsed % (on + off) < on).then_some(1)
            }
            _ => Some(1),
        }
    }

    /// Doses due on one date. Finished taper → [].
    pub fn expand_day(&self, day: NaiveDate) -> Vec<Dose> {
        if self.status != "active" || self.schedule_type == "prn" {
            return Vec::new();
        }
        let p = self.params();
        let count = match self.day_doses(&p, day) {
            Some(c) if c != 0 => c,
            _ => return Vec::new(),
        };
        let overrides = p.get("slot_times").and_then(Value::as_object);
        let slots: Vec<String> = match p.get("slots") {
            Some(Value::Array(a)) => a.iter().map(|v| v.as_str().map(String::from).unwrap_or_else(|| v.to_string())).collect(),
            _ => Vec::new(),
        };
        let mut out = Vec::new();
        for slot in slots {
            let own = overrides.and_then(|o| o.get(&slot)).and_then(Value::as_str).and_then(|s| {
                let (h, m) = s.trim().split_once(':')?;
                if m.contains(':') {
                    return None;
                }
                NaiveTime::from_hms_opt(h.trim().parse().ok()?, m.trim().parse().ok()?, 0)
            });
            let Some(t) = own.or_else(|| slot_default(&slot)) else { continue };
            let annotation = (self.schedule_type == "taper" && count > 1).then(|| format!("{count} now — taper"));
            out.push(Dose { slot, scheduled_time: day.and_time(t), dose_count: count, annotation });
        }
        out
    }

    pub fn is_cycle_off_day(&self, day: NaiveDate) -> bool {
        self.schedule_type == "cycle" && self.day_doses(&self.params(), day).is_none()
    }
}

/// `schedule_for_day`: (member_id, doses, prn) per member with active meds,
/// in first-seen order. Dose entries carry `medication_id` etc.
pub async fn schedule_for_day(
    state: &SharedState,
    member_ids: &[String],
    day: NaiveDate,
) -> ApiResult<Vec<(String, Vec<Value>, Vec<Value>)>> {
    if member_ids.is_empty() {
        return Ok(Vec::new());
    }
    let sql = format!(
        "SELECT * FROM medications WHERE member_id IN ({}) AND status = 'active' ORDER BY medicine",
        vec!["?"; member_ids.len()].join(", ")
    );
    let mut q = sqlx::query(sqlx::AssertSqlSafe(sql));
    for id in member_ids {
        q = q.bind(id);
    }
    let meds = q.fetch_all(&state.pool).await?;
    let mut out: Vec<(String, Vec<Value>, Vec<Value>)> = Vec::new();
    for med in &meds {
        let mid = get_s(med, "member_id");
        let idx = match out.iter().position(|(m, _, _)| *m == mid) {
            Some(i) => i,
            None => {
                out.push((mid, Vec::new(), Vec::new()));
                out.len() - 1
            }
        };
        let (_, doses, prn) = &mut out[idx];
        let base = (api_id(&get_s(med, "id")), get_s(med, "medicine"), get_opt(med, "dosage"));
        let sched = MedSchedule::from_row(med);
        if sched.schedule_type == "prn" {
            prn.push(json!({ "medication_id": base.0, "medicine": base.1, "dosage": base.2 }));
            continue;
        }
        for d in sched.expand_day(day) {
            doses.push(json!({
                "medication_id": base.0,
                "medicine": base.1,
                "dosage": base.2,
                "slot": d.slot,
                "dose_count": d.dose_count,
                "scheduled_time": iso_z(&crate::db::to_db(d.scheduled_time)),
                "annotation": d.annotation,
            }));
        }
    }
    Ok(out)
}

async fn adherence_today(
    State(state): State<SharedState>,
    user: User,
    Path(member_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let m = scoped_member(&state, &user, &member_id).await?;
    let day = today();
    let mut sched = schedule_for_day(&state, &[get_s(&m, "id")], day).await?;
    let (doses, prn) = sched.pop().map(|(_, d, p)| (d, p)).unwrap_or_default();
    Ok(Json(json!({ "date": day.to_string(), "doses": doses, "prn": prn })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn med(kind: &str, json: &str, start: &str) -> MedSchedule {
        MedSchedule {
            status: "active".into(),
            schedule_type: kind.into(),
            schedule_json: Some(json.into()),
            start_date: NaiveDate::parse_from_str(start, "%Y-%m-%d").ok(),
        }
    }

    #[test]
    fn taper_cycle_and_overrides() {
        let d = |s| NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap();
        let taper = med("taper", r#"{"doses_start": 3, "step": -1, "step_every_days": 2, "floor": 0}"#, "2026-01-01");
        let day0 = taper.expand_day(d("2026-01-01"));
        assert_eq!(day0.len(), 2);
        assert_eq!(day0[0].annotation.as_deref(), Some("3 now — taper"));
        assert_eq!(taper.expand_day(d("2026-01-03"))[0].dose_count, 2);
        assert!(taper.expand_day(d("2026-01-07")).is_empty());
        let cycle = med("cycle", r#"{"on_days": 2, "off_days": 1}"#, "2026-01-01");
        assert!(cycle.is_cycle_off_day(d("2026-01-03")));
        assert!(!cycle.is_cycle_off_day(d("2026-01-04")));
        let daily = med("daily", r#"{"slots": ["noon", "bogus"], "slot_times": {"noon": "12:15"}}"#, "2026-01-01");
        let doses = daily.expand_day(d("2026-01-05"));
        assert_eq!(doses.len(), 1);
        assert_eq!(doses[0].scheduled_time.to_string(), "2026-01-05 12:15:00");
    }

    #[test]
    fn errors_render_like_python() {
        assert_eq!(clean_slots(&["zz".into(), "aa".into(), "noon".into()]).unwrap_err(), "unknown slots: ['aa', 'zz']");
        let t: Map<String, Value> = serde_json::from_str(r#"{"noon": "25:00"}"#).unwrap();
        assert_eq!(clean_slot_times(&t).unwrap_err(), "invalid time for noon: '25:00'");
        let t: Map<String, Value> = serde_json::from_str(r#"{"noon": " 9:5 "}"#).unwrap();
        assert_eq!(clean_slot_times(&t).unwrap()["noon"], "09:05");
        assert_eq!(py_repr("it's"), "\"it's\"");
    }
}
