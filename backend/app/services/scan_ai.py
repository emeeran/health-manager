"""Optional AI reading of scanned records (off by default).

The phone/desktop reads a document on-device (OCR or the PDF text layer) and
can then ask this backend to turn that text into structured fields with a
model the household chose: a local Ollama, any OpenAI-compatible service, or
Anthropic. The result is only a proposal — the review screen still shows
every field and nothing is saved until the user approves it.

Config lives on households.settings_json under "scan_ai"; the API key is
Fernet-encrypted there and never returned. The Rust port
(server/src/routes/scan_ai.rs) mirrors this module — keep prompts, limits,
messages and normalisation identical.
"""

from __future__ import annotations

import datetime as dt
import ipaddress
import json
import re
from typing import Any
from urllib.parse import urlsplit

import anthropic
import httpx

from app.core.encryption import decrypt_secret, encrypt_secret

SETTINGS_KEY = "scan_ai"
PROVIDERS = ("ollama", "openai", "anthropic")
DEFAULT_BASE_URLS = {
    "ollama": "http://localhost:11434/v1",
    "openai": "https://api.openai.com/v1",
    "anthropic": "https://api.anthropic.com",
}
KINDS = ("lab_report", "prescription", "visit_note")
SLOTS = ("morning", "breakfast", "noon", "evening", "dinner", "bedtime")
MAX_TEXT = 60_000
# Page photos for handwriting: JPEG, base64, at most this many and this long
# each (~3 MB of image; the device sends ~1600px pages well under it).
MAX_IMAGES = 6
MAX_IMAGE_B64 = 4_000_000
MAX_ROWS = 100
MAX_FIELD = 2_000
LIST_TIMEOUT = 15.0
EXTRACT_TIMEOUT = 180.0
# A local Ollama on a CPU may first have to load a multi-GB vision model.
LOCAL_EXTRACT_TIMEOUT = 600.0
# Models that take Anthropic's server-side refusal fallback.
FALLBACK_MODELS = (
    "claude-fable-5-2",
    "claude-fable-5-1",
    "claude-opus-5-5",
    "claude-opus-5",
    "claude-sonnet-5-5",
)
FALLBACK_BETA = "server-side-fallback-2026-07-01"


class ScanAiError(Exception):
    """A provider failure to show the user (502 at the router)."""


# ── settings ────────────────────────────────────────────────────────────


def _settings_dict(raw: str | None) -> dict:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except ValueError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def read_config(settings_json: str | None) -> dict:
    """The stored config with defaults filled in (api_key still encrypted)."""
    stored = _settings_dict(settings_json).get(SETTINGS_KEY)
    stored = stored if isinstance(stored, dict) else {}
    provider = stored.get("provider")
    if provider not in PROVIDERS:
        provider = "ollama"
    base_url = stored.get("base_url")
    model = stored.get("model")
    api_key = stored.get("api_key")
    return {
        "enabled": stored.get("enabled") is True,
        "provider": provider,
        "base_url": base_url
        if isinstance(base_url, str) and base_url
        else DEFAULT_BASE_URLS[provider],
        "model": model if isinstance(model, str) else "",
        "api_key": api_key if isinstance(api_key, str) and api_key else None,
    }


def public_config(config: dict) -> dict:
    return {
        "enabled": config["enabled"],
        "provider": config["provider"],
        "base_url": config["base_url"],
        "model": config["model"],
        "has_api_key": config["api_key"] is not None,
    }


def write_config(settings_json: str | None, config: dict) -> str:
    """settings_json with scan_ai replaced, other keys kept."""
    settings = _settings_dict(settings_json)
    stored = {
        "enabled": config["enabled"],
        "provider": config["provider"],
        "base_url": config["base_url"],
        "model": config["model"],
    }
    if config["api_key"]:
        stored["api_key"] = config["api_key"]
    settings[SETTINGS_KEY] = stored
    return json.dumps(settings)


def encrypt_key(plain: str) -> str:
    return encrypt_secret(plain) or ""


def decrypt_key(token: str | None) -> str | None:
    return decrypt_secret(token) if token else None


_BLOCKED_HOSTS = ("metadata.google.internal", "metadata")


def validate_base_url(url: str) -> str | None:
    """Error message, or None when the URL is usable.

    Loopback and LAN addresses are allowed (that is where Ollama runs);
    link-local and cloud-metadata endpoints are not.
    """
    try:
        parts = urlsplit(url)
    except ValueError:
        return "Enter a valid http:// or https:// URL"
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return "Enter a valid http:// or https:// URL"
    host = parts.hostname.lower().rstrip(".")
    if host in _BLOCKED_HOSTS:
        return "That address is not allowed"
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return None
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    if ip.is_link_local or ip.is_unspecified or ip.is_multicast:
        return "That address is not allowed"
    return None


# ── the request ─────────────────────────────────────────────────────────

SYSTEM_PROMPT = """You read text that OCR extracted from a medical document \
(a lab report, a prescription, or a visit note / discharge summary) and return \
its contents as JSON. OCR text can contain misread characters: fix obvious \
misreads (for example "HbAlc" is HbA1c, "71" next to a 4.0-5.6 range is 7.1) \
but never invent values that are not in the text. Use null for anything the \
document does not state.

Fields:
- kind: "lab_report", "prescription" or "visit_note".
- record_date: the report/visit date as YYYY-MM-DD (not a birth date).
- doctor_name: the treating doctor, without degrees. facility: the hospital, \
clinic or lab.
- reason: complaints / reason for visit. diagnosis. investigations: tests \
ordered or done. advice: instructions, follow-up, notes.
- labs: one entry per test result: test_name, result (as printed, e.g. "7.1" \
or "Negative"), units, ref_range (e.g. "4.0 - 5.6"), flag ("H", "L" or null).
- medicines: one entry per prescribed medicine: medicine (name and strength \
as written), dose_form (Tab, Cap, Inj, Syp, Cream, Drops, Inhaler or Other), \
dosage (amount per dose, e.g. "1 tab"), frequency (the dosing schedule \
exactly as written, e.g. "1-0-1", "BD", "OD", "HS", "SOS"), slots (when to take it, any of \
morning, breakfast, noon, evening, dinner, bedtime; 1-0-1 means morning and \
dinner, 1-1-1 morning, noon and dinner, OD morning, BD morning and dinner, \
TDS morning, noon and dinner, HS bedtime), timing ("Before food", "After food" \
or "With food"), duration_days (a number of days), prn (true for SOS / as \
needed)."""

_STR = {"type": ["string", "null"]}
RESPONSE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "kind": {"type": "string", "enum": list(KINDS)},
        "record_date": _STR,
        "doctor_name": _STR,
        "facility": _STR,
        "reason": _STR,
        "diagnosis": _STR,
        "investigations": _STR,
        "advice": _STR,
        "labs": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "test_name": {"type": "string"},
                    "result": {"type": "string"},
                    "units": _STR,
                    "ref_range": _STR,
                    "flag": _STR,
                },
                "required": ["test_name", "result", "units", "ref_range", "flag"],
                "additionalProperties": False,
            },
        },
        "medicines": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "medicine": {"type": "string"},
                    "dose_form": _STR,
                    "dosage": _STR,
                    "frequency": _STR,
                    "slots": {"type": "array", "items": {"type": "string", "enum": list(SLOTS)}},
                    "timing": _STR,
                    "duration_days": {"type": ["integer", "null"]},
                    "prn": {"type": "boolean"},
                },
                "required": [
                    "medicine",
                    "dose_form",
                    "dosage",
                    "frequency",
                    "slots",
                    "timing",
                    "duration_days",
                    "prn",
                ],
                "additionalProperties": False,
            },
        },
    },
    "required": [
        "kind",
        "record_date",
        "doctor_name",
        "facility",
        "reason",
        "diagnosis",
        "investigations",
        "advice",
        "labs",
        "medicines",
    ],
    "additionalProperties": False,
}


def user_prompt(text: str) -> str:
    return (
        "Return only a JSON object with exactly these keys: kind, record_date, "
        "doctor_name, facility, reason, diagnosis, investigations, advice, labs, "
        "medicines.\n\nDocument text:\n<document>\n" + text + "\n</document>"
    )


IMAGES_NOTE = (
    "The document's pages are attached as images, in order. They are the source "
    "of truth: the OCR text above may be garbled or empty, above all for "
    "handwriting. Read handwritten parts carefully and transcribe them; when a "
    "word cannot be read, leave it out rather than guess. Write every field in "
    "English, translating anything written in another language."
)


def user_prompt_with_images(text: str) -> str:
    return user_prompt(text) + "\n\n" + IMAGES_NOTE


_B64 = re.compile(r"[A-Za-z0-9+/]+={0,2}")


def image_error(images: list[str]) -> str | None:
    """Pages must be base64 JPEGs ("/9j/" is the JPEG magic, base64'd)."""
    for image in images:
        if not image.startswith("/9j/") or not _B64.fullmatch(image):
            return "Page images must be base64 JPEG"
    return None


# ── normalisation (identical in the Rust port) ──────────────────────────

_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _text(value: Any) -> str | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        value = json.dumps(value)
    if not isinstance(value, str):
        return None
    value = value.strip()[:MAX_FIELD].strip()
    return value or None


def _date(value: Any) -> str | None:
    text = _text(value)
    if not text or not _DATE.match(text):
        return None
    try:
        dt.date.fromisoformat(text)
    except ValueError:
        return None
    return text


def _flag(value: Any) -> str | None:
    value = (_text(value) or "").upper()
    if value in ("H", "HIGH"):
        return "H"
    if value in ("L", "LOW"):
        return "L"
    return None


def _days(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if isinstance(value, int) and 1 <= value <= 3650:
        return value
    return None


def normalize(data: Any) -> dict:
    """Coerce a model's JSON into the response shape; drop what doesn't fit."""
    if not isinstance(data, dict):
        raise ScanAiError("The model's answer was not a JSON object")
    kind = data.get("kind")
    labs = []
    raw_labs = data.get("labs")
    for row in raw_labs if isinstance(raw_labs, list) else []:
        if not isinstance(row, dict):
            continue
        name, result = _text(row.get("test_name")), _text(row.get("result"))
        if not name or not result:
            continue
        labs.append(
            {
                "test_name": name,
                "result": result,
                "units": _text(row.get("units")),
                "ref_range": _text(row.get("ref_range")),
                "flag": _flag(row.get("flag")),
            }
        )
        if len(labs) == MAX_ROWS:
            break
    medicines = []
    raw_meds = data.get("medicines")
    for row in raw_meds if isinstance(raw_meds, list) else []:
        if not isinstance(row, dict):
            continue
        name = _text(row.get("medicine"))
        if not name:
            continue
        raw_slots = row.get("slots")
        slots: list[str] = []
        for slot in raw_slots if isinstance(raw_slots, list) else []:
            if isinstance(slot, str) and slot.strip().lower() in SLOTS:
                slot = slot.strip().lower()
                if slot not in slots:
                    slots.append(slot)
        medicines.append(
            {
                "medicine": name,
                "dose_form": _text(row.get("dose_form")),
                "dosage": _text(row.get("dosage")),
                "frequency": _text(row.get("frequency")),
                "slots": slots,
                "timing": _text(row.get("timing")),
                "duration_days": _days(row.get("duration_days")),
                "prn": row.get("prn") is True,
            }
        )
        if len(medicines) == MAX_ROWS:
            break
    return {
        "kind": kind if kind in KINDS else "visit_note",
        "record_date": _date(data.get("record_date")),
        "doctor_name": _text(data.get("doctor_name")),
        "facility": _text(data.get("facility")),
        "reason": _text(data.get("reason")),
        "diagnosis": _text(data.get("diagnosis")),
        "investigations": _text(data.get("investigations")),
        "advice": _text(data.get("advice")),
        "labs": labs,
        "medicines": medicines,
    }


def parse_json_answer(text: str) -> Any:
    """The JSON object in a model's reply (tolerates code fences / chatter)."""
    text = text.strip()
    try:
        return json.loads(text)
    except ValueError:
        pass
    start, end = text.find("{"), text.rfind("}")
    if start != -1 and end > start:
        try:
            return json.loads(text[start : end + 1])
        except ValueError:
            pass
    raise ScanAiError("The model's answer was not valid JSON")


# ── providers ───────────────────────────────────────────────────────────


def _status_error(code: int) -> ScanAiError:
    if code in (401, 403):
        return ScanAiError("The provider rejected the API key")
    if code == 404:
        return ScanAiError("The provider did not find that model or URL")
    if code == 429:
        return ScanAiError("The provider is rate limiting requests; try again shortly")
    return ScanAiError(f"The provider returned HTTP {code}")


def _openai_headers(api_key: str | None) -> dict:
    return {"Authorization": f"Bearer {api_key}"} if api_key else {}


def _anthropic_client(
    base_url: str, api_key: str | None, timeout: float
) -> anthropic.AsyncAnthropic:
    return anthropic.AsyncAnthropic(
        api_key=api_key or "",
        base_url=base_url,
        timeout=timeout,
        max_retries=1,
    )


def _anthropic_error(exc: Exception) -> ScanAiError:
    if isinstance(exc, anthropic.APITimeoutError):
        return ScanAiError("The provider did not answer in time")
    if isinstance(exc, anthropic.APIConnectionError):
        return ScanAiError("Could not connect to the provider")
    if isinstance(exc, anthropic.APIStatusError):
        return _status_error(exc.status_code)
    return ScanAiError("The provider request failed")


async def list_models(provider: str, base_url: str, api_key: str | None) -> list[str]:
    if provider == "anthropic":
        try:
            client = _anthropic_client(base_url, api_key, LIST_TIMEOUT)
            page = await client.models.list(limit=100)
        except anthropic.APIError as exc:
            raise _anthropic_error(exc) from exc
        return sorted(m.id for m in page.data)
    try:
        async with httpx.AsyncClient(timeout=LIST_TIMEOUT) as http:
            resp = await http.get(
                f"{base_url.rstrip('/')}/models", headers=_openai_headers(api_key)
            )
    except httpx.TimeoutException as exc:
        raise ScanAiError("The provider did not answer in time") from exc
    except httpx.HTTPError as exc:
        raise ScanAiError("Could not connect to the provider") from exc
    if resp.status_code != 200:
        raise _status_error(resp.status_code)
    try:
        rows = resp.json().get("data")
    except (ValueError, AttributeError):
        rows = None
    if not isinstance(rows, list):
        raise ScanAiError("The provider's model list was not understood")
    return sorted({r["id"] for r in rows if isinstance(r, dict) and isinstance(r.get("id"), str)})


async def _openai_extract(config: dict, api_key: str | None, text: str, images: list[str]) -> str:
    content: Any = user_prompt(text)
    if images:
        content = [{"type": "text", "text": user_prompt_with_images(text)}] + [
            {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + image}}
            for image in images
        ]
    body: dict[str, Any] = {
        "model": config["model"],
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": content},
        ],
        "response_format": {"type": "json_object"},
        "stream": False,
    }
    if config["provider"] == "ollama":
        body["temperature"] = 0
    try:
        timeout = LOCAL_EXTRACT_TIMEOUT if config["provider"] == "ollama" else EXTRACT_TIMEOUT
        async with httpx.AsyncClient(timeout=timeout) as http:
            resp = await http.post(
                f"{config['base_url'].rstrip('/')}/chat/completions",
                headers=_openai_headers(api_key),
                json=body,
            )
    except httpx.TimeoutException as exc:
        raise ScanAiError("The provider did not answer in time") from exc
    except httpx.HTTPError as exc:
        raise ScanAiError("Could not connect to the provider") from exc
    if resp.status_code != 200:
        raise _status_error(resp.status_code)
    try:
        choice = resp.json()["choices"][0]
        content = choice["message"]["content"]
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        raise ScanAiError("The provider's answer was not understood") from exc
    if choice.get("finish_reason") == "length":
        raise ScanAiError("The model's answer was cut off")
    if not isinstance(content, str):
        raise ScanAiError("The provider's answer was not understood")
    return content


async def _anthropic_extract(
    config: dict, api_key: str | None, text: str, images: list[str]
) -> str:
    client = _anthropic_client(config["base_url"], api_key, EXTRACT_TIMEOUT)
    content: Any = user_prompt(text)
    if images:
        content = [
            {
                "type": "image",
                "source": {"type": "base64", "media_type": "image/jpeg", "data": image},
            }
            for image in images
        ] + [{"type": "text", "text": user_prompt_with_images(text)}]
    params: dict[str, Any] = {
        "model": config["model"],
        "max_tokens": 16000,
        "system": SYSTEM_PROMPT,
        "messages": [{"role": "user", "content": content}],
        "output_config": {"format": {"type": "json_schema", "schema": RESPONSE_SCHEMA}},
    }
    try:
        if config["model"] in FALLBACK_MODELS:
            message = await client.beta.messages.create(
                **params, betas=[FALLBACK_BETA], fallbacks="default"
            )
        else:
            message = await client.messages.create(**params)
    except anthropic.APIError as exc:
        raise _anthropic_error(exc) from exc
    if message.stop_reason == "refusal":
        raise ScanAiError("The model declined to read this document")
    if message.stop_reason == "max_tokens":
        raise ScanAiError("The model's answer was cut off")
    # After a refusal fallback, only blocks after the fallback marker are
    # the answering model's.
    blocks = list(message.content)
    for i, block in enumerate(blocks):
        if block.type == "fallback":
            blocks = blocks[i + 1 :]
    texts = [b.text for b in blocks if b.type == "text"]
    if not texts:
        raise ScanAiError("The provider's answer was not understood")
    return "".join(texts)


async def extract(config: dict, text: str, images: list[str] | None = None) -> dict:
    api_key = decrypt_key(config["api_key"])
    if config["provider"] == "anthropic":
        answer = await _anthropic_extract(config, api_key, text, images or [])
    else:
        answer = await _openai_extract(config, api_key, text, images or [])
    return normalize(parse_json_answer(answer))
