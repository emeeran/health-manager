//! Periodic jobs (port of `app/core/jobs.py`, `services/digest_service.py`
//! and the cadences in `app/core/scheduler.py`). Every body is idempotent
//! and double-run-safe; notification dedupe compares decrypted titles.
//! Interval jobs first run one interval after start, like APScheduler;
//! cron times are UTC.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use chrono::{Datelike, Duration, NaiveDate, NaiveDateTime, Timelike, Utc};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use crate::SharedState;
use crate::backup;
use crate::db::{now_db, parse_db, to_db};
use crate::error::ApiResult;
use crate::model::{get_f, get_opt, get_s};
use crate::pyjson::float_repr;
use crate::routes::labs::{bp_stage_band, reference_ranges_json};
use crate::routes::medications::{supply, today};
use crate::routes::notifications::create as notify;

fn utc_now() -> NaiveDateTime {
    Utc::now().naive_utc()
}

/// Fire due reminders as notifications; advance repeats.
pub async fn process_reminders(state: &SharedState) -> ApiResult<usize> {
    let due = sqlx::query(
        "SELECT r.*, m.household_id AS hh FROM reminders r LEFT JOIN family_members m ON m.id = r.member_id \
         WHERE r.done = 0 AND r.remind_at <= ? ORDER BY r.rowid",
    )
    .bind(now_db())
    .fetch_all(&state.pool)
    .await?;
    for r in &due {
        let title = get_s(r, "title");
        if let Some(hh) = get_opt(r, "hh") {
            notify(state, &hh, &format!("Reminder: {title}"), Some(&title), None).await?;
        }
        let id = get_s(r, "id");
        let step = match get_s(r, "repeat").as_str() {
            "none" => {
                sqlx::query("UPDATE reminders SET done = 1 WHERE id = ?").bind(&id).execute(&state.pool).await?;
                continue;
            }
            "daily" => Duration::days(1),
            "weekly" => Duration::weeks(1),
            "monthly" => Duration::days(30),
            _ => continue,
        };
        if let Some(at) = parse_db(&get_s(r, "remind_at")) {
            sqlx::query("UPDATE reminders SET remind_at = ? WHERE id = ?")
                .bind(to_db(at + step))
                .bind(&id)
                .execute(&state.pool)
                .await?;
        }
    }
    Ok(due.len())
}

/// One notification per scheduled appointment in the next 24 hours.
pub async fn notify_upcoming_appointments(state: &SharedState) -> ApiResult<usize> {
    let now = utc_now();
    let rows = sqlx::query(
        "SELECT a.id, a.title, a.scheduled_at, m.household_id, m.name FROM appointments a \
         JOIN family_members m ON m.id = a.member_id \
         WHERE a.status = 'scheduled' AND a.notified_at IS NULL AND a.scheduled_at >= ? AND a.scheduled_at <= ?",
    )
    .bind(to_db(now))
    .bind(to_db(now + Duration::hours(24)))
    .fetch_all(&state.pool)
    .await?;
    for a in &rows {
        let when = parse_db(&get_s(a, "scheduled_at")).map(|t| t.format("%d %b %H:%M UTC").to_string()).unwrap_or_default();
        notify(
            state,
            &get_s(a, "household_id"),
            &format!("Appointment: {}", get_s(a, "title")),
            Some(&format!("{} — {when}", get_s(a, "name"))),
            None,
        )
        .await?;
        sqlx::query("UPDATE appointments SET notified_at = ? WHERE id = ?")
            .bind(to_db(now))
            .bind(get_s(a, "id"))
            .execute(&state.pool)
            .await?;
    }
    Ok(rows.len())
}

/// Delete refresh tokens expired more than a day ago.
pub async fn prune_tokens(state: &SharedState) -> ApiResult<u64> {
    Ok(sqlx::query("DELETE FROM refresh_tokens WHERE expires_at < ?")
        .bind(to_db(utc_now() - Duration::days(1)))
        .execute(&state.pool)
        .await?
        .rows_affected())
}

/// Lowercased, stripped decrypted titles of a household's recent notifications.
async fn recent_titles(state: &SharedState, household_id: &str, days: i64) -> ApiResult<Vec<String>> {
    let rows: Vec<String> =
        sqlx::query_scalar("SELECT title_encrypted FROM notifications WHERE household_id = ? AND created_at >= ?")
            .bind(household_id)
            .bind(to_db(utc_now() - Duration::days(days)))
            .fetch_all(&state.pool)
            .await?;
    Ok(rows.into_iter().map(|t| state.cipher.decrypt_opt(Some(t)).unwrap_or_default().trim().to_lowercase()).collect())
}

/// Refill notification once per medicine per window.
pub async fn check_refill_alerts(state: &SharedState) -> ApiResult<usize> {
    let day = today();
    let rows = sqlx::query(
        "SELECT med.*, m.household_id AS hh FROM medications med JOIN family_members m ON m.id = med.member_id \
         WHERE med.status = 'active' AND (med.end_date IS NOT NULL OR \
         (med.start_date IS NOT NULL AND med.duration_days IS NOT NULL)) ORDER BY med.rowid",
    )
    .fetch_all(&state.pool)
    .await?;
    let mut titles: HashMap<String, HashSet<String>> = HashMap::new();
    let mut created = 0;
    for med in &rows {
        let (ends, remaining) = supply(med, day);
        if !remaining.is_some_and(|r| r <= state.cfg.refill_alert_days) {
            continue;
        }
        let hh = get_s(med, "hh");
        if !titles.contains_key(&hh) {
            titles.insert(hh.clone(), recent_titles(state, &hh, 8).await?.into_iter().collect());
        }
        let seen = titles.get_mut(&hh).expect("inserted");
        let medicine = get_s(med, "medicine");
        let title = format!("Refill due: {medicine}");
        if !seen.insert(title.to_lowercase()) {
            continue;
        }
        let body = match ends {
            Some(end) => format!("{medicine} ends {end} — order a refill or review the course."),
            None => format!("{medicine} is ending soon — order a refill."),
        };
        notify(state, &hh, &title, Some(&body), None).await?;
        created += 1;
    }
    Ok(created)
}

/// Deterministic per-ISO-week title (the idempotency key).
pub fn digest_title(day: NaiveDate) -> String {
    let w = day.iso_week();
    format!("Weekly health digest — {} W{:02}", w.year(), w.week())
}

/// One Weekly Highlights notification per household per ISO week.
pub async fn weekly_digest(state: &SharedState) -> ApiResult<usize> {
    let households: Vec<String> = sqlx::query_scalar("SELECT id FROM households ORDER BY rowid").fetch_all(&state.pool).await?;
    let since = to_db(utc_now() - Duration::days(7));
    let mut delivered = 0;
    for hh in households {
        let in_hh = "member_id IN (SELECT id FROM family_members WHERE household_id = ?)";
        let records: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "SELECT count(*) FROM health_records WHERE {in_hh} AND is_deleted = 0 AND created_at >= ?"
        )))
        .bind(&hh)
        .bind(&since)
        .fetch_one(&state.pool)
        .await?;
        let vitals: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "SELECT count(*) FROM vital_measurements WHERE {in_hh} AND created_at >= ?"
        )))
        .bind(&hh)
        .bind(&since)
        .fetch_one(&state.pool)
        .await?;
        let mut sections = Vec::new();
        if records > 0 {
            sections.push(format!("Records:\n• {records} new health record(s) added"));
        }
        if vitals > 0 {
            sections.push(format!("Vitals:\n• {vitals} vital reading(s) logged"));
        }
        if sections.is_empty() {
            continue;
        }
        let title = digest_title(today());
        let needle = title.trim().to_lowercase();
        if recent_titles(state, &hh, 30).await?.iter().any(|t| t.contains(&needle)) {
            continue;
        }
        notify(state, &hh, &title, Some(&sections.join("\n")), None).await?;
        delivered += 1;
    }
    Ok(delivered)
}

/// HIGH / LOW when a reading sits outside its guideline band, else "".
pub fn vital_direction(vtype: &str, value: f64, secondary: Option<f64>, glucose_context: Option<&str>) -> &'static str {
    match vtype {
        "blood_pressure" => {
            let Some(dia) = secondary else { return "" };
            let label = bp_stage_band(value, dia)["label"].as_str().unwrap_or("").to_string();
            if label == "High BP (Stage 2)" || label == "Hypertensive crisis" {
                "HIGH"
            } else if value < 90.0 || dia < 50.0 {
                "LOW"
            } else {
                ""
            }
        }
        "blood_glucose" => {
            let ranges = &reference_ranges_json()["blood_glucose"];
            let ctx = glucose_context.filter(|c| !c.is_empty()).unwrap_or("random");
            let rng = ranges.get(ctx).filter(|r| r.is_object()).unwrap_or(&ranges["post_prandial"]);
            let (lo, hi) = (rng["normal_low"].as_f64().unwrap_or(f64::MIN), rng["normal_high"].as_f64().unwrap_or(f64::MAX));
            if value > hi {
                "HIGH"
            } else if value < lo {
                "LOW"
            } else {
                ""
            }
        }
        "spo2" if value < 90.0 => "LOW",
        "temperature" if value > 39.0 => "HIGH",
        "temperature" if value < 35.0 => "LOW",
        "heart_rate" if value > 120.0 => "HIGH",
        "heart_rate" if value < 50.0 => "LOW",
        _ => "",
    }
}

/// One notification per member / vital type / day with out-of-range readings.
pub async fn detect_anomalies(state: &SharedState) -> ApiResult<usize> {
    let rows = sqlx::query(
        "SELECT v.*, m.household_id AS hh, m.name AS member_name FROM vital_measurements v \
         JOIN family_members m ON m.id = v.member_id WHERE v.measured_at >= ? ORDER BY v.rowid",
    )
    .bind(to_db(utc_now() - Duration::days(7)))
    .fetch_all(&state.pool)
    .await?;
    struct Group {
        hh: String,
        name: String,
        vtype: String,
        day: String,
        count: usize,
        direction: &'static str,
        worst: (f64, Option<f64>),
    }
    let mut order: Vec<(String, String, String, String)> = Vec::new();
    let mut groups: HashMap<(String, String, String, String), Group> = HashMap::new();
    for v in &rows {
        let vtype = get_s(v, "vital_type");
        let value = get_f(v, "value_num").unwrap_or(0.0);
        let secondary = get_f(v, "value_secondary");
        let direction = vital_direction(&vtype, value, secondary, get_opt(v, "glucose_context").as_deref());
        if direction.is_empty() {
            continue;
        }
        let day = get_s(v, "measured_at").chars().take(10).collect::<String>();
        let key = (get_s(v, "hh"), get_s(v, "member_id"), vtype.clone(), day.clone());
        let g = groups.entry(key.clone()).or_insert_with(|| {
            order.push(key);
            Group {
                hh: get_s(v, "hh"),
                name: get_s(v, "member_name"),
                vtype,
                day,
                count: 0,
                direction,
                worst: (value, secondary),
            }
        });
        g.count += 1;
        if direction == "HIGH" {
            g.direction = "HIGH";
            g.worst = (value, secondary);
        }
    }
    let mut titles: HashMap<String, HashSet<String>> = HashMap::new();
    let mut created = 0;
    for key in order {
        let g = &groups[&key];
        let title = format!("Vital anomaly: {} {} out of range on {}", g.name, g.vtype, g.day);
        if !titles.contains_key(&g.hh) {
            titles.insert(g.hh.clone(), recent_titles(state, &g.hh, 8).await?.into_iter().collect());
        }
        if !titles.get_mut(&g.hh).expect("inserted").insert(title.to_lowercase()) {
            continue;
        }
        let value = match g.worst {
            (v, Some(s)) => format!("{}/{}", float_repr(v), float_repr(s)),
            (v, None) => float_repr(v),
        };
        let body = format!(
            "{} reading(s) out of range ({}, latest {value}) on {}. Review the vitals trend.",
            g.count, g.direction, g.day
        );
        notify(state, &g.hh, &title, Some(&body), None).await?;
        created += 1;
    }
    Ok(created)
}

fn stale(path: &Path, max_age: std::time::Duration) -> bool {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|m| std::time::SystemTime::now().duration_since(m).ok())
        .is_some_and(|age| age > max_age)
}

/// Delete stale staging files and `*.tmp` litter (older than 24 h).
pub fn cleanup_staging(state: &SharedState) -> usize {
    let root = &state.cfg.storage_path;
    let max_age = std::time::Duration::from_secs(24 * 3600);
    let mut candidates = Vec::new();
    if let Some(staging) = root.parent().map(|p| p.join("staging"))
        && let Ok(entries) = std::fs::read_dir(staging)
    {
        candidates.extend(entries.flatten().map(|e| e.path()).filter(|p| p.is_file()));
    }
    let mut stack = vec![root.clone()];
    while let Some(dir) = stack.pop() {
        for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else if p.extension().is_some_and(|x| x == "tmp") {
                candidates.push(p);
            }
        }
    }
    candidates.into_iter().filter(|p| stale(p, max_age) && std::fs::remove_file(p).is_ok()).count()
}

/// Re-hash the newest 25 attachments against their plaintext SHA-256.
pub async fn verify_file_integrity(state: &SharedState) -> ApiResult<(usize, usize)> {
    let rows = sqlx::query("SELECT id, file_path, content_hash FROM attachments ORDER BY created_at DESC LIMIT 25")
        .fetch_all(&state.pool)
        .await?;
    let (mut ok, mut failed) = (0, 0);
    for a in &rows {
        let path = state.cfg.storage_path.join(get_s(a, "file_path"));
        let good = std::fs::read(&path)
            .ok()
            .and_then(|b| state.cipher.decrypt_bytes(&b))
            .is_some_and(|plain| crate::crypto::hex(&Sha256::digest(&plain)) == get_s(a, "content_hash"));
        if good {
            ok += 1;
        } else {
            tracing::warn!("Integrity check failed for attachment {}", get_s(a, "id"));
            failed += 1;
        }
    }
    Ok((ok, failed))
}

/// The oldest household's backup schedule (off | daily | weekly).
pub async fn backup_schedule(state: &SharedState) -> String {
    let raw: Option<Option<String>> = sqlx::query_scalar("SELECT settings_json FROM households ORDER BY created_at LIMIT 1")
        .fetch_optional(&state.pool)
        .await
        .ok()
        .flatten();
    raw.flatten()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.get("backup_schedule").and_then(Value::as_str).map(String::from))
        .filter(|s| matches!(s.as_str(), "off" | "daily" | "weekly"))
        .unwrap_or_else(|| "daily".into())
}

fn py_utc_iso() -> String {
    Utc::now().format("%Y-%m-%dT%H:%M:%S%.6f+00:00").to_string()
}

/// Copy to BACKUP_COPY_DIR, record the outcome, notify admins on failure.
pub async fn copy_backup_offsite(state: &SharedState, archive: &Path) -> bool {
    if state.cfg.backup_copy_dir.is_none() {
        return false;
    }
    let now = py_utc_iso();
    let mut st = backup::read_state(&state.cfg);
    let name = archive.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let (cfg, path) = (state.cfg.clone(), archive.to_path_buf());
    let result = tokio::task::spawn_blocking(move || backup::copy_offsite(&cfg, &path))
        .await
        .unwrap_or_else(|e| Err(std::io::Error::other(e.to_string())));
    match result {
        Err(e) => {
            tracing::warn!("Backup copy failed: {e}");
            st.insert("last_copy_error".into(), json!(e.to_string()));
            st.insert("last_copy_error_at".into(), json!(now));
            backup::write_state(&state.cfg, &st);
            let admins: Vec<String> = sqlx::query_scalar(
                "SELECT h.id FROM households h JOIN users u ON u.id = h.primary_user_id WHERE u.role = 'admin'",
            )
            .fetch_all(&state.pool)
            .await
            .unwrap_or_default();
            for hh in admins {
                let _ = notify(state, &hh, "Backup copy failed", Some(&format!("{name}: {e}")), None).await;
            }
            false
        }
        Ok(()) => {
            st.insert("last_copy_at".into(), json!(now));
            st.insert("last_copy_archive".into(), json!(name));
            st.insert("last_copy_error".into(), Value::Null);
            backup::write_state(&state.cfg, &st);
            true
        }
    }
}

/// Create one archive now, record state, copy, apply retention.
pub async fn run_backup_now(state: &SharedState) -> Result<Value, String> {
    let archive = backup::create_backup(&state.cfg, &state.cipher).await.map_err(|e| format!("{e:?}"))?;
    let created = py_utc_iso();
    let mut st: Map<String, Value> = backup::read_state(&state.cfg);
    let name = archive.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    st.insert("last_run".into(), json!(created));
    st.insert("last_archive".into(), json!(name));
    backup::write_state(&state.cfg, &st);
    copy_backup_offsite(state, &archive).await;
    let pruned = backup::prune_old_archives(&state.cfg, state.cfg.backup_retention_days);
    let size = std::fs::metadata(&archive).map(|m| m.len()).unwrap_or(0);
    tracing::info!("Backup archive created: {name} ({size} bytes, pruned {pruned} old)");
    Ok(json!({ "filename": name, "size_bytes": size, "created_at": created }))
}

/// Hourly tick gated on the household schedule and the last run.
pub async fn backup_database(state: &SharedState) -> bool {
    let interval = match backup_schedule(state).await.as_str() {
        "daily" => 86400,
        "weekly" => 604800,
        _ => return false,
    };
    if let Some(last) = backup::read_state(&state.cfg).get("last_run").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        let elapsed = chrono::DateTime::parse_from_rfc3339(last)
            .map(|t| (Utc::now() - t.with_timezone(&Utc)).num_seconds())
            .unwrap_or(interval);
        if elapsed < interval {
            return false;
        }
    }
    match run_backup_now(state).await {
        Ok(_) => true,
        Err(e) => {
            tracing::error!("Scheduled backup failed: {e}");
            false
        }
    }
}

// ── scheduler ─────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq)]
enum Job {
    Reminders,
    Appointments,
    PruneTokens,
    Refills,
    RotateBackups,
    WeeklyDigest,
    Anomalies,
    CleanupStaging,
    FileIntegrity,
    BackupTick,
}

enum Cadence {
    Every(Duration),
    /// Daily at hh:00 UTC.
    DailyAt(u32),
    /// Mondays at hh:00 UTC.
    MondayAt(u32),
}

const JOBS: &[(Job, Cadence)] = &[
    (Job::Reminders, Cadence::Every(Duration::seconds(60))),
    (Job::Appointments, Cadence::Every(Duration::minutes(15))),
    (Job::PruneTokens, Cadence::Every(Duration::hours(24))),
    (Job::Refills, Cadence::Every(Duration::hours(24))),
    (Job::RotateBackups, Cadence::DailyAt(6)),
    (Job::WeeklyDigest, Cadence::MondayAt(8)),
    (Job::Anomalies, Cadence::Every(Duration::hours(6))),
    (Job::CleanupStaging, Cadence::Every(Duration::minutes(60))),
    (Job::FileIntegrity, Cadence::Every(Duration::hours(24))),
    (Job::BackupTick, Cadence::Every(Duration::minutes(60))),
];

fn next_run(cadence: &Cadence, after: NaiveDateTime) -> NaiveDateTime {
    match cadence {
        Cadence::Every(d) => after + *d,
        Cadence::DailyAt(h) | Cadence::MondayAt(h) => {
            let mut t = after.date().and_hms_opt(*h, 0, 0).expect("valid hour");
            loop {
                let weekday_ok = !matches!(cadence, Cadence::MondayAt(_)) || t.weekday() == chrono::Weekday::Mon;
                if t > after && weekday_ok {
                    return t;
                }
                t += Duration::days(1);
            }
        }
    }
}

async fn run(state: &SharedState, job: Job) {
    let r: Result<String, String> = match job {
        Job::Reminders => process_reminders(state).await.map(|n| n.to_string()).map_err(|e| format!("{e:?}")),
        Job::Appointments => notify_upcoming_appointments(state).await.map(|n| n.to_string()).map_err(|e| format!("{e:?}")),
        Job::PruneTokens => prune_tokens(state).await.map(|n| n.to_string()).map_err(|e| format!("{e:?}")),
        Job::Refills => check_refill_alerts(state).await.map(|n| n.to_string()).map_err(|e| format!("{e:?}")),
        Job::RotateBackups => Ok(backup::prune_old_archives(&state.cfg, state.cfg.backup_retention_days).to_string()),
        Job::WeeklyDigest => weekly_digest(state).await.map(|n| n.to_string()).map_err(|e| format!("{e:?}")),
        Job::Anomalies => detect_anomalies(state).await.map(|n| n.to_string()).map_err(|e| format!("{e:?}")),
        Job::CleanupStaging => Ok(cleanup_staging(state).to_string()),
        Job::FileIntegrity => verify_file_integrity(state).await.map(|r| format!("{r:?}")).map_err(|e| format!("{e:?}")),
        Job::BackupTick => Ok(backup_database(state).await.to_string()),
    };
    match r {
        Ok(out) => tracing::debug!("job {job:?}: {out}"),
        Err(e) => tracing::error!("job {job:?} failed: {e}"),
    }
}

/// Run the jobs on their cadences until the task is aborted.
pub async fn scheduler(state: SharedState) {
    let start = utc_now();
    let mut next: Vec<NaiveDateTime> = JOBS.iter().map(|(_, c)| next_run(c, start)).collect();
    let mut tick = tokio::time::interval(std::time::Duration::from_secs(15));
    loop {
        tick.tick().await;
        let now = utc_now();
        for (i, (job, cadence)) in JOBS.iter().enumerate() {
            if now >= next[i] {
                run(&state, *job).await;
                // Coalesce missed runs (APScheduler default): one run, then
                // the next slot after now.
                next[i] = next_run(cadence, now.with_nanosecond(0).unwrap_or(now));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn directions_and_titles() {
        assert_eq!(vital_direction("blood_pressure", 165.0, Some(95.0), None), "HIGH");
        assert_eq!(vital_direction("blood_pressure", 85.0, Some(60.0), None), "LOW");
        assert_eq!(vital_direction("blood_pressure", 120.0, None, None), "");
        assert_eq!(vital_direction("blood_glucose", 120.0, None, Some("fasting")), "HIGH");
        assert_eq!(vital_direction("blood_glucose", 120.0, None, None), "");
        assert_eq!(vital_direction("temperature", 34.0, None, None), "LOW");
        let d = NaiveDate::from_ymd_opt(2027, 1, 1).unwrap();
        assert_eq!(digest_title(d), "Weekly health digest — 2026 W53");
    }

    #[test]
    fn cron_cadences() {
        let t = |s| NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S").unwrap();
        // 2026-12-13 is a Sunday.
        assert_eq!(next_run(&Cadence::DailyAt(6), t("2026-12-13 07:00:00")), t("2026-12-14 06:00:00"));
        assert_eq!(next_run(&Cadence::DailyAt(6), t("2026-12-13 05:00:00")), t("2026-12-13 06:00:00"));
        assert_eq!(next_run(&Cadence::MondayAt(8), t("2026-12-13 09:00:00")), t("2026-12-14 08:00:00"));
        assert_eq!(next_run(&Cadence::MondayAt(8), t("2026-12-14 08:00:00")), t("2026-12-21 08:00:00"));
    }
}
