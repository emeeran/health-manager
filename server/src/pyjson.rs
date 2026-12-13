//! `json.dumps` byte-compatible output, needed where Python hashes or
//! stores JSON text: record `content_hash` (sort_keys, compact separators)
//! and the stored `clinical_data` (default separators). Python escapes all
//! non-ASCII (`ensure_ascii=True`) and formats floats with `repr`.

use serde_json::Value;

#[derive(Clone, Copy)]
pub struct Style {
    pub sort_keys: bool,
    /// (item separator, key separator): (", ", ": ") or (",", ":").
    pub compact: bool,
}

pub const DEFAULT: Style = Style { sort_keys: false, compact: false };
pub const CANONICAL: Style = Style { sort_keys: true, compact: true };

pub fn dumps(v: &Value, style: Style) -> String {
    let mut out = String::new();
    write(&mut out, v, style);
    out
}

fn write(out: &mut String, v: &Value, s: Style) {
    let (item_sep, key_sep) = if s.compact { (",", ":") } else { (", ", ": ") };
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                out.push_str(&i.to_string());
            } else if let Some(u) = n.as_u64() {
                out.push_str(&u.to_string());
            } else {
                out.push_str(&float_repr(n.as_f64().unwrap_or(f64::NAN)));
            }
        }
        Value::String(st) => write_str(out, st),
        Value::Array(a) => {
            out.push('[');
            for (i, item) in a.iter().enumerate() {
                if i > 0 {
                    out.push_str(item_sep);
                }
                write(out, item, s);
            }
            out.push(']');
        }
        Value::Object(m) => {
            out.push('{');
            let mut entries: Vec<(&String, &Value)> = m.iter().collect();
            if s.sort_keys {
                entries.sort_by(|a, b| a.0.cmp(b.0));
            }
            for (i, (k, val)) in entries.into_iter().enumerate() {
                if i > 0 {
                    out.push_str(item_sep);
                }
                write_str(out, k);
                out.push_str(key_sep);
                write(out, val, s);
            }
            out.push('}');
        }
    }
}

fn write_str(out: &mut String, s: &str) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0c}' => out.push_str("\\f"),
            c if (c as u32) < 0x20 || (c as u32) > 0x7e => {
                let mut buf = [0u16; 2];
                for unit in c.encode_utf16(&mut buf) {
                    out.push_str(&format!("\\u{unit:04x}"));
                }
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

/// Python `repr(float)`: shortest round-trip digits, `.0` on integral
/// values, scientific outside 1e-4 <= |x| < 1e16 (`1e+16`, `1e-05`).
pub fn float_repr(f: f64) -> String {
    if f.is_nan() {
        return "NaN".into();
    }
    if f.is_infinite() {
        return if f > 0.0 { "Infinity" } else { "-Infinity" }.into();
    }
    if f == 0.0 {
        return if f.is_sign_negative() { "-0.0" } else { "0.0" }.into();
    }
    // `{:e}` gives the shortest round-trip mantissa, e.g. "1.2345e3".
    let sci = format!("{f:e}");
    let (mantissa, exp) = sci.split_once('e').expect("{:e} has an exponent");
    let exp: i32 = exp.parse().expect("integer exponent");
    if (-4..16).contains(&exp) {
        let s = format!("{f}");
        if s.contains('.') { s } else { format!("{s}.0") }
    } else {
        let sign = if exp < 0 { '-' } else { '+' };
        format!("{mantissa}e{sign}{:02}", exp.abs())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn matches_python_dumps() {
        let v = json!({"b": [1, 2.5, "\u{e9}\u{1F600}"], "a": {"z": null, "y": true}, "f": 120.0});
        // json.dumps(v, sort_keys=True, separators=(",", ":"))
        assert_eq!(
            dumps(&v, CANONICAL),
            r#"{"a":{"y":true,"z":null},"b":[1,2.5,"\u00e9\ud83d\ude00"],"f":120.0}"#
        );
        // json.dumps(v)  (insertion order kept)
        assert_eq!(
            dumps(&v, DEFAULT),
            r#"{"b": [1, 2.5, "\u00e9\ud83d\ude00"], "a": {"z": null, "y": true}, "f": 120.0}"#
        );
    }

    #[test]
    fn float_repr_matches_python() {
        for (f, want) in [
            (120.0, "120.0"),
            (0.1, "0.1"),
            (1e16, "1e+16"),
            (1.5e-5, "1.5e-05"),
            (0.0001, "0.0001"),
            (123456789.125, "123456789.125"),
            (-2.0, "-2.0"),
        ] {
            assert_eq!(float_repr(f), want, "{f}");
        }
    }
}
