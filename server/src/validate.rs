//! Request-body validation with pydantic-compatible 422 errors.
//!
//! Handlers take a [`JsonBody`] (raw JSON, 422 on malformed input), then
//! read fields through a [`Fields`] validator that collects every error
//! before failing, like a pydantic model would.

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

/// Field-by-field reader over a JSON object body.
pub struct Fields<'a> {
    obj: Option<&'a Map<String, Value>>,
    root: &'a Value,
    errors: Vec<Value>,
}

/// A string constraint set (pydantic `Field(min_length, max_length, pattern)`).
#[derive(Clone, Copy, Default)]
pub struct Str {
    pub min: Option<usize>,
    pub max: Option<usize>,
    /// (description used in the message, predicate)
    pub pattern: Option<(&'static str, fn(&str) -> bool)>,
}

impl Str {
    pub const fn max(n: usize) -> Self {
        Str {
            min: None,
            max: Some(n),
            pattern: None,
        }
    }
    pub const fn range(min: usize, max: usize) -> Self {
        Str {
            min: Some(min),
            max: Some(max),
            pattern: None,
        }
    }
}

impl<'a> Fields<'a> {
    pub fn new(body: &'a Value) -> Self {
        let mut f = Fields {
            obj: body.as_object(),
            root: body,
            errors: Vec::new(),
        };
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

    /// True when the key was sent at all (PATCH `exclude_unset` semantics).
    pub fn has(&self, key: &str) -> bool {
        self.obj.is_some_and(|o| o.contains_key(key))
    }

    fn loc(key: &str) -> [Value; 2] {
        [json!("body"), json!(key)]
    }

    fn push(
        &mut self,
        kind: &str,
        key: &str,
        msg: impl Into<String>,
        input: &Value,
        ctx: Option<Value>,
    ) {
        let mut e = err_entry(kind, &Self::loc(key), msg, input);
        if let Some(ctx) = ctx {
            e["ctx"] = ctx;
        }
        self.errors.push(e);
    }

    fn check_str(&mut self, key: &str, v: &Value, rule: Str) -> Option<String> {
        let Some(s) = v.as_str() else {
            self.push(
                "string_type",
                key,
                "Input should be a valid string",
                v,
                None,
            );
            return None;
        };
        let len = s.chars().count();
        if let Some(min) = rule.min
            && len < min
        {
            let unit = if min == 1 { "character" } else { "characters" };
            self.push(
                "string_too_short",
                key,
                format!("String should have at least {min} {unit}"),
                v,
                Some(json!({ "min_length": min })),
            );
            return None;
        }
        if let Some(max) = rule.max
            && len > max
        {
            let unit = if max == 1 { "character" } else { "characters" };
            self.push(
                "string_too_long",
                key,
                format!("String should have at most {max} {unit}"),
                v,
                Some(json!({ "max_length": max })),
            );
            return None;
        }
        if let Some((pattern, ok)) = rule.pattern
            && !ok(s)
        {
            self.push(
                "string_pattern_mismatch",
                key,
                format!("String should match pattern '{pattern}'"),
                v,
                Some(json!({ "pattern": pattern })),
            );
            return None;
        }
        Some(s.to_string())
    }

    /// Required string.
    pub fn req_str(&mut self, key: &str, rule: Str) -> String {
        match self.obj.and_then(|o| o.get(key)) {
            None => {
                let root = self.root.clone();
                if self.obj.is_some() {
                    self.push("missing", key, "Field required", &root, None);
                }
                String::new()
            }
            Some(v) => self.check_str(key, &v.clone(), rule).unwrap_or_default(),
        }
    }

    /// Optional string with a default when absent (null is invalid).
    pub fn str_or(&mut self, key: &str, rule: Str, default: &str) -> String {
        match self.obj.and_then(|o| o.get(key)) {
            None => default.to_string(),
            Some(v) => self.check_str(key, &v.clone(), rule).unwrap_or_default(),
        }
    }

    /// `str | None` — absent and null both give None.
    pub fn opt_str(&mut self, key: &str, rule: Str) -> Option<String> {
        match self.obj.and_then(|o| o.get(key)) {
            None | Some(Value::Null) => None,
            Some(v) => self.check_str(key, &v.clone(), rule),
        }
    }

    /// `Enum | None`; absent/null → None.
    pub fn opt_enum(&mut self, key: &str, allowed: &[&str]) -> Option<String> {
        match self.obj.and_then(|o| o.get(key)).cloned() {
            None | Some(Value::Null) => None,
            Some(v) => match v.as_str() {
                Some(s) if allowed.contains(&s) => Some(s.to_string()),
                _ => {
                    let quoted: Vec<String> = allowed.iter().map(|a| format!("'{a}'")).collect();
                    let (head, last) = quoted.split_at(quoted.len() - 1);
                    let expected = if head.is_empty() {
                        last[0].clone()
                    } else {
                        format!("{} or {}", head.join(", "), last[0])
                    };
                    self.push(
                        "enum",
                        key,
                        format!("Input should be {expected}"),
                        &v,
                        Some(json!({ "expected": expected })),
                    );
                    None
                }
            },
        }
    }

    /// `date | None` in YYYY-MM-DD form.
    pub fn opt_date(&mut self, key: &str) -> Option<String> {
        match self.obj.and_then(|o| o.get(key)).cloned() {
            None | Some(Value::Null) => None,
            Some(v) => {
                let parsed = v.as_str().and_then(|s| {
                    chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d")
                        .ok()
                        .map(|d| (s, d))
                });
                match parsed {
                    Some((s, d)) if s.len() == 10 => Some(d.format("%Y-%m-%d").to_string()),
                    _ => {
                        self.push(
                            "date_from_datetime_parsing",
                            key,
                            "Input should be a valid date or datetime, invalid character in year",
                            &v,
                            None,
                        );
                        None
                    }
                }
            }
        }
    }

    /// Fail with every collected error, or succeed.
    pub fn finish(self) -> Result<(), ApiError> {
        if self.errors.is_empty() {
            Ok(())
        } else {
            Err(ApiError::Validation(self.errors))
        }
    }
}

/// Parse a UUID path parameter (accepts hyphenated or 32-hex), returning the
/// 32-hex storage form, or a pydantic-style 422.
pub fn path_uuid(name: &str, raw: &str) -> Result<String, ApiError> {
    uuid::Uuid::parse_str(raw)
        .map(|u| u.simple().to_string())
        .map_err(|e| {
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
        f.req_str("other", Str::default());
        let Err(ApiError::Validation(errs)) = f.finish() else {
            panic!()
        };
        let kinds: Vec<_> = errs.iter().map(|e| e["type"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["string_too_short", "string_type", "missing"]);
        assert_eq!(errs[0]["msg"], "String should have at least 3 characters");
    }

    #[test]
    fn enum_message_matches_pydantic() {
        let body = json!({"r": "cat"});
        let mut f = Fields::new(&body);
        f.opt_enum("r", &["self", "spouse", "other"]);
        let Err(ApiError::Validation(errs)) = f.finish() else {
            panic!()
        };
        assert_eq!(
            errs[0]["msg"],
            "Input should be 'self', 'spouse' or 'other'"
        );
    }

    #[test]
    fn dates_and_uuids() {
        let body = json!({"d": "2000-01-02", "bad": "2000-1-2"});
        let mut f = Fields::new(&body);
        assert_eq!(f.opt_date("d").as_deref(), Some("2000-01-02"));
        assert_eq!(f.opt_date("bad"), None);
        assert!(f.finish().is_err());
        assert_eq!(
            path_uuid("id", "ee087b42-23a4-4c7b-a2de-49da74ec463c").unwrap(),
            "ee087b4223a44c7ba2de49da74ec463c"
        );
        assert!(path_uuid("id", "zz").is_err());
    }
}
