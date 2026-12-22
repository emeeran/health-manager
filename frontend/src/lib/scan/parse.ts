/**
 * Rule-based reading of OCR'd / PDF text into a reviewable record draft.
 * Pure (no I/O) so it is unit-tested against realistic, noisy samples.
 *
 * It deliberately errs towards proposing too little: everything it returns
 * is shown in an editable review form and nothing is saved without approval.
 */

import { computeFlag, type LabFlag } from "../types/lab";
import type { MedicationSlot } from "../types/medication";
import type { RecordType } from "../types/record";
import type {
  DocumentKind,
  ExtractedLab,
  ExtractedMedicine,
  ExtractedRecord,
} from "./types";

// ---------------------------------------------------------------------------
// Text normalisation

/** Collapse OCR quirks: unicode dashes/spaces, stray table pipes. */
export function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u00a0\u2000-\u200b\u202f]/g, " ")
    .replace(/[|¦]/g, " ")
    .replace(/[ \t]+/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .join("\n");
}

function lines(text: string): string[] {
  return text.split("\n").filter((line) => line.length > 0);
}

let keySeq = 0;
export const nextKey = (prefix: string) => `${prefix}-${++keySeq}`;

// ---------------------------------------------------------------------------
// Dates

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function iso(year: number, month: number, day: number): string | null {
  if (year < 100) year += 2000;
  if (year < 1950 || year > 2100) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCMonth() !== month - 1) return null; // 31 Feb etc.
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

const MONTH_NAME =
  "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

const DATE_PATTERNS: {
  re: RegExp;
  read: (m: RegExpExecArray) => string | null;
}[] = [
  // 2026-03-14
  {
    re: /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g,
    read: (m) => iso(+m[1], +m[2], +m[3]),
  },
  // 14/03/2026, 14-03-26, 14.03.2026 — day first (Indian/UK convention);
  // falls back to month first when the day-first reading is impossible.
  {
    re: /\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})\b/g,
    read: (m) => iso(+m[3], +m[2], +m[1]) ?? iso(+m[3], +m[1], +m[2]),
  },
  // 14 Mar 2026, 14-Mar-2026, 14th March, 2026
  {
    re: new RegExp(
      `\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s-]*${MONTH_NAME}[a-z]*[\\s,.-]*(\\d{4}|\\d{2})\\b`,
      "gi",
    ),
    read: (m) =>
      iso(
        +m[3],
        MONTHS[m[2].toLowerCase().slice(0, 4)] ??
          MONTHS[m[2].toLowerCase().slice(0, 3)],
        +m[1],
      ),
  },
  // March 14, 2026
  {
    re: new RegExp(
      `\\b${MONTH_NAME}[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`,
      "gi",
    ),
    read: (m) =>
      iso(
        +m[3],
        MONTHS[m[1].toLowerCase().slice(0, 4)] ??
          MONTHS[m[1].toLowerCase().slice(0, 3)],
        +m[2],
      ),
  },
];

/** Every valid date in a string, in order of appearance. */
export function findDates(text: string): string[] {
  const found: { index: number; value: string }[] = [];
  for (const { re, read } of DATE_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const value = read(m);
      if (value) found.push({ index: m.index, value });
    }
  }
  return found.sort((a, b) => a.index - b.index).map((f) => f.value);
}

/** Labels in preference order: report/collection dates beat a bare "Date". */
const DATE_LABELS: RegExp[] = [
  /report(?:ed|ing)?(?:\s+(?:on|date))?/i,
  /(?:date\s+of\s+)?discharge(?:\s+date)?/i,
  /collect(?:ed|ion)(?:\s+(?:on|date))?|sample\s+date/i,
  /(?:visit|consultation|opd)(?:\s+date)?/i,
  /\bdate\b|\bdt\b/i,
];
const NOT_RECORD_DATE = /\b(dob|d\.o\.b|birth|born|age|expiry|exp\.?|valid)/i;

/** The document's own date: a labelled one when possible, never a DOB. */
export function pickRecordDate(
  text: string,
  today = new Date(),
): string | undefined {
  const limit = new Date(today.getTime() + 86_400_000)
    .toISOString()
    .slice(0, 10);
  const ok = (d: string) => d <= limit;
  const all = lines(text);
  for (const label of DATE_LABELS) {
    for (const line of all) {
      const at = line.search(label);
      if (at < 0 || NOT_RECORD_DATE.test(line.slice(0, at + 12))) continue;
      const date = findDates(line.slice(at)).find(ok);
      if (date) return date;
    }
  }
  for (const line of all) {
    if (NOT_RECORD_DATE.test(line)) continue;
    const date = findDates(line).find(ok);
    if (date) return date;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Doctor / facility

const DEGREES =
  /\b(m\.?b\.?b\.?s|m\.?d|m\.?s|d\.?n\.?b|d\.?m|m\.?ch|frcs|mrcp|dgo|dch|do|ms|md|bds|mds|ph\.?d|consultant|physician|surgeon|reg\.?\s*no)\b.*$/i;

function cleanName(raw: string): string | undefined {
  const name = raw
    .split("\n")[0]
    .replace(DEGREES, "")
    .replace(/[,;:(].*$/, "")
    .replace(/[^A-Za-z.' -]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.\s]+$/, "");
  const words = name.split(" ").filter(Boolean);
  if (words.length === 0 || words.length > 5 || name.length < 3)
    return undefined;
  return name;
}

export function findDoctor(text: string): string | undefined {
  const labelled =
    /(?:consultant|referred\s+by|ref(?:\.|erring)?\s*by|ref\.?\s*dr|doctor|physician|treating\s+doctor)\s*[:-]\s*(?:dr\.?\s*)?([A-Za-z][A-Za-z.' ]{2,60})/i.exec(
      text,
    );
  if (labelled) {
    const name = cleanName(labelled[1]);
    if (name && !/^self$/i.test(name)) return `Dr. ${name}`;
  }
  const dr =
    /\b[Dd][Rr]\.?[ \t]+([A-Z][A-Za-z.']*(?:[ \t]+[A-Z][A-Za-z.']*){0,3})/.exec(
      text,
    );
  if (dr) {
    const name = cleanName(dr[1]);
    if (name) return `Dr. ${name}`;
  }
  return undefined;
}

const FACILITY =
  /\b(hospital|clinic|diagnostics?|laborator(?:y|ies)|labs?|medical\s+cent(?:re|er)|health\s*care|nursing\s+home|polyclinic|imaging|path(?:ology)?\s+lab|scans?)\b/i;

export function findFacility(text: string): string | undefined {
  // Letterheads lead the page: only look at the first few lines.
  for (const line of lines(text).slice(0, 8)) {
    if (FACILITY.test(line) && line.length <= 80 && /[A-Za-z]{3}/.test(line)) {
      return line.replace(/\s+/g, " ").trim();
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Sections (visit notes, discharge summaries, prescriptions)

type SectionKey =
  "reason" | "diagnosis" | "investigations" | "advice" | "medicines" | "other";

const SECTION_HEADINGS: [SectionKey, RegExp][] = [
  [
    "reason",
    /^(?:chief\s+complaints?|presenting\s+complaints?|complaints?|c\/o|reason\s+for\s+(?:visit|admission|consultation)|history\s+of\s+present(?:ing)?\s+illness|hopi)\b/i,
  ],
  [
    "diagnosis",
    /^(?:(?:final|provisional|working|primary|secondary|clinical)\s+)?(?:diagnosis|diagnoses|impression|dx)(?:\s+on\s+discharge)?\b/i,
  ],
  [
    "investigations",
    /^(?:investigations?|tests?\s+advised|lab\s+(?:tests?|investigations?)|inv\.?)\b/i,
  ],
  [
    "advice",
    /^(?:advice|advised|plan|instructions?|follow[\s-]?up|recommendations?|discharge\s+advice|review)\b/i,
  ],
  [
    "medicines",
    /^(?:rx|℞|r\/x|medications?|medicines?|prescription|treatment(?:\s+(?:given|advised|on\s+discharge))?|discharge\s+medications?|drugs?)\b/i,
  ],
  [
    "other",
    /^(?:examination|o\/e|on\s+examination|general\s+examination|systemic\s+examination|vitals?|past\s+(?:medical\s+)?history|family\s+history|history|allerg(?:y|ies)|course\s+in\s+(?:the\s+)?hospital|hospital\s+course|patient|name|signature|condition\s+(?:at|on)\s+discharge)\b/i,
  ],
];

/** Split text into headed sections; text before any heading is "other". */
export function splitSections(text: string): Map<SectionKey, string[]> {
  const sections = new Map<SectionKey, string[]>();
  let current: SectionKey = "other";
  for (const line of lines(text)) {
    const heading = SECTION_HEADINGS.find(([, re]) => re.test(line));
    // A "Tab./Cap./Syp." line starts the medicines even without an Rx
    // heading, so it never ends up inside the complaints or diagnosis.
    if (!heading && current !== "medicines" && FORM_WORD.test(line)) {
      current = "medicines";
    }
    if (heading) {
      current = heading[0];
      // "Diagnosis: Type 2 DM" — keep what follows the heading.
      const rest = line.replace(heading[1], "").replace(/^\s*[:.\-–]+\s*/, "");
      if (!sections.has(current)) sections.set(current, []);
      if (rest) sections.get(current)!.push(rest);
      continue;
    }
    if (!sections.has(current)) sections.set(current, []);
    sections.get(current)!.push(line);
  }
  return sections;
}

const sectionText = (parts: string[] | undefined, max = 500) =>
  parts?.join("\n").trim().slice(0, max) || undefined;

// ---------------------------------------------------------------------------
// Medicines

const DOSE_FORMS: [RegExp, string][] = [
  [/^(?:tab(?:let)?s?)$/i, "Tab"],
  [/^(?:cap(?:sule)?s?)$/i, "Cap"],
  [/^(?:inj(?:ection)?)$/i, "Inj"],
  [/^(?:syp|syr(?:up)?|susp(?:ension)?)$/i, "Syp"],
  [/^(?:cream|oint(?:ment)?|gel|lotion)$/i, "Cream"],
  [/^(?:drops?|gtt|e\/d|eye\s*drops?)$/i, "Drops"],
  [/^(?:inhaler|puffs?|rotacaps?|respules?|neb(?:ulisation)?)$/i, "Inhaler"],
  [/^(?:sachet|powder|spray)$/i, "Other"],
];
const FORM_WORD =
  /^(?:\d+[.)]\s*|[-•*>]\s*)?(tab(?:let)?s?|cap(?:sule)?s?|inj(?:ection)?|syp|syr(?:up)?|susp(?:ension)?|cream|oint(?:ment)?|gel|lotion|drops?|gtt|inhaler|rotacaps?|respules?|sachet|powder|spray)\b\.?\s*/i;
const STRENGTH =
  /(\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)?\s?(?:mg|mcg|µg|μg|g|gm|ml|iu|units?|%)(?:\s?\/\s?\d*\s?(?:ml|g|tab))?)/i;
const FREQ_PATTERN =
  /(?<![\d.])([01]|½|1\/2)\s*-\s*([01]|½|1\/2)\s*-\s*([01]|½|1\/2)(?:\s*-\s*([01]|½|1\/2))?(?![\d.])/;
const FREQ_WORDS: [RegExp, MedicationSlot[] | "prn"][] = [
  [
    /\b(?:sos|prn|as\s+(?:and\s+when\s+)?(?:needed|required)|if\s+needed)\b/i,
    "prn",
  ],
  [
    /\b(?:qid|q\.i\.d|four\s+times(?:\s+a\s+day)?)\b/i,
    ["morning", "noon", "evening", "bedtime"],
  ],
  [
    /\b(?:tds|tid|t\.d\.s|t\.i\.d|thrice(?:\s+(?:a\s+)?daily)?|three\s+times(?:\s+a\s+day)?)\b/i,
    ["morning", "noon", "dinner"],
  ],
  [
    /\b(?:bd|bid|b\.d|b\.i\.d|twice(?:\s+(?:a\s+)?daily)?|two\s+times(?:\s+a\s+day)?)\b/i,
    ["morning", "dinner"],
  ],
  [/\b(?:hs|h\.s|at\s+(?:bed\s*time|night)|bedtime|night)\b/i, ["bedtime"]],
  [/\bafter\s+breakfast\b/i, ["breakfast"]],
  [/\bafter\s+dinner\b/i, ["dinner"]],
  [/\b(?:od|o\.d|qd|once(?:\s+(?:a\s+)?daily)?|daily|morning)\b/i, ["morning"]],
];
const TIMING: [RegExp, string][] = [
  [
    /\b(?:before\s+(?:food|meals?)|a\.?c\.?(?=\s|$)|empty\s+stomach)\b/i,
    "Before food",
  ],
  [/\b(?:after\s+(?:food|meals?)|p\.?c\.?(?=\s|$))\b/i, "After food"],
  [/\bwith\s+(?:food|meals?)\b/i, "With food"],
];
const DURATION =
  /(?:x|×|for|\*)?\s*(\d{1,3})\s*(d(?:ays?)?|w(?:ee)?ks?|weeks?|m(?:o?n?ths?)?|months?)\b/i;

export function formOf(word: string): string {
  return DOSE_FORMS.find(([re]) => re.test(word))?.[1] ?? "Other";
}

function slotsFromPattern(m: RegExpExecArray): MedicationSlot[] {
  const on = (v: string | undefined) => !!v && v !== "0";
  if (m[4] !== undefined) {
    const four: MedicationSlot[] = ["morning", "noon", "evening", "bedtime"];
    return four.filter((_, i) => on(m[i + 1]));
  }
  const three: MedicationSlot[] = ["morning", "noon", "dinner"];
  return three.filter((_, i) => on(m[i + 1]));
}

/** Dose times from a schedule as written: "1-0-1", "BD", "HS", "SOS"… */
export function decodeFrequency(text: string): {
  slots: MedicationSlot[];
  prn: boolean;
} {
  const pattern = FREQ_PATTERN.exec(text);
  if (pattern) return { slots: slotsFromPattern(pattern), prn: false };
  const words = FREQ_WORDS.find(([re]) => re.test(text));
  if (words?.[1] === "prn") return { slots: [], prn: true };
  return { slots: words ? [...words[1]] : [], prn: false };
}

function durationDays(text: string): number | undefined {
  const m = DURATION.exec(text);
  if (!m) return undefined;
  const n = +m[1];
  const unit = m[2].toLowerCase();
  const days = unit.startsWith("w") ? n * 7 : unit.startsWith("m") ? n * 30 : n;
  return days > 0 && days <= 365 ? days : undefined;
}

/** Read one medicine from a line (plus an optional instruction line). */
export function parseMedicineLine(
  line: string,
  next?: string,
  requireForm = true,
): ExtractedMedicine | null {
  const form = FORM_WORD.exec(line);
  if (!form && requireForm) return null;
  const body = form
    ? line.slice(form[0].length)
    : line.replace(/^(?:\d+[.)]|[-•*>])\s*/, "");
  // Instructions often wrap onto the next line ("1-0-1 x 5 days after food").
  const tail =
    next &&
    !FORM_WORD.test(next) &&
    (FREQ_PATTERN.test(next) ||
      FREQ_WORDS.some(([re]) => re.test(next)) ||
      DURATION.test(next))
      ? next
      : "";
  const all = `${body} ${tail}`;

  const strength = STRENGTH.exec(body);
  // Name: up to the strength, the first dash/frequency, or a digit run.
  let name = body;
  const cut = [
    strength?.index,
    body.search(FREQ_PATTERN),
    body.search(/\s-\s|\s{2,}|\(|\bx\s*\d/i),
  ].filter((i): i is number => i !== undefined && i > 0);
  if (cut.length) name = body.slice(0, Math.min(...cut));
  name = name
    .replace(/[^A-Za-z0-9+&' .-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[-.\s]+$/, "");
  if (!/[A-Za-z]{3}/.test(name) || name.length > 60) return null;
  if (!form && !strength) return null;

  const { slots, prn } = decodeFrequency(all);
  const timing = TIMING.find(([re]) => re.test(all))?.[1];

  return {
    key: nextKey("med"),
    include: true,
    ...(form ? { dose_form: formOf(form[1]) } : {}),
    medicine: name,
    ...(strength ? { dosage: strength[1].replace(/\s+/g, " ").trim() } : {}),
    slots,
    ...(timing ? { timing } : {}),
    ...(durationDays(all) ? { duration_days: durationDays(all) } : {}),
    ...(prn ? { prn } : {}),
  };
}

export function parseMedicines(
  text: string,
  inRxSection = false,
): ExtractedMedicine[] {
  const all = lines(text);
  const meds: ExtractedMedicine[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < all.length; i++) {
    const med = parseMedicineLine(all[i], all[i + 1], !inRxSection);
    if (!med) continue;
    const id = med.medicine.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    meds.push(med);
  }
  return meds;
}

// ---------------------------------------------------------------------------
// Labs

const NOT_A_TEST =
  /^(?:age|sex|gender|date|time|phone|mobile|ph\.?\s*no|tel|uhid|mrn|ip\s*no|op\s*no|id|patient|name|ref|referred|sample|specimen|collected|received|reported|registered|page|bill|lab\s*no|reg|bed|ward|room|pin|dr|doctor|w\/o|s\/o|d\/o|c\/o|bp|pulse|temp|spo2|weight|height|rr)\b/i;
const QUALITATIVE =
  /^(?<name>[A-Za-z][A-Za-z0-9 ()/.,'+-]{1,58}?)\s*[:=-]?\s+(?<result>positive|negative|nil|absent|present|reactive|non[\s-]?reactive|trace|normal|not\s+detected|detected|clear|pale\s+yellow|yellow|straw)\b/i;
const NUMERIC =
  /^(?<name>[A-Za-z][A-Za-z0-9 ()/.,'%+-]{0,58}?(?:[A-Za-z)%]|[A-Za-z]\d{1,2}))\s*[:=]?\s+(?<value>[<>]?\s?\d+(?:[.,]\d+)?)(?![/\d])(?<rest>.*)$/;
const RANGE = /(\d+(?:\.\d+)?)\s*(?:-|to)\s*(\d+(?:\.\d+)?)/i;
const BOUND =
  /(<=?|>=?|≤|≥|up\s*to|upto|less\s+than|more\s+than)\s*(\d+(?:\.\d+)?)/i;
const FLAG_MARK = /(?:^|\s)(h|l|high|low|\*+|↑|↓)(?=\s|$)/i;
const UNIT =
  /^(%|[a-zA-Zµμ]{1,6}(?:\/[a-zA-Zµμ0-9.^]{1,8})?|(?:x\s?)?10\^?\d+\/[a-zA-Zµμ]+|10\^\d+|fl|pg)$/;

function flagFromMark(mark: string | undefined): LabFlag | undefined {
  if (!mark) return undefined;
  if (/^(h|high|↑)$/i.test(mark)) return "high";
  if (/^(l|low|↓)$/i.test(mark)) return "low";
  return undefined;
}

/** Common OCR misreads of well-known test names (1↔l/I, 0↔O). */
const TEST_NAME_FIXES: [RegExp, string][] = [
  [/^h\s*b\s*a\s*[1il|I]\s*c\b/i, "HbA1c"],
  [/^(vit(?:amin)?\.?\s*)b\s*[1il|I]\s*2\b/i, "$1B12"],
  [/^t\s*s\s*h\b/i, "TSH"],
  [/^s\s*g\s*p\s*t\b/i, "SGPT"],
  [/^s\s*g\s*[o0]\s*t\b/i, "SGOT"],
  [/^h\s*b\s*s\s*a\s*g\b/i, "HBsAg"],
];

export function canonicalTestName(name: string): string {
  for (const [re, fixed] of TEST_NAME_FIXES) {
    if (re.test(name)) return name.replace(re, fixed);
  }
  return name;
}

const oneDecimal = (n: number) => String(Math.round(n * 10) / 10);

/**
 * Reconcile an OCR'd value with its reference range. OCR often drops
 * decimal points — "7.1" → "71", "4.0 - 5.6" → "40-56", "0.6" → "06" —
 * so when value and range disagree by ~10×, restore the point on whichever
 * side makes them agree, and say so. When they still disagree, the range
 * is not trusted for a low/high flag.
 */
export function reconcileRange(
  raw: string,
  range: { low: string; high: string } | null,
): {
  value: string;
  low?: string;
  high?: string;
  trusted: boolean;
  warning?: string;
} {
  if (!range) return { value: raw, trusted: false };
  // A leading zero before a digit ("06") is never a real integer.
  const fix = (t: string) => (/^0\d+$/.test(t) ? `0.${t.slice(1)}` : t);
  let low = fix(range.low);
  let high = fix(range.high);
  // "06-11": a low end that lost its point means the high end did too.
  if (low !== range.low && /^\d{2}$/.test(high) && +high / 10 > +low) {
    high = oneDecimal(+high / 10);
  }
  let value = raw;
  let warning: string | undefined;
  const n = Number.parseFloat(raw);
  if (!Number.isFinite(n)) return { value, low, high, trusted: false };
  const lo = +low;
  const hi = +high;
  const fits = (v: number, l: number, h: number) => v >= l / 5 && v <= h * 5;

  if (!fits(n, lo, hi) && hi > 0) {
    const rangeHasPoint = /\./.test(low + high);
    if (/^\d{2,4}$/.test(raw) && rangeHasPoint && fits(n / 10, lo, hi)) {
      value = oneDecimal(n / 10);
      warning = `Read as ${raw} — decimal point restored; check against the report.`;
    } else if (
      !rangeHasPoint &&
      /^\d{2,4}$/.test(low) &&
      /^\d{2,4}$/.test(high) &&
      fits(n, lo / 10, hi / 10)
    ) {
      low = oneDecimal(lo / 10);
      high = oneDecimal(hi / 10);
      warning = `Range read as ${range.low}-${range.high} — decimal points restored; check against the report.`;
    }
  }
  const trusted = fits(Number.parseFloat(value), +low, +high);
  if (!trusted && !warning) {
    warning = "Value and reference range don't match — check both.";
  }
  return { value, low, high, trusted, ...(warning ? { warning } : {}) };
}

export function parseLabLine(line: string): ExtractedLab | null {
  if (NOT_A_TEST.test(line) || FORM_WORD.test(line)) return null;
  const qual = QUALITATIVE.exec(line);
  const num = NUMERIC.exec(line);
  if (num?.groups) {
    const name = num.groups.name.replace(/[\s:.-]+$/, "").trim();
    if ((name.match(/[A-Za-z]/g) ?? []).length < 2) return null;
    let raw = num.groups.value.replace(/\s/g, "").replace(",", ".");
    let rest = num.groups.rest;
    const range = RANGE.exec(rest);
    const bound = range ? null : BOUND.exec(rest);
    const refRaw = range?.[0] ?? bound?.[0];
    if (refRaw) rest = rest.replace(refRaw, " ");
    const fixed = reconcileRange(
      raw,
      range ? { low: range[1], high: range[2] } : null,
    );
    raw = fixed.value;
    const refText = range
      ? `${fixed.low} - ${fixed.high}`
      : refRaw?.replace(/\s+/g, " ").trim();
    const mark = FLAG_MARK.exec(rest)?.[1];
    if (mark) rest = rest.replace(FLAG_MARK, " ");
    const unit = rest
      .trim()
      .split(/\s+/)
      .find((tok) => UNIT.test(tok));
    const value = /^[<>]/.test(raw) ? undefined : Number.parseFloat(raw);
    // A bare "name number" with neither unit nor range is too ambiguous
    // (ages, room numbers, page counts…).
    if (!unit && !refText && !mark) return null;
    let flag = flagFromMark(mark);
    if (!flag && range && fixed.trusted && value !== undefined) {
      flag = computeFlag(value, +fixed.low!, +fixed.high!) ?? "normal";
    }
    return {
      key: nextKey("lab"),
      include: true,
      test_name: canonicalTestName(name).slice(0, 200),
      result: raw,
      ...(value !== undefined && Number.isFinite(value)
        ? { value_num: value }
        : {}),
      ...(unit ? { units: unit } : {}),
      ...(refText ? { ref_value: refText } : {}),
      ...(flag ? { flag } : {}),
      ...(range && fixed.warning ? { warning: fixed.warning } : {}),
    };
  }
  if (qual?.groups) {
    const name = qual.groups.name.replace(/[\s:.-]+$/, "").trim();
    if ((name.match(/[A-Za-z]/g) ?? []).length < 2) return null;
    return {
      key: nextKey("lab"),
      include: true,
      test_name: canonicalTestName(name).slice(0, 200),
      result: qual.groups.result,
    };
  }
  return null;
}

export function parseLabs(text: string): ExtractedLab[] {
  const labs: ExtractedLab[] = [];
  const seen = new Set<string>();
  for (const line of lines(text)) {
    const lab = parseLabLine(line);
    if (!lab) continue;
    const id = lab.test_name.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    labs.push(lab);
  }
  return labs;
}

// ---------------------------------------------------------------------------
// Classification + assembly

const LAB_WORDS =
  /\b(reference\s+(?:range|interval|value)|biological\s+ref|normal\s+(?:range|value)|units?|specimen|sample\s+(?:type|collected)|test\s+name|investigation|result|haemoglobin|hemoglobin|hba1c|platelet|creatinine|cholesterol|bilirubin|wbc|rbc|esr|tsh|glucose|urea|sgpt|sgot|lab(?:oratory)?\s+report)\b/gi;
const RX_WORDS =
  /(℞|\brx\b|\btab\b|\bcap\b|\bsyp\b|\binj\b|\b(?:bd|tds|od|hs|sos)\b|\bbefore\s+food\b|\bafter\s+food\b|\b\d-\d-\d\b)/gi;
const VISIT_WORDS =
  /\b(diagnosis|impression|complaints?|discharge|admission|examination|history|advice|follow[\s-]?up|review\s+after|summary|consultation)\b/gi;
const EYE_WORDS =
  /\b(visual\s+acuity|ophthalm\w*|intraocular|iop|refraction|spectacles?|cornea|retina|fundus|cataract|glaucoma|\bva\b)\b/gi;

const count = (re: RegExp, text: string) => text.match(re)?.length ?? 0;

export function classify(
  text: string,
  labs: ExtractedLab[],
  medicines: ExtractedMedicine[],
): DocumentKind {
  const lab = labs.length * 2 + count(LAB_WORDS, text);
  const rx = medicines.length * 3 + count(RX_WORDS, text);
  const visit = count(VISIT_WORDS, text) * 2;
  if (lab >= rx && lab >= visit && lab >= 4) return "lab_report";
  if (rx >= visit && rx >= 3) return "prescription";
  return "visit_note";
}

export function recordTypeFor(kind: DocumentKind, text: string): RecordType {
  if (kind === "lab_report") return "lab_test";
  return count(EYE_WORDS, text) >= 2 ? "eye_checkup" : "doctor_visit";
}

/** Read normalised document text into a reviewable draft. */
export function parseRecordText(
  rawText: string,
  options: { confidence?: number; engine?: ExtractedRecord["engine"] } = {},
): ExtractedRecord {
  const text = normalizeText(rawText);
  const sections = splitSections(text);
  const rxSection = sections.get("medicines");

  const medicines = parseMedicines(text);
  // In an explicit Rx section, a form word ("Tab") is not required.
  for (const med of rxSection
    ? parseMedicines(rxSection.join("\n"), true)
    : []) {
    if (
      !medicines.some(
        (m) => m.medicine.toLowerCase() === med.medicine.toLowerCase(),
      )
    ) {
      medicines.push(med);
    }
  }
  const medNames = new Set(medicines.map((m) => m.medicine.toLowerCase()));
  const labs = parseLabs(text).filter(
    (lab) => !medNames.has(lab.test_name.toLowerCase()),
  );
  const kind = classify(text, labs, medicines);
  // Outside a lab report, number-with-unit lines are as likely vitals or
  // doses as lab results: propose them, but unticked.
  if (kind !== "lab_report") for (const lab of labs) lab.include = false;

  const investigations =
    sectionText(sections.get("investigations"), 300) ??
    (kind === "lab_report" && labs.length
      ? labs
          .slice(0, 12)
          .map((l) => l.test_name)
          .join(", ")
      : undefined);

  return {
    kind,
    recordType: recordTypeFor(kind, text),
    recordDate: pickRecordDate(text),
    doctorName: findDoctor(text),
    facility: findFacility(text),
    reason: sectionText(sections.get("reason"), 300),
    diagnosis: sectionText(sections.get("diagnosis"), 300),
    investigations,
    advice: sectionText(sections.get("advice"), 1000),
    labs,
    medicines: kind === "lab_report" ? [] : medicines,
    rawText: text,
    ...(options.confidence !== undefined
      ? { confidence: options.confidence }
      : {}),
    engine: options.engine ?? "ocr",
  };
}
