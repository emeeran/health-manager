//! Lab trends (port of `app/services/lab_trends.py`): group free-text lab
//! rows into per-test numeric series. Name aliases, count-unit conversion,
//! single-value parsing and dedup follow the Python module rule for rule;
//! the one lookahead regex is replaced by a hand-written scan.

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;

pub struct Analyte {
    pub key: &'static str,
    pub name: &'static str,
    pub unit: Option<&'static str>,
    pub aliases: &'static [&'static str],
    /// Unit spellings that mean the display unit (after `norm_unit`).
    pub same_units: &'static [&'static str],
}

const fn a(
    key: &'static str,
    name: &'static str,
    unit: Option<&'static str>,
    aliases: &'static [&'static str],
) -> Analyte {
    Analyte { key, name, unit, aliases, same_units: &[] }
}

const COUNT: &str = "x10^3/µL";

pub static ANALYTES: &[Analyte] = &[
    a("hba1c", "HbA1c", Some("%"), &["hba1c", "a1c", "glycated hemoglobin", "glycosylated hemoglobin", "glycated haemoglobin", "hemoglobin a1c"]),
    a("glucose_fasting", "Fasting glucose", Some("mg/dL"), &["fasting glucose", "glucose fasting", "fasting blood sugar", "fbs", "fasting plasma glucose", "fpg", "blood sugar fasting"]),
    a("glucose_pp", "Post-meal glucose", Some("mg/dL"), &["ppbs", "post prandial blood sugar", "postprandial glucose", "glucose pp", "post prandial glucose", "pp blood sugar", "blood sugar pp"]),
    a("glucose_random", "Random glucose", Some("mg/dL"), &["random blood sugar", "rbs", "random glucose", "glucose random"]),
    Analyte { key: "tsh", name: "TSH", unit: Some("µIU/mL"), aliases: &["tsh", "thyroid stimulating hormone", "ultrasensitive tsh", "tsh ultrasensitive"], same_units: &["miu/l", "uiu/ml"] },
    a("ft4", "Free T4", None, &["ft4", "free t4", "free thyroxine", "t4 free"]),
    a("ft3", "Free T3", None, &["ft3", "free t3", "free triiodothyronine", "t3 free"]),
    a("t4", "Total T4", None, &["t4", "total t4", "thyroxine", "t4 total"]),
    a("t3", "Total T3", None, &["t3", "total t3", "triiodothyronine", "t3 total"]),
    a("creatinine", "Creatinine", Some("mg/dL"), &["creatinine", "serum creatinine", "s creatinine", "creatinine serum", "cr"]),
    a("egfr", "eGFR", None, &["egfr", "estimated gfr", "gfr"]),
    a("urea", "Urea", Some("mg/dL"), &["urea", "blood urea", "serum urea"]),
    a("bun", "BUN", Some("mg/dL"), &["bun", "blood urea nitrogen"]),
    a("uric_acid", "Uric acid", Some("mg/dL"), &["uric acid", "serum uric acid"]),
    a("potassium", "Potassium", None, &["potassium", "k", "serum potassium"]),
    a("sodium", "Sodium", None, &["sodium", "na", "serum sodium"]),
    a("total_cholesterol", "Total cholesterol", Some("mg/dL"), &["total cholesterol", "cholesterol total", "cholesterol", "tc", "serum cholesterol"]),
    a("ldl", "LDL cholesterol", Some("mg/dL"), &["ldl", "ldl cholesterol", "ldl direct", "ldl c", "direct ldl", "cholesterol ldl"]),
    a("hdl", "HDL cholesterol", Some("mg/dL"), &["hdl", "hdl cholesterol", "hdl c", "cholesterol hdl"]),
    a("triglycerides", "Triglycerides", Some("mg/dL"), &["triglycerides", "triglyceride", "tg", "serum triglycerides"]),
    a("non_hdl", "Non-HDL cholesterol", Some("mg/dL"), &["non hdl", "non hdl cholesterol"]),
    a("alt", "ALT (SGPT)", Some("U/L"), &["alt", "sgpt", "alt sgpt", "sgpt alt", "alanine aminotransferase"]),
    a("ast", "AST (SGOT)", Some("U/L"), &["ast", "sgot", "ast sgot", "sgot ast", "aspartate aminotransferase"]),
    a("alp", "Alkaline phosphatase", Some("U/L"), &["alp", "alkaline phosphatase"]),
    a("bilirubin_total", "Total bilirubin", Some("mg/dL"), &["total bilirubin", "bilirubin total", "bilirubin"]),
    a("vitamin_d", "Vitamin D", Some("ng/mL"), &["vitamin d", "vit d", "25 hydroxy vitamin d", "25 hydroxy vitamin d3", "25 oh vitamin d", "vitamin d3", "vitamin d 25 hydroxy", "25 oh d"]),
    a("vitamin_b12", "Vitamin B12", Some("pg/mL"), &["vitamin b12", "b12", "vit b12", "cyanocobalamin"]),
    a("ferritin", "Ferritin", Some("ng/mL"), &["ferritin", "serum ferritin"]),
    Analyte { key: "iron", name: "Iron", unit: Some("µg/dL"), aliases: &["iron", "serum iron"], same_units: &["mcg/dl", "ug/dl"] },
    a("tibc", "TIBC", None, &["tibc", "total iron binding capacity"]),
    a("esr", "ESR", Some("mm/hr"), &["esr", "erythrocyte sedimentation rate"]),
    a("crp", "CRP", Some("mg/L"), &["crp", "c reactive protein", "hs crp", "hscrp"]),
    a("hemoglobin", "Haemoglobin", Some("g/dL"), &["hemoglobin", "haemoglobin", "hb", "hgb"]),
    a("wbc", "White cells (WBC)", Some(COUNT), &["wbc", "tlc", "wbc count", "total wbc count", "total leukocyte count", "total leucocyte count", "white blood cell count", "white blood cells", "leukocyte count", "total count"]),
    a("rbc", "Red cells (RBC)", Some("x10^6/µL"), &["rbc", "rbc count", "red blood cell count", "total rbc count", "erythrocyte count", "red blood cell rbc count"]),
    a("platelets", "Platelets", Some(COUNT), &["platelets", "platelet count", "plt", "platelet count mpv"]),
    a("pcv", "Haematocrit (PCV)", Some("%"), &["pcv", "packed cell volume", "hematocrit", "haematocrit", "hct"]),
    a("mcv", "MCV", Some("fL"), &["mcv", "mean corpuscular volume"]),
    a("mch", "MCH", Some("pg"), &["mch", "mean corpuscular hb", "mean corpuscular hemoglobin", "mean corpuscular haemoglobin"]),
    Analyte { key: "mchc", name: "MCHC", unit: Some("g/dL"), aliases: &["mchc", "mean corpuscular hb conc", "mean corpuscular hemoglobin concentration"], same_units: &["%"] },
    a("rdw", "RDW", Some("%"), &["rdw", "rdw cv", "red cell distribution width"]),
    a("mpv", "MPV", Some("fL"), &["mpv", "mean platelet volume"]),
    a("neutrophils_pct", "Neutrophils %", Some("%"), &["neutrophils", "neutrophil", "polymorphs"]),
    a("lymphocytes_pct", "Lymphocytes %", Some("%"), &["lymphocytes", "lymphocyte"]),
    a("monocytes_pct", "Monocytes %", Some("%"), &["monocytes", "monocyte"]),
    a("eosinophils_pct", "Eosinophils %", Some("%"), &["eosinophils", "eosinophil"]),
    a("basophils_pct", "Basophils %", Some("%"), &["basophils", "basophil"]),
    a("neutrophils_abs", "Neutrophils (absolute)", Some(COUNT), &["absolute neutrophil count", "neutrophils absolute", "anc"]),
    a("lymphocytes_abs", "Lymphocytes (absolute)", Some(COUNT), &["absolute lymphocyte count", "lymphocytes absolute", "alc"]),
    a("monocytes_abs", "Monocytes (absolute)", Some(COUNT), &["absolute monocyte count", "monocytes absolute"]),
    a("eosinophils_abs", "Eosinophils (absolute)", Some(COUNT), &["absolute eosinophil count", "eosinophils absolute", "aec"]),
    a("basophils_abs", "Basophils (absolute)", Some(COUNT), &["absolute basophil count", "basophils absolute"]),
    a("nlr", "Neutrophil/lymphocyte ratio", None, &["nlr", "neutrophil lymphocyte ratio"]),
];

fn count_unit_factor(unit: &str) -> Option<f64> {
    match unit {
        "x10^3/µL" => Some(1e3),
        "x10^6/µL" => Some(1e6),
        _ => None,
    }
}

pub fn analyte(key: &str) -> Option<&'static Analyte> {
    ANALYTES.iter().find(|a| a.key == key)
}

/// alias → key, first registration wins (Python's setdefault).
static ALIAS: LazyLock<HashMap<String, &'static str>> = LazyLock::new(|| {
    let mut m = HashMap::new();
    for an in ANALYTES {
        m.entry(an.key.replace('_', " ")).or_insert(an.key);
        for alias in an.aliases {
            m.entry(alias.to_string()).or_insert(an.key);
        }
    }
    m
});

macro_rules! re {
    ($name:ident, $pat:expr) => {
        static $name: LazyLock<Regex> = LazyLock::new(|| Regex::new($pat).expect("valid regex"));
    };
}

const NUM: &str = r"[<>≤≥]?\s*\d[\d,]*(?:\.\d+)?";
re!(NON_ALNUM, r"[^a-z0-9]+");
re!(SPACES, r"\s+");
re!(PAREN_INNER, r"\(([^)]*)\)");
re!(PAREN, r"\([^)]*\)");
re!(EXP_UNIT, r"^[x×]\s*10\s*\^?\s*([36])\b");
re!(DIGIT, r"\d");
re!(BULLET, r"[•;]");
re!(STRIP_NUM, r"[<>≤≥\s]");
re!(VALUE, &format!(r"^\s*({NUM})\s*(.*?)\s*$"));
re!(RANGE, &format!(r"^\s*({NUM})\s*(?:-|–|—|to)\s*({NUM})\s*(.*?)\s*$"));
re!(BOUND, &format!(r"^\s*(<|≤|>|≥)\s*({NUM})\s*(.*?)\s*$"));
re!(LETTER, r"[A-Za-z]");
re!(X103, r"x10\^?3");
re!(X106, r"x10\^?6");
re!(COUNT_UNIT, r"^(?:x10\^(\d))?/ul$");

fn norm(text: &str) -> String {
    let t = text.to_lowercase().replace(['µ', 'μ'], "u").replace('.', "");
    let t = NON_ALNUM.replace_all(&t, " ");
    SPACES.replace_all(&t, " ").trim().to_string()
}

/// (key, display name); unknown names key as `other:<normalized>`.
pub fn canonical_test(name: &str) -> (String, String) {
    let full = norm(name);
    let mut candidates = vec![full.clone()];
    candidates.extend(PAREN_INNER.captures_iter(name).map(|c| norm(&c[1])));
    candidates.push(norm(&PAREN.replace_all(name, " ")));
    for c in candidates {
        if let Some(key) = ALIAS.get(&c) {
            return (key.to_string(), analyte(key).expect("alias targets exist").name.to_string());
        }
    }
    (format!("other:{full}"), name.trim().to_string())
}

fn to_float(text: &str) -> Option<f64> {
    STRIP_NUM.replace_all(text, "").replace(',', "").parse().ok()
}

fn unit_ok(rest: &str) -> bool {
    let rest = rest.trim();
    let rest = EXP_UNIT.replace(rest, "");
    !DIGIT.is_match(&rest) && !BULLET.is_match(&rest)
}

fn nonempty(s: &str) -> Option<String> {
    (!s.is_empty()).then(|| s.to_string())
}

/// "7,050" → (7050, None); more than one number → None.
pub fn parse_value(text: Option<&str>) -> Option<(f64, Option<String>)> {
    let text = text.filter(|t| !t.is_empty())?;
    let m = VALUE.captures(text)?;
    if !unit_ok(&m[2]) {
        return None;
    }
    Some((to_float(&m[1])?, nonempty(&m[2])))
}

/// "40.0 – 50.0%" → (40, 50, "%"); "<200" → (None, 200, None).
pub fn parse_range(text: Option<&str>) -> (Option<f64>, Option<f64>, Option<String>) {
    let Some(text) = text.filter(|t| !t.is_empty()) else { return (None, None, None) };
    if let Some(m) = RANGE.captures(text)
        && unit_ok(&m[3])
    {
        return (to_float(&m[1]), to_float(&m[2]), nonempty(&m[3]));
    }
    if let Some(m) = BOUND.captures(text)
        && unit_ok(&m[3])
    {
        let bound = to_float(&m[2]);
        return if matches!(&m[1], "<" | "≤") { (None, bound, nonempty(&m[3])) } else { (bound, None, nonempty(&m[3])) };
    }
    (None, None, None)
}

/// First whitespace followed by an optional comparator and a digit
/// (`re.search(r"\s(?=[<>≤≥]?\d)", name)`): (start, end) of that space.
fn value_split_point(name: &str) -> Option<(usize, usize)> {
    let chars: Vec<(usize, char)> = name.char_indices().collect();
    for (i, &(pos, c)) in chars.iter().enumerate() {
        if !c.is_whitespace() {
            continue;
        }
        let mut j = i + 1;
        if chars.get(j).is_some_and(|(_, n)| matches!(n, '<' | '>' | '≤' | '≥')) {
            j += 1;
        }
        if chars.get(j).is_some_and(|(_, n)| DIGIT.is_match(n.encode_utf8(&mut [0; 4]))) {
            return Some((pos, pos + c.len_utf8()));
        }
    }
    None
}

/// "Packed Cell Volume (PCV) 30.0%" → ("Packed Cell Volume (PCV)", 30.0, "%").
pub fn split_embedded_value(name: &str) -> Option<(String, f64, Option<String>)> {
    let (start, end) = value_split_point(name)?;
    let head = name[..start].trim();
    let (value, unit) = parse_value(Some(&name[end..]))?;
    (!head.is_empty() && LETTER.is_match(head)).then(|| (head.to_string(), value, unit))
}

fn norm_unit(unit: Option<&str>) -> String {
    let Some(unit) = unit.filter(|u| !u.is_empty()) else { return String::new() };
    let u = unit.to_lowercase().replace(['µ', 'μ'], "u").replace('×', "x").replace(' ', "");
    let u = u.replace("cu.mm", "ul").replace("cumm", "ul").replace("mm3", "ul").replace("cells/", "/");
    let u = X103.replace_all(&u, "x10^3").into_owned();
    let u = X106.replace_all(&u, "x10^6").into_owned();
    u.replace("million/", "x10^6/").replace("lakhs/", "x10^5/").replace("lakh/", "x10^5/").replace("thousand/", "x10^3/")
}

fn count_multiplier(unit: Option<&str>) -> Option<f64> {
    let u = norm_unit(unit);
    let m = COUNT_UNIT.captures(&u)?;
    Some(m.get(1).map(|d| 10f64.powi(d.as_str().parse().unwrap_or(0))).unwrap_or(1.0))
}

/// Convert into the analyte's display unit where that is safe.
pub fn convert(key: &str, value: f64, unit: Option<&str>) -> (f64, Option<String>) {
    let Some(an) = analyte(key) else { return (value, unit.map(String::from)) };
    let Some(target) = an.unit else { return (value, unit.map(String::from)) };
    if let Some(factor) = count_unit_factor(target) {
        if let Some(mult) = count_multiplier(unit) {
            return (value * mult / factor, Some(target.into()));
        }
        if unit.is_none_or(str::is_empty) {
            return (value, Some(target.into()));
        }
        return (value, unit.map(String::from));
    }
    let n = norm_unit(unit);
    if n.is_empty() || n == norm_unit(Some(target)) || an.same_units.contains(&n.as_str()) {
        return (value, Some(target.into()));
    }
    (value, unit.map(String::from))
}

/// Python `round(x, 4)` (correctly rounded, like formatting).
pub fn round4(x: f64) -> f64 {
    format!("{x:.4}").parse().unwrap_or(x)
}

/// One lab row as the trend code sees it.
#[derive(Clone, Debug, Default)]
pub struct LabRow {
    pub id: String,
    pub record_id: Option<String>,
    pub test_name: String,
    pub result: Option<String>,
    pub units: Option<String>,
    pub ref_value: Option<String>,
    pub value_num: Option<f64>,
    pub ref_low_num: Option<f64>,
    pub ref_high_num: Option<f64>,
    pub flag: Option<String>,
    pub record_date: Option<String>,
}

#[derive(Clone, Debug)]
pub struct TrendPoint {
    pub date: String,
    pub value: f64,
    pub flag: Option<String>,
    pub ref_low: Option<f64>,
    pub ref_high: Option<f64>,
    pub lab_id: String,
    pub record_id: Option<String>,
}

#[derive(Clone, Debug)]
pub struct TrendSeries {
    pub key: String,
    pub name: String,
    pub unit: Option<String>,
    pub points: Vec<TrendPoint>,
}

fn flag(value: f64, low: Option<f64>, high: Option<f64>, stored: Option<&str>) -> Option<String> {
    if let Some(s) = stored.filter(|s| matches!(*s, "low" | "normal" | "high")) {
        return Some(s.into());
    }
    if low.is_some_and(|l| value < l) {
        return Some("low".into());
    }
    if high.is_some_and(|h| value > h) {
        return Some("high".into());
    }
    (low.is_some() || high.is_some()).then(|| "normal".into())
}

fn extract(lab: &LabRow) -> Option<(String, String, f64, Option<String>)> {
    let mut name = lab.test_name.clone();
    let mut value = lab.value_num;
    let mut unit = lab.units.clone();
    if value.is_none()
        && let Some((v, u)) = parse_value(lab.result.as_deref())
    {
        value = Some(v);
        unit = u.or(unit);
    }
    if let Some((head, v, u)) = split_embedded_value(&name) {
        name = head;
        if value.is_none() {
            value = Some(v);
            unit = u.or(unit);
        }
    }
    let (mut key, mut display) = canonical_test(&name);
    if key.starts_with("other:")
        && let Some(result) = lab.result.as_deref().filter(|r| !r.is_empty())
        && let Some((inner_name, v, u)) = split_embedded_value(result)
    {
        let (ik, id) = canonical_test(&inner_name);
        if !ik.starts_with("other:") {
            key = ik;
            display = id;
            if value.is_none() {
                value = Some(v);
                unit = u.or(unit);
            }
        }
    }
    lab.record_date.as_ref().filter(|d| !d.is_empty())?;
    Some((key, display, value?, unit))
}

fn reference(lab: &LabRow, key: &str, value: f64, value_unit: Option<&str>) -> (Option<f64>, Option<f64>) {
    let (text_low, text_high, text_unit) = parse_range(lab.ref_value.as_deref());
    let low = lab.ref_low_num.or(text_low);
    let high = lab.ref_high_num.or(text_high);
    if low.is_none() && high.is_none() {
        return (None, None);
    }
    let unit = text_unit.as_deref().or(value_unit);
    let converted = (low.map(|l| convert(key, l, unit).0), high.map(|h| convert(key, h, unit).0));
    let distance = |pair: (Option<f64>, Option<f64>)| {
        let bounds: Vec<f64> = [pair.0, pair.1].into_iter().flatten().filter(|b| *b > 0.0).collect();
        if bounds.is_empty() || value <= 0.0 {
            return 0.0;
        }
        let mid = bounds.iter().sum::<f64>() / bounds.len() as f64;
        (value / mid).log10().abs()
    };
    let raw = (low, high);
    if distance(converted) <= distance(raw) + 1.0 { converted } else { raw }
}

/// Group lab rows (in row order) into per-test series, newest first.
pub fn build_series(labs: &[LabRow]) -> Vec<TrendSeries> {
    let mut order: Vec<(String, Option<String>)> = Vec::new();
    let mut series: HashMap<(String, Option<String>), TrendSeries> = HashMap::new();
    for lab in labs {
        let Some((key, display, raw_value, raw_unit)) = extract(lab) else { continue };
        let (value, unit) = convert(&key, raw_value, raw_unit.as_deref());
        let (low, high) = reference(lab, &key, value, raw_unit.as_deref());
        let bucket_key = (key.clone(), unit.clone());
        let bucket = series.entry(bucket_key.clone()).or_insert_with(|| {
            order.push(bucket_key);
            TrendSeries { key: key.clone(), name: display.clone(), unit: unit.clone(), points: Vec::new() }
        });
        let stored_flag = if lab.value_num.is_some() { lab.flag.as_deref() } else { None };
        bucket.points.push(TrendPoint {
            date: lab.record_date.clone().unwrap_or_default(),
            value: round4(value),
            flag: flag(value, low, high, stored_flag),
            ref_low: low,
            ref_high: high,
            lab_id: lab.id.clone(),
            record_id: lab.record_id.clone(),
        });
    }
    let mut out: Vec<TrendSeries> = Vec::new();
    for key in order {
        let mut bucket = series.remove(&key).expect("ordered key present");
        bucket.points.sort_by(|a, b| a.date.cmp(&b.date).then(a.ref_low.is_none().cmp(&b.ref_low.is_none())));
        let mut seen: HashSet<(String, u64)> = HashSet::new();
        bucket.points.retain(|p| seen.insert((p.date.clone(), p.value.to_bits())));
        out.push(bucket);
    }
    out.sort_by(|a, b| {
        let ka = (&a.points.last().expect("non-empty").date, &a.name);
        let kb = (&b.points.last().expect("non-empty").date, &b.name);
        kb.cmp(&ka)
    });
    out
}

/// (name pattern, ICD-10 prefixes, analyte keys)
static SUGGESTIONS: &[(&str, &[&str], &[&str])] = &[
    (r"diabet|prediabet|hyperglyc|insulin resist", &["E10", "E11", "E13", "R73"], &["hba1c", "glucose_fasting", "glucose_pp", "creatinine", "ldl"]),
    (r"thyro|hashimoto|graves", &["E00", "E01", "E02", "E03", "E04", "E05", "E06"], &["tsh", "ft4", "t3"]),
    (r"hypertens|blood pressure", &["I10", "I11", "I12", "I13", "I15"], &["creatinine", "potassium", "sodium", "egfr"]),
    (r"cholesterol|lipid", &["E78"], &["ldl", "hdl", "total_cholesterol", "triglycerides", "non_hdl"]),
    (r"an(a)?emi|thalass", &["D50", "D51", "D52", "D53", "D55", "D56", "D57", "D58", "D59", "D61", "D62", "D63", "D64"], &["hemoglobin", "ferritin", "mcv", "rdw", "iron", "vitamin_b12"]),
    (r"kidney|renal|ckd|nephr", &["N03", "N04", "N05", "N18", "N19"], &["creatinine", "egfr", "urea", "potassium", "uric_acid"]),
    (r"vitamin d|vit d", &["E55"], &["vitamin_d"]),
    (r"b12", &["E53"], &["vitamin_b12", "hemoglobin", "mcv"]),
    (r"liver|hepat|fatty", &["K70", "K71", "K72", "K73", "K74", "K75", "K76", "K77", "B18"], &["alt", "ast", "alp", "bilirubin_total"]),
    (r"gout|uric", &["M10", "E79"], &["uric_acid", "creatinine"]),
    (r"arthrit|lupus|inflamm", &["M05", "M06", "M32"], &["esr", "crp", "hemoglobin"]),
];

/// Commonly monitored tests for a condition (ordered, de-duplicated).
pub fn suggest_tests(name: &str, icd10_code: Option<&str>) -> Vec<String> {
    let lowered = name.to_lowercase();
    let code = icd10_code.unwrap_or("").to_uppercase().replace('.', "");
    let mut keys: Vec<String> = Vec::new();
    for (pattern, prefixes, analytes) in SUGGESTIONS {
        let hit = Regex::new(pattern).expect("valid").is_match(&lowered)
            || (!code.is_empty() && prefixes.iter().any(|p| code.starts_with(p)));
        if hit {
            for k in *analytes {
                if !keys.iter().any(|x| x == k) {
                    keys.push(k.to_string());
                }
            }
        }
    }
    keys
}

/// Display name for a key (known analytes only; others keep their own).
pub fn analyte_name(key: &str) -> String {
    analyte(key).map(|a| a.name.to_string()).unwrap_or_else(|| key.strip_prefix("other:").unwrap_or(key).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parsing_matches_python_docstrings() {
        assert_eq!(parse_value(Some("7,050")), Some((7050.0, None)));
        assert_eq!(parse_value(Some("4.46 × 106/μL")).unwrap().0, 4.46);
        assert_eq!(parse_value(Some("94 mg/dL • 6.1%")), None);
        assert_eq!(parse_range(Some("40.0 – 50.0%")), (Some(40.0), Some(50.0), Some("%".into())));
        assert_eq!(parse_range(Some("<200")), (None, Some(200.0), None));
        assert_eq!(
            split_embedded_value("Packed Cell Volume (PCV) 30.0%"),
            Some(("Packed Cell Volume (PCV)".into(), 30.0, Some("%".into())))
        );
        assert_eq!(split_embedded_value("Total Cholesterol / Non-HDL 267.4 mg/dL • 220.4 mg/dL"), None);
        assert_eq!(canonical_test("TOTAL LEUCOCYTE COUNT (TLC)").0, "wbc");
        assert_eq!(canonical_test("Some New Test").0, "other:some new test");
        assert_eq!(convert("wbc", 7050.0, Some("cells/cu.mm")), (7.05, Some("x10^3/µL".into())));
        assert_eq!(suggest_tests("Type 2 Diabetes", None)[0], "hba1c");
        assert_eq!(suggest_tests("x", Some("e78.5")), ["ldl", "hdl", "total_cholesterol", "triglycerides", "non_hdl"]);
    }
}
