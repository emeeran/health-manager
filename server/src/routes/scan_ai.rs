//! Optional AI reading of scanned records (port of `app/routers/scan_ai.py`
//! and `app/services/scan_ai.py`). Off by default.
//!
//! The device reads a document on-device (OCR or the PDF text layer) and can
//! then ask for structured fields from a model the household chose: a local
//! Ollama, any OpenAI-compatible service, or Anthropic. The answer is only a
//! proposal: the review screen shows every field and nothing is saved until
//! the user approves it. Keep prompts, limits, messages and normalisation
//! identical to the Python module.

use std::collections::BTreeSet;
use std::net::IpAddr;
use std::sync::OnceLock;
use std::time::Duration;

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{Map, Value, json};

use crate::SharedState;
use crate::auth::{User, household_membership};
use crate::error::{ApiError, ApiResult};
use crate::pyjson;
use crate::validate::{Fields, JsonBody, Str, boolean, enumv, list, string};

const SETTINGS_KEY: &str = "scan_ai";
const PROVIDERS: &[&str] = &["ollama", "openai", "anthropic"];
const KINDS: &[&str] = &["lab_report", "prescription", "visit_note"];
const SLOTS: &[&str] = &["morning", "breakfast", "noon", "evening", "dinner", "bedtime"];
const MAX_TEXT: usize = 60_000;
/// Page photos for handwriting: JPEG, base64, at most this many and this long
/// each (~3 MB of image; the device sends ~1600px pages well under it).
const MAX_IMAGES: usize = 6;
const MAX_IMAGE_B64: usize = 4_000_000;
const MAX_ROWS: usize = 100;
const MAX_FIELD: usize = 2_000;
const LIST_TIMEOUT: Duration = Duration::from_secs(15);
const EXTRACT_TIMEOUT: Duration = Duration::from_secs(180);
/// A local Ollama on a CPU may first have to load a multi-GB vision model.
const LOCAL_EXTRACT_TIMEOUT: Duration = Duration::from_secs(600);
/// Models that take Anthropic's server-side refusal fallback.
const FALLBACK_MODELS: &[&str] =
    &["claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"];
const FALLBACK_BETA: &str = "server-side-fallback-2026-07-01";

fn default_base_url(provider: &str) -> &'static str {
    match provider {
        "openai" => "https://api.openai.com/v1",
        "anthropic" => "https://api.anthropic.com",
        _ => "http://localhost:11434/v1",
    }
}

pub fn router() -> Router<SharedState> {
    Router::new()
        .route("/settings", get(get_settings).put(put_settings))
        .route("/models", post(list_models_route))
        .route("/extract", post(extract_route))
}

/// A provider failure shown to the user (502).
struct ScanAiError(String);

fn fail<T>(msg: &str) -> Result<T, ScanAiError> {
    Err(ScanAiError(msg.to_string()))
}

// ── settings ────────────────────────────────────────────────────────────

#[derive(Clone)]
struct Config {
    enabled: bool,
    provider: String,
    base_url: String,
    model: String,
    /// Fernet token.
    api_key: Option<String>,
}

fn settings_of(raw: Option<String>) -> Map<String, Value> {
    raw.filter(|s| !s.is_empty())
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn read_config(settings: &Map<String, Value>) -> Config {
    let empty = Map::new();
    let stored = settings.get(SETTINGS_KEY).and_then(Value::as_object).unwrap_or(&empty);
    let provider = stored
        .get("provider")
        .and_then(Value::as_str)
        .filter(|p| PROVIDERS.contains(p))
        .unwrap_or("ollama")
        .to_string();
    let base_url = stored
        .get("base_url")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(default_base_url(&provider))
        .to_string();
    Config {
        enabled: stored.get("enabled") == Some(&Value::Bool(true)),
        base_url,
        model: stored.get("model").and_then(Value::as_str).unwrap_or("").to_string(),
        api_key: stored.get("api_key").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string),
        provider,
    }
}

fn public_config(c: &Config) -> Json<Value> {
    Json(json!({
        "enabled": c.enabled,
        "provider": c.provider,
        "base_url": c.base_url,
        "model": c.model,
        "has_api_key": c.api_key.is_some(),
    }))
}

async fn household_settings(state: &SharedState, hid: &str) -> ApiResult<Map<String, Value>> {
    let raw: Option<String> = sqlx::query_scalar("SELECT settings_json FROM households WHERE id = ?")
        .bind(hid)
        .fetch_optional(&state.pool)
        .await?
        .flatten();
    Ok(settings_of(raw))
}

/// Error message, or None when the URL is usable. Loopback and LAN
/// addresses are allowed (that is where Ollama runs); link-local and
/// cloud-metadata endpoints are not.
fn validate_base_url(url: &str) -> Option<&'static str> {
    const INVALID: &str = "Enter a valid http:// or https:// URL";
    const BLOCKED: &str = "That address is not allowed";
    let Ok(parsed) = reqwest::Url::parse(url) else { return Some(INVALID) };
    if !matches!(parsed.scheme(), "http" | "https") {
        return Some(INVALID);
    }
    let ip = match parsed.host() {
        None => return Some(INVALID),
        Some(url::Host::Domain(d)) => {
            let d = d.to_lowercase();
            let d = d.trim_end_matches('.');
            if d.is_empty() {
                return Some(INVALID);
            }
            if matches!(d, "metadata.google.internal" | "metadata") {
                return Some(BLOCKED);
            }
            return None;
        }
        Some(url::Host::Ipv4(v4)) => IpAddr::V4(v4),
        Some(url::Host::Ipv6(v6)) => v6.to_ipv4_mapped().map_or(IpAddr::V6(v6), IpAddr::V4),
    };
    let blocked = match ip {
        IpAddr::V4(v4) => v4.is_link_local() || v4.is_unspecified() || v4.is_multicast(),
        IpAddr::V6(v6) => v6.is_unicast_link_local() || v6.is_unspecified() || v6.is_multicast(),
    };
    blocked.then_some(BLOCKED)
}

fn bad_url(url: &str) -> ApiResult<()> {
    match validate_base_url(url) {
        Some(msg) => Err(ApiError::new(StatusCode::BAD_REQUEST, msg)),
        None => Ok(()),
    }
}

async fn admin_household(state: &SharedState, user: &User) -> ApiResult<crate::auth::Household> {
    let hh = household_membership(state, user).await?;
    if hh.role != "admin" {
        return Err(ApiError::forbidden("Household admin role required"));
    }
    Ok(hh)
}

async fn get_settings(State(state): State<SharedState>, user: User) -> ApiResult<Json<Value>> {
    let hh = household_membership(&state, &user).await?;
    Ok(public_config(&read_config(&household_settings(&state, &hh.id).await?)))
}

async fn put_settings(State(state): State<SharedState>, user: User, JsonBody(body): JsonBody) -> ApiResult<Json<Value>> {
    let mut f = Fields::new(&body);
    let enabled = f.req("enabled", boolean);
    let provider = f.req("provider", enumv(PROVIDERS));
    let base_url = f.req_str("base_url", Str::range(1, 500));
    let model = f.str_or("model", Str::max(200), "");
    let api_key = f.opt_str("api_key", Str::max(500));
    f.finish()?;
    let (enabled, provider) = (enabled.expect("validated"), provider.expect("validated"));
    let hh = admin_household(&state, &user).await?;
    let base_url = base_url.trim().to_string();
    let model = model.trim().to_string();
    bad_url(&base_url)?;
    if enabled && model.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "Pick a model before turning AI reading on"));
    }
    let mut settings = household_settings(&state, &hh.id).await?;
    let current = read_config(&settings);
    let api_key = match api_key {
        Some(key) => {
            let key = key.trim();
            if key.is_empty() { None } else { state.cipher.encrypt_opt(Some(key)) }
        }
        // A key belongs to one provider; never send it to another.
        None if current.provider != provider => None,
        None => current.api_key,
    };
    let config = Config { enabled, provider, base_url, model, api_key };
    let mut stored = Map::new();
    stored.insert("enabled".into(), json!(config.enabled));
    stored.insert("provider".into(), json!(config.provider));
    stored.insert("base_url".into(), json!(config.base_url));
    stored.insert("model".into(), json!(config.model));
    if let Some(key) = &config.api_key {
        stored.insert("api_key".into(), json!(key));
    }
    settings.insert(SETTINGS_KEY.into(), Value::Object(stored));
    sqlx::query("UPDATE households SET settings_json = ? WHERE id = ?")
        .bind(pyjson::dumps(&Value::Object(settings), pyjson::DEFAULT))
        .bind(&hh.id)
        .execute(&state.pool)
        .await?;
    Ok(public_config(&config))
}

async fn list_models_route(
    State(state): State<SharedState>,
    user: User,
    JsonBody(body): JsonBody,
) -> ApiResult<Json<Value>> {
    let mut f = Fields::new(&body);
    let provider = f.req("provider", enumv(PROVIDERS));
    let base_url = f.req_str("base_url", Str::range(1, 500));
    let api_key = f.opt_str("api_key", Str::max(500));
    f.finish()?;
    let provider = provider.expect("validated");
    let hh = admin_household(&state, &user).await?;
    let base_url = base_url.trim().to_string();
    bad_url(&base_url)?;
    let api_key = match api_key {
        Some(key) => Some(key.trim().to_string()).filter(|k| !k.is_empty()),
        None => {
            let current = read_config(&household_settings(&state, &hh.id).await?);
            if current.provider == provider { state.cipher.decrypt_opt(current.api_key) } else { None }
        }
    };
    match list_models(&provider, &base_url, api_key.as_deref()).await {
        Ok(models) => Ok(Json(json!({ "models": models }))),
        Err(ScanAiError(msg)) => Err(ApiError::new(StatusCode::BAD_GATEWAY, msg)),
    }
}

async fn extract_route(State(state): State<SharedState>, user: User, JsonBody(body): JsonBody) -> ApiResult<Json<Value>> {
    let mut f = Fields::new(&body);
    // Empty text is fine with page images (handwriting OCR often reads nothing).
    let text = f.dflt("text", string(Str::max(MAX_TEXT)));
    let images = f.dflt("images", list(None, Some(MAX_IMAGES), string(Str::max(MAX_IMAGE_B64))));
    f.finish()?;
    let text = text.unwrap_or_default();
    let images = images.unwrap_or_default();
    let hh = household_membership(&state, &user).await?;
    let config = read_config(&household_settings(&state, &hh.id).await?);
    if !config.enabled || config.model.is_empty() {
        return Err(ApiError::conflict("AI reading is turned off"));
    }
    if text.trim().is_empty() && images.is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "Send the document text or page images"));
    }
    if let Some(msg) = image_error(&images) {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, msg));
    }
    let api_key = state.cipher.decrypt_opt(config.api_key.clone());
    match extract(&config, api_key.as_deref(), &text, &images).await {
        Ok(record) => Ok(Json(json!({ "provider": config.provider, "model": config.model, "record": record }))),
        Err(ScanAiError(msg)) => Err(ApiError::new(StatusCode::BAD_GATEWAY, msg)),
    }
}

// ── the request ─────────────────────────────────────────────────────────

const SYSTEM_PROMPT: &str = "You read text that OCR extracted from a medical document \
(a lab report, a prescription, or a visit note / discharge summary) and return \
its contents as JSON. OCR text can contain misread characters: fix obvious \
misreads (for example \"HbAlc\" is HbA1c, \"71\" next to a 4.0-5.6 range is 7.1) \
but never invent values that are not in the text. Use null for anything the \
document does not state.

Fields:
- kind: \"lab_report\", \"prescription\" or \"visit_note\".
- record_date: the report/visit date as YYYY-MM-DD (not a birth date).
- doctor_name: the treating doctor, without degrees. facility: the hospital, \
clinic or lab.
- reason: complaints / reason for visit. diagnosis. investigations: tests \
ordered or done. advice: instructions, follow-up, notes.
- labs: one entry per test result: test_name, result (as printed, e.g. \"7.1\" \
or \"Negative\"), units, ref_range (e.g. \"4.0 - 5.6\"), flag (\"H\", \"L\" or null).
- medicines: one entry per prescribed medicine: medicine (name and strength \
as written), dose_form (Tab, Cap, Inj, Syp, Cream, Drops, Inhaler or Other), \
dosage (amount per dose, e.g. \"1 tab\"), frequency (the dosing schedule \
exactly as written, e.g. \"1-0-1\", \"BD\", \"OD\", \"HS\", \"SOS\"), slots (when to take it, any of \
morning, breakfast, noon, evening, dinner, bedtime; 1-0-1 means morning and \
dinner, 1-1-1 morning, noon and dinner, OD morning, BD morning and dinner, \
TDS morning, noon and dinner, HS bedtime), timing (\"Before food\", \"After food\" \
or \"With food\"), duration_days (a number of days), prn (true for SOS / as \
needed).";

fn user_prompt(text: &str) -> String {
    format!(
        "Return only a JSON object with exactly these keys: kind, record_date, \
doctor_name, facility, reason, diagnosis, investigations, advice, labs, \
medicines.\n\nDocument text:\n<document>\n{text}\n</document>"
    )
}

const IMAGES_NOTE: &str = "The document's pages are attached as images, in order. They are the source \
of truth: the OCR text above may be garbled or empty, above all for \
handwriting. Read handwritten parts carefully and transcribe them; when a \
word cannot be read, leave it out rather than guess. Write every field in \
English, translating anything written in another language.";

fn user_prompt_with_images(text: &str) -> String {
    format!("{}\n\n{IMAGES_NOTE}", user_prompt(text))
}

/// Pages must be base64 JPEGs ("/9j/" is the JPEG magic, base64'd).
fn image_error(images: &[String]) -> Option<&'static str> {
    let is_b64 = |s: &str| {
        let body = s.trim_end_matches('=');
        s.len() - body.len() <= 2
            && !body.is_empty()
            && body.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')
    };
    images.iter().any(|i| !i.starts_with("/9j/") || !is_b64(i)).then_some("Page images must be base64 JPEG")
}

fn response_schema() -> Value {
    let s = json!({"type": ["string", "null"]});
    json!({
        "type": "object",
        "properties": {
            "kind": {"type": "string", "enum": KINDS},
            "record_date": s, "doctor_name": s, "facility": s, "reason": s,
            "diagnosis": s, "investigations": s, "advice": s,
            "labs": {"type": "array", "items": {
                "type": "object",
                "properties": {
                    "test_name": {"type": "string"}, "result": {"type": "string"},
                    "units": s, "ref_range": s, "flag": s,
                },
                "required": ["test_name", "result", "units", "ref_range", "flag"],
                "additionalProperties": false,
            }},
            "medicines": {"type": "array", "items": {
                "type": "object",
                "properties": {
                    "medicine": {"type": "string"}, "dose_form": s, "dosage": s,
                    "frequency": {"type": ["string", "null"]},
                    "slots": {"type": "array", "items": {"type": "string", "enum": SLOTS}},
                    "timing": s,
                    "duration_days": {"type": ["integer", "null"]},
                    "prn": {"type": "boolean"},
                },
                "required": ["medicine", "dose_form", "dosage", "frequency", "slots", "timing", "duration_days", "prn"],
                "additionalProperties": false,
            }},
        },
        "required": ["kind", "record_date", "doctor_name", "facility", "reason", "diagnosis",
                     "investigations", "advice", "labs", "medicines"],
        "additionalProperties": false,
    })
}

// ── normalisation (identical to the Python module) ──────────────────────

fn text_of(v: Option<&Value>) -> Option<String> {
    let s = match v? {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => return None,
    };
    let cut: String = s.trim().chars().take(MAX_FIELD).collect();
    let cut = cut.trim();
    (!cut.is_empty()).then(|| cut.to_string())
}

fn date_of(v: Option<&Value>) -> Option<String> {
    let s = text_of(v)?;
    let b = s.as_bytes();
    let shape = b.len() == 10
        && b.iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() });
    (shape && chrono::NaiveDate::parse_from_str(&s, "%Y-%m-%d").is_ok()).then_some(s)
}

fn flag_of(v: Option<&Value>) -> Value {
    match text_of(v).unwrap_or_default().to_uppercase().as_str() {
        "H" | "HIGH" => json!("H"),
        "L" | "LOW" => json!("L"),
        _ => Value::Null,
    }
}

fn days_of(v: Option<&Value>) -> Value {
    let Some(Value::Number(n)) = v else { return Value::Null };
    let days = n.as_i64().or_else(|| n.as_f64().filter(|f| f.fract() == 0.0 && f.abs() < 1e15).map(|f| f as i64));
    match days {
        Some(d) if (1..=3650).contains(&d) => json!(d),
        _ => Value::Null,
    }
}

fn normalize(data: &Value) -> Result<Value, ScanAiError> {
    let Some(obj) = data.as_object() else { return fail("The model's answer was not a JSON object") };
    let rows = |key: &str| obj.get(key).and_then(Value::as_array).cloned().unwrap_or_default();
    let mut labs = Vec::new();
    for row in rows("labs") {
        let Some(row) = row.as_object() else { continue };
        let (Some(name), Some(result)) = (text_of(row.get("test_name")), text_of(row.get("result"))) else {
            continue;
        };
        labs.push(json!({
            "test_name": name,
            "result": result,
            "units": text_of(row.get("units")),
            "ref_range": text_of(row.get("ref_range")),
            "flag": flag_of(row.get("flag")),
        }));
        if labs.len() == MAX_ROWS {
            break;
        }
    }
    let mut medicines = Vec::new();
    for row in rows("medicines") {
        let Some(row) = row.as_object() else { continue };
        let Some(name) = text_of(row.get("medicine")) else { continue };
        let mut slots: Vec<String> = Vec::new();
        for slot in row.get("slots").and_then(Value::as_array).into_iter().flatten() {
            if let Some(s) = slot.as_str() {
                let s = s.trim().to_lowercase();
                if SLOTS.contains(&s.as_str()) && !slots.contains(&s) {
                    slots.push(s);
                }
            }
        }
        medicines.push(json!({
            "medicine": name,
            "dose_form": text_of(row.get("dose_form")),
            "dosage": text_of(row.get("dosage")),
            "frequency": text_of(row.get("frequency")),
            "slots": slots,
            "timing": text_of(row.get("timing")),
            "duration_days": days_of(row.get("duration_days")),
            "prn": row.get("prn") == Some(&Value::Bool(true)),
        }));
        if medicines.len() == MAX_ROWS {
            break;
        }
    }
    let kind = obj.get("kind").and_then(Value::as_str).filter(|k| KINDS.contains(k)).unwrap_or("visit_note");
    Ok(json!({
        "kind": kind,
        "record_date": date_of(obj.get("record_date")),
        "doctor_name": text_of(obj.get("doctor_name")),
        "facility": text_of(obj.get("facility")),
        "reason": text_of(obj.get("reason")),
        "diagnosis": text_of(obj.get("diagnosis")),
        "investigations": text_of(obj.get("investigations")),
        "advice": text_of(obj.get("advice")),
        "labs": labs,
        "medicines": medicines,
    }))
}

/// The JSON object in a model's reply (tolerates code fences / chatter).
fn parse_json_answer(text: &str) -> Result<Value, ScanAiError> {
    let text = text.trim();
    if let Ok(v) = serde_json::from_str::<Value>(text) {
        return Ok(v);
    }
    if let (Some(start), Some(end)) = (text.find('{'), text.rfind('}'))
        && end > start
        && let Ok(v) = serde_json::from_str::<Value>(&text[start..=end])
    {
        return Ok(v);
    }
    fail("The model's answer was not valid JSON")
}

// ── providers ───────────────────────────────────────────────────────────

/// One HTTP client for all providers (TLS: see `crate::tls`).
fn http() -> reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            crate::tls::install();
            let tls = crate::tls::client_config();
            reqwest::Client::builder()
                .tls_backend_preconfigured(tls)
                .connect_timeout(Duration::from_secs(10))
                .build()
                .expect("http client")
        })
        .clone()
}

fn status_error(code: u16) -> ScanAiError {
    ScanAiError(match code {
        401 | 403 => "The provider rejected the API key".into(),
        404 => "The provider did not find that model or URL".into(),
        429 => "The provider is rate limiting requests; try again shortly".into(),
        _ => format!("The provider returned HTTP {code}"),
    })
}

fn transport_error(e: &reqwest::Error) -> ScanAiError {
    if e.is_timeout() {
        ScanAiError("The provider did not answer in time".into())
    } else {
        ScanAiError("Could not connect to the provider".into())
    }
}

fn with_key(req: reqwest::RequestBuilder, api_key: Option<&str>) -> reqwest::RequestBuilder {
    match api_key {
        Some(key) => req.header("Authorization", format!("Bearer {key}")),
        None => req,
    }
}

fn anthropic_client(base_url: &str, api_key: Option<&str>, timeout: Duration) -> Result<anthropic::Client, ScanAiError> {
    let Some(key) = api_key else { return fail("Add an API key for Anthropic") };
    anthropic::Client::builder()
        .api_key(key)
        .base_url(base_url)
        .http_client(http())
        .timeout(timeout)
        .max_retries(1)
        .build()
        .map_err(|_| ScanAiError("The provider request failed".into()))
}

fn anthropic_error(e: &anthropic::CallError) -> ScanAiError {
    match e {
        anthropic::CallError::Timeout(_) => ScanAiError("The provider did not answer in time".into()),
        anthropic::CallError::Connection(_) => ScanAiError("Could not connect to the provider".into()),
        _ => match e.status() {
            Some(status) => status_error(status.as_u16()),
            None => ScanAiError("The provider request failed".into()),
        },
    }
}

async fn list_models(provider: &str, base_url: &str, api_key: Option<&str>) -> Result<Vec<String>, ScanAiError> {
    if provider == "anthropic" {
        let client = anthropic_client(base_url, api_key, LIST_TIMEOUT)?;
        let params = anthropic::types::models::ModelListParams::new().limit(100);
        let page = client.models().list(params).await.map_err(|e| anthropic_error(&e))?;
        let mut ids: Vec<String> = page.data.into_iter().map(|m| m.id).collect();
        ids.sort();
        return Ok(ids);
    }
    let url = format!("{}/models", base_url.trim_end_matches('/'));
    let resp = with_key(http().get(url), api_key)
        .timeout(LIST_TIMEOUT)
        .send()
        .await
        .map_err(|e| transport_error(&e))?;
    if resp.status() != reqwest::StatusCode::OK {
        return Err(status_error(resp.status().as_u16()));
    }
    let body = resp.bytes().await.map_err(|e| transport_error(&e))?;
    let rows = serde_json::from_slice::<Value>(&body).ok().and_then(|v| v.get("data").cloned());
    let Some(Value::Array(rows)) = rows else { return fail("The provider's model list was not understood") };
    let ids: BTreeSet<String> =
        rows.iter().filter_map(|r| r.get("id").and_then(Value::as_str)).map(str::to_string).collect();
    Ok(ids.into_iter().collect())
}

async fn openai_extract(
    config: &Config,
    api_key: Option<&str>,
    text: &str,
    images: &[String],
) -> Result<String, ScanAiError> {
    let content = if images.is_empty() {
        json!(user_prompt(text))
    } else {
        let mut parts = vec![json!({"type": "text", "text": user_prompt_with_images(text)})];
        parts.extend(images.iter().map(|image| {
            json!({"type": "image_url", "image_url": {"url": format!("data:image/jpeg;base64,{image}")}})
        }));
        Value::Array(parts)
    };
    let mut body = json!({
        "model": config.model,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": content},
        ],
        "response_format": {"type": "json_object"},
        "stream": false,
    });
    if config.provider == "ollama" {
        body["temperature"] = json!(0);
    }
    let url = format!("{}/chat/completions", config.base_url.trim_end_matches('/'));
    let resp = with_key(http().post(url), api_key)
        .header("Content-Type", "application/json")
        .body(body.to_string())
        .timeout(if config.provider == "ollama" { LOCAL_EXTRACT_TIMEOUT } else { EXTRACT_TIMEOUT })
        .send()
        .await
        .map_err(|e| transport_error(&e))?;
    if resp.status() != reqwest::StatusCode::OK {
        return Err(status_error(resp.status().as_u16()));
    }
    let bytes = resp.bytes().await.map_err(|e| transport_error(&e))?;
    let parsed: Value =
        serde_json::from_slice(&bytes).map_err(|_| ScanAiError("The provider's answer was not understood".into()))?;
    let Some(choice) = parsed.get("choices").and_then(|c| c.get(0)) else {
        return fail("The provider's answer was not understood");
    };
    let Some(content) = choice.get("message").and_then(|m| m.get("content")) else {
        return fail("The provider's answer was not understood");
    };
    if choice.get("finish_reason").and_then(Value::as_str) == Some("length") {
        return fail("The model's answer was cut off");
    }
    match content.as_str() {
        Some(s) => Ok(s.to_string()),
        None => fail("The provider's answer was not understood"),
    }
}

async fn anthropic_extract(
    config: &Config,
    api_key: Option<&str>,
    text: &str,
    images: &[String],
) -> Result<String, ScanAiError> {
    use anthropic::types::beta::messages as beta;

    let client = anthropic_client(&config.base_url, api_key, EXTRACT_TIMEOUT)?;
    let message = if images.is_empty() {
        beta::BetaMessageParam::user(user_prompt(text))
    } else {
        let mut blocks: Vec<beta::BetaContentBlockParam> = images
            .iter()
            .map(|image| {
                let source = beta::BetaBase64ImageSource::builder()
                    .data(image.as_str())
                    .media_type(beta::BetaBase64ImageSourceMediaType::Jpeg)
                    .build();
                beta::BetaImageBlockParam::new(source).into()
            })
            .collect();
        blocks.push(user_prompt_with_images(text).into());
        beta::BetaMessageParam::user(blocks)
    };
    let mut params = beta::MessageCreateParams::new(config.model.as_str(), [message], 16000)
    .system(SYSTEM_PROMPT)
    .output_config(beta::BetaOutputConfig::new().format(beta::BetaJsonOutputFormat::new(response_schema())));
    if FALLBACK_MODELS.contains(&config.model.as_str()) {
        params = params.add_beta(FALLBACK_BETA).fallbacks(beta::BetaFallbacksParam::Default);
    }
    let message = client.beta().messages().create(params).await.map_err(|e| anthropic_error(&e))?;
    match message.stop_reason {
        Some(beta::BetaStopReason::Refusal) => return fail("The model declined to read this document"),
        Some(beta::BetaStopReason::MaxTokens) => return fail("The model's answer was cut off"),
        _ => {}
    }
    // After a refusal fallback, only blocks after the fallback marker are the
    // answering model's.
    let start = message.content.iter().rposition(|b| b.kind() == "fallback").map_or(0, |i| i + 1);
    let mut out = String::new();
    let mut found = false;
    for block in &message.content[start..] {
        if let beta::BetaContentBlock::Text(t) = block {
            out.push_str(&t.text);
            found = true;
        }
    }
    if !found {
        return fail("The provider's answer was not understood");
    }
    Ok(out)
}

async fn extract(config: &Config, api_key: Option<&str>, text: &str, images: &[String]) -> Result<Value, ScanAiError> {
    let answer = if config.provider == "anthropic" {
        anthropic_extract(config, api_key, text, images).await?
    } else {
        openai_extract(config, api_key, text, images).await?
    };
    normalize(&parse_json_answer(&answer)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls() {
        assert_eq!(validate_base_url("http://localhost:11434/v1"), None);
        assert_eq!(validate_base_url("http://192.168.1.5:11434/v1"), None);
        assert_eq!(validate_base_url("https://api.anthropic.com"), None);
        assert!(validate_base_url("localhost:11434").is_some());
        assert!(validate_base_url("http://169.254.169.254/").is_some());
        assert!(validate_base_url("http://[::ffff:169.254.1.1]/").is_some());
        assert!(validate_base_url("http://METADATA.google.internal./").is_some());
    }

    #[test]
    fn page_images() {
        assert_eq!(image_error(&["/9j/4AAQSkZJRg==".into()]), None);
        assert!(image_error(&["iVBORw0KGgo=".into()]).is_some());
        assert!(image_error(&["/9j/4AA QSk".into()]).is_some());
        assert!(image_error(&["/9j/4A===".into()]).is_some());
        assert!(user_prompt_with_images("Rx").contains("handwritten"));
    }

    #[test]
    fn answers_and_normalising() {
        let v = parse_json_answer("Sure:\n```json\n{\"kind\": \"x\", \"labs\": [{\"test_name\": \"Hb\", \"result\": 11.2, \"flag\": \"low\"}]}\n```").ok().unwrap();
        let n = normalize(&v).ok().unwrap();
        assert_eq!(n["kind"], "visit_note");
        assert_eq!(n["labs"][0]["result"], "11.2");
        assert_eq!(n["labs"][0]["flag"], "L");
        assert_eq!(days_of(Some(&json!(5.0))), json!(5));
        assert_eq!(days_of(Some(&json!(true))), Value::Null);
        assert_eq!(date_of(Some(&json!("2026-02-30"))), None);
        assert_eq!(date_of(Some(&json!("2026-02-28"))), Some("2026-02-28".into()));
    }
}
