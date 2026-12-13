//! Request validation with pydantic-compatible 422 errors.
//!
//! Handlers take a [`JsonBody`] (raw JSON, 422 on malformed input) and read
//! fields through [`Fields`], which collects every error before failing,
//! like a pydantic model. Each field is read with a converter (`string`,
//! `date`, `uuid`, `int`, …) under one of three presence rules:
//!
//! - [`Fields::req`]  — required (`x: T`): absent → `missing`;
//! - [`Fields::opt`]  — `x: T | None = None`: absent or null → None;
//! - [`Fields::dflt`] — `x: T = default`: absent → None (caller defaults),
//!   null → the converter's type error.
//!
//! Query parameters go through [`Query`] with the same converters.

use axum::body::Bytes;
use axum::extract::{FromRequest, Request};
use serde_json::{Map, Value, json};

use crate::error::{ApiError, err_entry};

pub struct JsonBody(pub Value);

impl<S: Send + Sync> FromRequest<S> for JsonBody {
    type Rejection = ApiError;

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        let bytes = Bytes::from_request(req, state)
            .await
            .map_err(|e| ApiError::new(e.status(), e.body_text()))?;
        if bytes.is_empty() {
            return Err(ApiError::Validation(vec![err_entry(
                "missing",
                &[json!("body")],
                "Field required",
                &Value::Null,
            )]));
        }
        serde_json::from_slice(&bytes).map(JsonBody).map_err(|e| {
            ApiError::Validation(vec![json!({
                "type": "json_invalid",
                "loc": ["body", e.column()],
                "msg": "JSON decode error",
                "input": {},
                "ctx": { "error": e.to_string() },
            })])
        })
    }
}

/// One conversion failure: (pydantic type, message, ctx).
pub struct Bad(pub &'static str, pub String, pub Option<Value>);

fn bad(kind: &'static str, msg: impl Into<String>) -> Bad {
    Bad(kind, msg.into(), None)
}

pub type Conv<T> = Result<T, Bad>;

/// A string constraint set (pydantic `Field(min_length, max_length, pattern)`).
#[derive(Clone, Copy, Default)]
pub struct Str {
    pub min: Option<usize>,
    pub max: Option<usize>,
    /// (pattern shown in the message, predicate)
    pub pattern: Option<Pattern>,
}

pub type Pattern = (&'static str, fn(&str) -> bool);

impl Str {
    pub const ANY: Str = Str { min: None, max: None, pattern: None };
    pub const fn max(n: usize) -> Self {
        Str { min: None, max: Some(n), pattern: None }
    }
    pub const fn range(min: usize, max: usize) -> Self {
        Str { min: Some(min), max: Some(max), pattern: None }
    }
}

fn plural(n: usize, word: &str) -> String {
    if n == 1 { format!("{n} {word}") } else { format!("{n} {word}s") }
}

// ── converters ────────────────────────────────────────────────────────

pub fn string(rule: Str) -> impl Fn(&Value) -> Conv<String> {
    move |v| {
        let s = v.as_str().ok_or_else(|| bad("string_type", "Input should be a valid string"))?;
        let len = s.chars().count();
        if let Some(min) = rule.min
            && len < min
        {
            return Err(Bad(
                "string_too_short",
                format!("String should have at least {}", plural(min, "character")),
                Some(json!({ "min_length": min })),
            ));
        }
        if let Some(max) = rule.max
            && len > max
        {
            return Err(Bad(
                "string_too_long",
                format!("String should have at most {}", plural(max, "character")),
                Some(json!({ "max_length": max })),
            ));
        }
        if let Some((pattern, ok)) = rule.pattern
            && !ok(s)
        {
            return Err(Bad(
                "string_pattern_mismatch",
                format!("String should match pattern '{pattern}'"),
                Some(json!({ "pattern": pattern })),
            ));
        }
        Ok(s.to_string())
    }
}

pub fn enumv(allowed: &'static [&'static str]) -> impl Fn(&Value) -> Conv<String> {
    move |v| match v.as_str() {
        Some(s) if allowed.contains(&s) => Ok(s.to_string()),
        _ => {
            let quoted: Vec<String> = allowed.iter().map(|a| format!("'{a}'")).collect();
            let (head, last) = quoted.split_at(quoted.len() - 1);
            let expected =
                if head.is_empty() { last[0].clone() } else { format!("{} or {}", head.join(", "), last[0]) };
            Err(Bad("enum", format!("Input should be {expected}"), Some(json!({ "expected": expected }))))
        }
    }
}

/// `date` → "YYYY-MM-DD".
pub fn date(v: &Value) -> Conv<String> {
    let s = v.as_str().ok_or_else(|| bad("date_type", "Input should be a valid date"))?;
    // Strictly YYYY-MM-DD; a datetime string with a zero time is accepted too.
    let head = s.get(..10).filter(|h| h.as_bytes().get(4) == Some(&b'-') && h.as_bytes().get(7) == Some(&b'-'));
    let tail_ok = |t: &str| t.trim_start_matches(['T', ' ']).trim_start_matches("00:00:00").is_empty();
    match head.map(|h| (h, chrono::NaiveDate::parse_from_str(h, "%Y-%m-%d"))) {
        Some((_, Ok(d))) if tail_ok(&s[10..]) => Ok(d.format("%Y-%m-%d").to_string()),
        _ => Err(bad(
            "date_from_datetime_parsing",
            "Input should be a valid date or datetime, invalid character in year",
        )),
    }
}

/// `time` → chrono time (store with [`time_db`]).
pub fn time(v: &Value) -> Conv<chrono::NaiveTime> {
    let s = v.as_str().ok_or_else(|| bad("time_type", "Input should be a valid time"))?;
    let core = s.trim_end_matches('Z');
    for fmt in ["%H:%M:%S%.f", "%H:%M"] {
        if let Ok(t) = chrono::NaiveTime::parse_from_str(core, fmt) {
            return Ok(t);
        }
    }
    Err(bad("time_parsing", "Input should be in a valid time format, invalid time separator"))
}

/// SQLAlchemy's SQLite TIME storage format.
pub fn time_db(t: chrono::NaiveTime) -> String {
    t.format("%H:%M:%S%.6f").to_string()
}

/// Parsed `datetime`: naive wall time plus the UTC offset when one was given.
pub struct DateTimeIn {
    pub naive: chrono::NaiveDateTime,
    pub offset: Option<chrono::FixedOffset>,
}

impl DateTimeIn {
    /// What SQLAlchemy stores for an aware value: tzinfo dropped, NOT converted.
    pub fn dropped_tz(&self) -> chrono::NaiveDateTime {
        self.naive
    }
    /// Aware → UTC wall time; naive is taken as UTC already.
    pub fn as_utc(&self) -> chrono::NaiveDateTime {
        match self.offset {
            Some(off) => self.naive - chrono::Duration::seconds(off.local_minus_utc() as i64),
            None => self.naive,
        }
    }
}

pub fn datetime(v: &Value) -> Conv<DateTimeIn> {
    let s = v.as_str().ok_or_else(|| bad("datetime_type", "Input should be a valid datetime"))?;
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(&s.replacen(' ', "T", 1)) {
        return Ok(DateTimeIn { naive: dt.naive_local(), offset: Some(*dt.offset()) });
    }
    for fmt in ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%d %H:%M:%S%.f", "%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M"] {
        if let Ok(naive) = chrono::NaiveDateTime::parse_from_str(s, fmt) {
            return Ok(DateTimeIn { naive, offset: None });
        }
    }
    if let Ok(d) = chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        return Ok(DateTimeIn { naive: d.and_hms_opt(0, 0, 0).expect("midnight"), offset: None });
    }
    Err(bad("datetime_from_date_parsing", "Input should be a valid datetime or date, invalid character in year"))
}

/// UUID → 32-hex storage form.
pub fn uuid(v: &Value) -> Conv<String> {
    let s = v.as_str().ok_or_else(|| bad("uuid_type", "UUID input should be a string, bytes or UUID object"))?;
    uuid::Uuid::parse_str(s)
        .map(|u| u.simple().to_string())
        .map_err(|e| bad("uuid_parsing", format!("Input should be a valid UUID, {e}")))
}

pub fn boolean(v: &Value) -> Conv<bool> {
    match v {
        Value::Bool(b) => Ok(*b),
        Value::Number(n) if n.as_i64() == Some(0) => Ok(false),
        Value::Number(n) if n.as_i64() == Some(1) => Ok(true),
        Value::String(s) => crate::config::parse_bool(s)
            .map_err(|_| bad("bool_parsing", "Input should be a valid boolean, unable to interpret input")),
        _ => Err(bad("bool_type", "Input should be a valid boolean")),
    }
}

fn bounds<T: PartialOrd + std::fmt::Display + Copy + Into<f64>>(x: T, ge: Option<T>, le: Option<T>) -> Conv<T> {
    if let Some(ge) = ge
        && x < ge
    {
        return Err(Bad(
            "greater_than_equal",
            format!("Input should be greater than or equal to {ge}"),
            Some(json!({ "ge": ge.into() })),
        ));
    }
    if let Some(le) = le
        && x > le
    {
        return Err(Bad(
            "less_than_equal",
            format!("Input should be less than or equal to {le}"),
            Some(json!({ "le": le.into() })),
        ));
    }
    Ok(x)
}

pub fn int(ge: Option<i32>, le: Option<i32>) -> impl Fn(&Value) -> Conv<i64> {
    move |v| {
        let n = match v {
            Value::Number(n) => match (n.as_i64(), n.as_f64()) {
                (Some(i), _) => i,
                (None, Some(f)) if f.fract() == 0.0 => f as i64,
                _ => {
                    return Err(bad(
                        "int_from_float",
                        "Input should be a valid integer, got a number with a fractional part",
                    ));
                }
            },
            Value::String(s) => s.trim().parse::<i64>().map_err(|_| {
                bad("int_parsing", "Input should be a valid integer, unable to parse string as an integer")
            })?,
            _ => return Err(bad("int_type", "Input should be a valid integer")),
        };
        let clamp = |x: i64| x.clamp(i32::MIN as i64, i32::MAX as i64) as i32;
        bounds(clamp(n), ge, le)?;
        Ok(n)
    }
}

pub fn float(ge: Option<f64>, le: Option<f64>) -> impl Fn(&Value) -> Conv<f64> {
    move |v| {
        let f = match v {
            Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
            Value::String(s) => s.trim().parse::<f64>().map_err(|_| {
                bad("float_parsing", "Input should be a valid number, unable to parse string as a number")
            })?,
            _ => return Err(bad("float_type", "Input should be a valid number")),
        };
        if !f.is_finite() {
            return Err(bad("finite_number", "Input should be a finite number"));
        }
        bounds(f, ge, le)
    }
}

pub fn dict(v: &Value) -> Conv<Map<String, Value>> {
    v.as_object().cloned().ok_or_else(|| bad("dict_type", "Input should be a valid dictionary"))
}

/// `list[T]` with optional min/max item counts; item errors are reported
/// at the first failing index.
pub fn list<T>(
    min: Option<usize>,
    max: Option<usize>,
    item: impl Fn(&Value) -> Conv<T>,
) -> impl Fn(&Value) -> Conv<Vec<T>> {
    move |v| {
        let a = v.as_array().ok_or_else(|| bad("list_type", "Input should be a valid list"))?;
        if let Some(min) = min
            && a.len() < min
        {
            return Err(Bad(
                "too_short",
                format!("List should have at least {} after validation, not {}", plural(min, "item"), a.len()),
                Some(json!({ "field_type": "List", "min_length": min, "actual_length": a.len() })),
            ));
        }
        if let Some(max) = max
            && a.len() > max
        {
            return Err(Bad(
                "too_long",
                format!("List should have at most {} after validation, not {}", plural(max, "item"), a.len()),
                Some(json!({ "field_type": "List", "max_length": max, "actual_length": a.len() })),
            ));
        }
        a.iter().map(&item).collect()
    }
}

// ── body reader ───────────────────────────────────────────────────────

/// Field-by-field reader over a JSON object body.
pub struct Fields<'a> {
    obj: Option<&'a Map<String, Value>>,
    root: &'a Value,
    errors: Vec<Value>,
    /// Location prefix: `["body"]`, or `["body", "taper"]` for a sub-model.
    prefix: Vec<Value>,
}

impl<'a> Fields<'a> {
    pub fn new(body: &'a Value) -> Self {
        let mut f = Fields { obj: body.as_object(), root: body, errors: Vec::new(), prefix: vec![json!("body")] };
        if f.obj.is_none() {
            f.errors.push(err_entry(
                "model_attributes_type",
                &[json!("body")],
                "Input should be a valid dictionary or object to extract fields from",
                body,
            ));
        }
        f
    }

    /// Reader for a nested model under `key` (call only when the key holds a
    /// non-null value); hand it back with `absorb`. A non-object reports
    /// pydantic's `model_type` error for `class_name`.
    pub fn nested(&mut self, key: &str, class_name: &str) -> Option<Fields<'a>> {
        let v = self.raw(key)?;
        let mut prefix = self.prefix.clone();
        prefix.push(json!(key));
        if !v.is_object() {
            let mut e = err_entry(
                "model_type",
                &prefix,
                format!("Input should be a valid dictionary or instance of {class_name}"),
                v,
            );
            e["ctx"] = json!({ "class_name": class_name });
            self.errors.push(e);
            return None;
        }
        Some(Fields { obj: v.as_object(), root: v, errors: Vec::new(), prefix })
    }

    /// True once any error was recorded.
    pub fn has_errors(&self) -> bool {
        !self.errors.is_empty()
    }

    /// Take over a nested reader's errors.
    pub fn absorb(&mut self, sub: Fields<'_>) {
        self.errors.extend(sub.errors);
    }

    fn loc(&self, key: &str) -> Vec<Value> {
        let mut l = self.prefix.clone();
        l.push(json!(key));
        l
    }

    /// True when the key was sent at all (PATCH `exclude_unset` semantics).
    pub fn has(&self, key: &str) -> bool {
        self.obj.is_some_and(|o| o.contains_key(key))
    }

    /// The raw value for a key, if sent.
    pub fn raw(&self, key: &str) -> Option<&'a Value> {
        self.obj.and_then(|o| o.get(key))
    }

    /// Record a custom error (model validators).
    pub fn error(&mut self, kind: &str, loc: &[Value], msg: impl Into<String>, input: &Value) {
        self.errors.push(err_entry(kind, loc, msg, input));
    }

    fn apply<T>(&mut self, key: &str, v: &Value, conv: impl Fn(&Value) -> Conv<T>) -> Option<T> {
        match conv(v) {
            Ok(t) => Some(t),
            Err(Bad(kind, msg, ctx)) => {
                let mut e = err_entry(kind, &self.loc(key), msg, v);
                if let Some(ctx) = ctx {
                    e["ctx"] = ctx;
                }
                self.errors.push(e);
                None
            }
        }
    }

    /// Required field.
    pub fn req<T>(&mut self, key: &str, conv: impl Fn(&Value) -> Conv<T>) -> Option<T> {
        match self.raw(key) {
            None => {
                if self.obj.is_some() {
                    let (root, loc) = (self.root.clone(), self.loc(key));
                    self.error("missing", &loc, "Field required", &root);
                }
                None
            }
            Some(v) => self.apply(key, v, conv),
        }
    }

    /// `T | None` — absent and null both give None.
    pub fn opt<T>(&mut self, key: &str, conv: impl Fn(&Value) -> Conv<T>) -> Option<T> {
        match self.raw(key) {
            None | Some(Value::Null) => None,
            Some(v) => self.apply(key, v, conv),
        }
    }

    /// `T = default` — absent gives None (caller applies the default),
    /// null is a type error.
    pub fn dflt<T>(&mut self, key: &str, conv: impl Fn(&Value) -> Conv<T>) -> Option<T> {
        match self.raw(key) {
            None => None,
            Some(v) => self.apply(key, v, conv),
        }
    }

    // Shorthands kept from the first port.
    pub fn req_str(&mut self, key: &str, rule: Str) -> String {
        self.req(key, string(rule)).unwrap_or_default()
    }
    pub fn str_or(&mut self, key: &str, rule: Str, default: &str) -> String {
        self.dflt(key, string(rule)).unwrap_or_else(|| default.to_string())
    }
    pub fn opt_str(&mut self, key: &str, rule: Str) -> Option<String> {
        self.opt(key, string(rule))
    }
    pub fn opt_enum(&mut self, key: &str, allowed: &'static [&'static str]) -> Option<String> {
        self.opt(key, enumv(allowed))
    }
    pub fn opt_date(&mut self, key: &str) -> Option<String> {
        self.opt(key, date)
    }

    /// Fail with every collected error, or succeed.
    pub fn finish(self) -> Result<(), ApiError> {
        if self.errors.is_empty() { Ok(()) } else { Err(ApiError::Validation(self.errors)) }
    }
}

// ── query / path ──────────────────────────────────────────────────────

/// Query-string reader (`axum::extract::RawQuery`), same converters.
pub struct Query {
    pairs: Vec<(String, String)>,
    errors: Vec<Value>,
}

impl Query {
    pub fn new(raw: Option<String>) -> Self {
        let pairs = raw
            .unwrap_or_default()
            .split('&')
            .filter(|p| !p.is_empty())
            .map(|p| {
                let (k, v) = p.split_once('=').unwrap_or((p, ""));
                (decode(k), decode(v))
            })
            .collect();
        Query { pairs, errors: Vec::new() }
    }

    pub fn get_raw(&self, key: &str) -> Option<&str> {
        self.pairs.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
    }

    /// Every value of a repeated parameter (`list[str]` query params).
    pub fn all(&self, key: &str) -> Vec<String> {
        self.pairs.iter().filter(|(k, _)| k == key).map(|(_, v)| v.clone()).collect()
    }

    pub fn opt<T>(&mut self, key: &str, conv: impl Fn(&Value) -> Conv<T>) -> Option<T> {
        let raw = self.get_raw(key)?.to_string();
        let v = Value::String(raw);
        match conv(&v) {
            Ok(t) => Some(t),
            Err(Bad(kind, msg, ctx)) => {
                let mut e = err_entry(kind, &[json!("query"), json!(key)], msg, &v);
                if let Some(ctx) = ctx {
                    e["ctx"] = ctx;
                }
                self.errors.push(e);
                None
            }
        }
    }

    pub fn req<T>(&mut self, key: &str, conv: impl Fn(&Value) -> Conv<T>) -> Option<T> {
        if self.get_raw(key).is_none() {
            self.errors.push(err_entry("missing", &[json!("query"), json!(key)], "Field required", &Value::Null));
            return None;
        }
        self.opt(key, conv)
    }

    pub fn finish(self) -> Result<(), ApiError> {
        if self.errors.is_empty() { Ok(()) } else { Err(ApiError::Validation(self.errors)) }
    }
}

fn decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < bytes.len() => {
                match u8::from_str_radix(&s[i + 1..i + 3], 16) {
                    Ok(b) => {
                        out.push(b);
                        i += 2;
                    }
                    Err(_) => out.push(b'%'),
                }
            }
            b => out.push(b),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Parse a UUID path parameter to its 32-hex storage form, or a
/// pydantic-style 422.
pub fn path_uuid(name: &str, raw: &str) -> Result<String, ApiError> {
    uuid::Uuid::parse_str(raw).map(|u| u.simple().to_string()).map_err(|e| {
        ApiError::Validation(vec![json!({
            "type": "uuid_parsing",
            "loc": ["path", name],
            "msg": format!("Input should be a valid UUID, {e}"),
            "input": raw,
        })])
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collects_all_errors() {
        let body = json!({"username": "x", "password": 5});
        let mut f = Fields::new(&body);
        f.req_str("username", Str::range(3, 64));
        f.req_str("password", Str::range(8, 128));
        f.req_str("other", Str::ANY);
        let Err(ApiError::Validation(errs)) = f.finish() else { panic!() };
        let kinds: Vec<_> = errs.iter().map(|e| e["type"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["string_too_short", "string_type", "missing"]);
        assert_eq!(errs[0]["msg"], "String should have at least 3 characters");
    }

    #[test]
    fn enum_message_matches_pydantic() {
        let body = json!({"r": "cat"});
        let mut f = Fields::new(&body);
        f.opt_enum("r", &["self", "spouse", "other"]);
        let Err(ApiError::Validation(errs)) = f.finish() else { panic!() };
        assert_eq!(errs[0]["msg"], "Input should be 'self', 'spouse' or 'other'");
    }

    #[test]
    fn dates_times_and_uuids() {
        let body = json!({"d": "2000-01-02", "bad": "2000-1-2", "t": "09:30", "dt": "2026-01-02T03:04:05+05:30"});
        let mut f = Fields::new(&body);
        assert_eq!(f.opt_date("d").as_deref(), Some("2000-01-02"));
        assert_eq!(f.opt_date("bad"), None);
        assert_eq!(time_db(f.req("t", time).unwrap()), "09:30:00.000000");
        let dt = f.req("dt", datetime).unwrap();
        assert_eq!(crate::db::to_db(dt.dropped_tz()), "2026-01-02 03:04:05.000000");
        assert_eq!(crate::db::to_db(dt.as_utc()), "2026-01-01 21:34:05.000000");
        assert!(f.finish().is_err());
        assert_eq!(
            path_uuid("id", "ee087b42-23a4-4c7b-a2de-49da74ec463c").unwrap(),
            "ee087b4223a44c7ba2de49da74ec463c"
        );
        assert!(path_uuid("id", "zz").is_err());
    }

    #[test]
    fn numbers_lists_and_query() {
        assert_eq!(int(Some(0), Some(200))(&json!("50")).ok(), Some(50));
        assert_eq!(int(None, Some(200))(&json!(201)).err().unwrap().0, "less_than_equal");
        assert_eq!(float(Some(0.0), None)(&json!(-1)).err().unwrap().0, "greater_than_equal");
        let l = list(Some(1), Some(2), string(Str::ANY));
        assert_eq!(l(&json!([])).err().unwrap().1, "List should have at least 1 item after validation, not 0");
        assert_eq!(l(&json!(["a", "b", "c"])).err().unwrap().0, "too_long");
        let mut q = Query::new(Some("limit=300&tag=a%20b&tag=c+d".into()));
        assert_eq!(q.all("tag"), ["a b", "c d"]);
        assert_eq!(q.opt("limit", int(None, Some(200))), None);
        assert!(q.finish().is_err());
    }
}
