"""Optional AI reading of scanned records (/scan-ai).

A local stub speaks the OpenAI-compatible API (as Ollama does) under /oai/v1
and Anthropic's Messages API under /ant, so both backends' provider code runs
for real without a network. Runs in the parity suite too.
"""

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from sqlalchemy import text

FIELDS = {
    "kind": "lab_report",
    "record_date": "2026-11-03",
    "doctor_name": "  Dr. Asha Rao ",
    "facility": "City Diagnostics",
    "reason": None,
    "diagnosis": "",
    "investigations": "HbA1c, Creatinine",
    "advice": 42,
    "labs": [
        {
            "test_name": "HbA1c",
            "result": "7.1",
            "units": "%",
            "ref_range": "4.0 - 5.6",
            "flag": "high",
        },
        {
            "test_name": "Creatinine",
            "result": 0.9,
            "units": "mg/dL",
            "ref_range": None,
            "flag": "N",
        },
        {"test_name": "", "result": "1"},
        "junk",
    ],
    "medicines": [
        {
            "medicine": "Dolo 650",
            "dose_form": "Tab",
            "dosage": "1 tab",
            "frequency": " 1-0-1 ",
            "slots": ["Morning", "dinner", "dinner", "lunch"],
            "timing": "After food",
            "duration_days": 5.0,
            "prn": "yes",
        },
        {"medicine": "Pantop 40", "slots": "morning", "duration_days": True, "prn": True},
        {"medicine": None},
    ],
}

EXPECTED = {
    "kind": "lab_report",
    "record_date": "2026-11-03",
    "doctor_name": "Dr. Asha Rao",
    "facility": "City Diagnostics",
    "reason": None,
    "diagnosis": None,
    "investigations": "HbA1c, Creatinine",
    "advice": "42",
    "labs": [
        {
            "test_name": "HbA1c",
            "result": "7.1",
            "units": "%",
            "ref_range": "4.0 - 5.6",
            "flag": "H",
        },
        {
            "test_name": "Creatinine",
            "result": "0.9",
            "units": "mg/dL",
            "ref_range": None,
            "flag": None,
        },
    ],
    "medicines": [
        {
            "medicine": "Dolo 650",
            "dose_form": "Tab",
            "dosage": "1 tab",
            "frequency": "1-0-1",
            "slots": ["morning", "dinner"],
            "timing": "After food",
            "duration_days": 5,
            "prn": False,
        },
        {
            "medicine": "Pantop 40",
            "dose_form": None,
            "dosage": None,
            "frequency": None,
            "slots": [],
            "timing": None,
            "duration_days": None,
            "prn": True,
        },
    ],
}


class _Stub(BaseHTTPRequestHandler):
    requests: list = []
    status = 200

    def log_message(self, *args):  # keep test output quiet
        pass

    def _send(self, body: dict, status: int | None = None):
        data = json.dumps(body).encode()
        self.send_response(status or _Stub.status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _record(self, body=None):
        _Stub.requests.append({"path": self.path, "headers": dict(self.headers), "body": body})

    def do_GET(self):
        self._record()
        if _Stub.status != 200:
            return self._send({"error": {"type": "authentication_error", "message": "bad key"}})
        if self.path.startswith("/oai/v1/models"):
            return self._send({"object": "list", "data": [{"id": "qwen2.5"}, {"id": "llama3.2"}]})
        if self.path.startswith("/ant/v1/models"):
            models = [
                {
                    "type": "model",
                    "id": mid,
                    "display_name": mid,
                    "created_at": "2026-01-01T00:00:00Z",
                }
                for mid in ("claude-opus-5-5", "claude-haiku-5-5")
            ]
            return self._send(
                {
                    "data": models,
                    "has_more": False,
                    "first_id": models[0]["id"],
                    "last_id": models[-1]["id"],
                }
            )
        self._send({"error": "not found"}, 404)

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length) or b"{}")
        self._record(body)
        if _Stub.status != 200:
            return self._send({"error": {"type": "api_error", "message": "nope"}})
        if self.path == "/oai/v1/chat/completions":
            content = "Here you go:\n```json\n" + json.dumps(FIELDS) + "\n```"
            return self._send(
                {
                    "id": "c1",
                    "object": "chat.completion",
                    "choices": [
                        {
                            "index": 0,
                            "finish_reason": "stop",
                            "message": {"role": "assistant", "content": content},
                        }
                    ],
                }
            )
        if self.path.startswith("/ant/v1/messages"):
            return self._send(
                {
                    "id": "msg_1",
                    "type": "message",
                    "role": "assistant",
                    "model": body.get("model"),
                    "content": [{"type": "text", "text": json.dumps(FIELDS)}],
                    "stop_reason": "end_turn",
                    "stop_sequence": None,
                    "usage": {"input_tokens": 10, "output_tokens": 10},
                }
            )
        self._send({"error": "not found"}, 404)


@pytest.fixture
def stub():
    server = ThreadingHTTPServer(("127.0.0.1", 0), _Stub)
    _Stub.requests = []
    _Stub.status = 200
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_address[1]}"
    server.shutdown()
    server.server_close()


def _anthropic_key(headers: dict) -> str | None:
    """The SDKs send the key as x-api-key or as a bearer token."""
    if "x-api-key" in headers:
        return headers["x-api-key"]
    auth = headers.get("authorization", "")
    return auth.removeprefix("Bearer ") if auth.startswith("Bearer ") else None


def _settings(**overrides) -> dict:
    return {
        "enabled": False,
        "provider": "ollama",
        "base_url": "http://localhost:11434/v1",
        "model": "",
        **overrides,
    }


@pytest.mark.asyncio
async def test_defaults_off(auth_client):
    resp = await auth_client.get("/api/v1/scan-ai/settings")
    assert resp.status_code == 200
    assert resp.json() == {
        "enabled": False,
        "provider": "ollama",
        "base_url": "http://localhost:11434/v1",
        "model": "",
        "has_api_key": False,
    }
    resp = await auth_client.post("/api/v1/scan-ai/extract", json={"text": "Hb 12"})
    assert resp.status_code == 409
    assert resp.json()["detail"] == "AI reading is turned off"


@pytest.mark.asyncio
async def test_requires_auth(client):
    assert (await client.get("/api/v1/scan-ai/settings")).status_code == 401
    assert (await client.post("/api/v1/scan-ai/extract", json={"text": "x"})).status_code == 401


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("url", "detail"),
    [
        ("ftp://example.com", "Enter a valid http:// or https:// URL"),
        ("localhost:11434", "Enter a valid http:// or https:// URL"),
        ("http://169.254.169.254/latest", "That address is not allowed"),
        ("http://[fe80::1]/v1", "That address is not allowed"),
        ("http://metadata.google.internal/", "That address is not allowed"),
        ("http://0.0.0.0:11434/v1", "That address is not allowed"),
    ],
)
async def test_rejects_unsafe_urls(auth_client, url, detail):
    resp = await auth_client.put("/api/v1/scan-ai/settings", json=_settings(base_url=url))
    assert resp.status_code == 400
    assert resp.json()["detail"] == detail
    resp = await auth_client.post(
        "/api/v1/scan-ai/models", json={"provider": "ollama", "base_url": url}
    )
    assert resp.status_code == 400


@pytest.mark.asyncio
async def test_enable_needs_model(auth_client):
    resp = await auth_client.put("/api/v1/scan-ai/settings", json=_settings(enabled=True))
    assert resp.status_code == 400
    assert resp.json()["detail"] == "Pick a model before turning AI reading on"
    resp = await auth_client.put("/api/v1/scan-ai/settings", json=_settings(provider="gemini"))
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_api_key_is_encrypted_and_scoped_to_provider(auth_client, session_factory):
    # Another feature's key in settings_json must survive.
    assert (
        await auth_client.put("/api/v1/backup/schedule", json={"schedule": "weekly"})
    ).status_code == 200
    body = _settings(
        provider="openai",
        base_url="https://api.example.com/v1",
        model="m",
        api_key=" sk-secret-123 ",
    )
    resp = await auth_client.put("/api/v1/scan-ai/settings", json=body)
    assert resp.status_code == 200, resp.text
    assert resp.json() == {
        "enabled": False,
        "provider": "openai",
        "base_url": "https://api.example.com/v1",
        "model": "m",
        "has_api_key": True,
    }
    async with session_factory() as db:
        raw = (await db.execute(text("SELECT settings_json FROM households"))).scalar_one()
    assert "sk-secret" not in raw
    stored = json.loads(raw)
    assert stored["backup_schedule"] == "weekly"
    assert stored["scan_ai"]["api_key"]

    # Omitted key: kept for the same provider...
    body.pop("api_key")
    resp = await auth_client.put("/api/v1/scan-ai/settings", json=body)
    assert resp.json()["has_api_key"] is True
    assert "api_key" not in (await auth_client.get("/api/v1/scan-ai/settings")).json()
    # ...dropped when the provider changes...
    resp = await auth_client.put("/api/v1/scan-ai/settings", json={**body, "provider": "anthropic"})
    assert resp.json()["has_api_key"] is False
    # ...and "" clears it.
    await auth_client.put("/api/v1/scan-ai/settings", json={**body, "api_key": "k"})
    resp = await auth_client.put("/api/v1/scan-ai/settings", json={**body, "api_key": ""})
    assert resp.json()["has_api_key"] is False
    assert (await auth_client.get("/api/v1/backup/schedule")).json() == {"schedule": "weekly"}


@pytest.mark.asyncio
async def test_list_models_openai_compatible(auth_client, stub):
    resp = await auth_client.post(
        "/api/v1/scan-ai/models",
        json={"provider": "ollama", "base_url": f"{stub}/oai/v1/"},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"models": ["llama3.2", "qwen2.5"]}
    assert "authorization" not in {k.lower() for k in _Stub.requests[-1]["headers"]}

    # The stored key is used when none is given.
    await auth_client.put(
        "/api/v1/scan-ai/settings",
        json=_settings(provider="openai", base_url=f"{stub}/oai/v1", api_key="sk-1"),
    )
    resp = await auth_client.post(
        "/api/v1/scan-ai/models", json={"provider": "openai", "base_url": f"{stub}/oai/v1"}
    )
    assert resp.status_code == 200
    headers = {k.lower(): v for k, v in _Stub.requests[-1]["headers"].items()}
    assert headers["authorization"] == "Bearer sk-1"


@pytest.mark.asyncio
async def test_list_models_anthropic(auth_client, stub):
    resp = await auth_client.post(
        "/api/v1/scan-ai/models",
        json={"provider": "anthropic", "base_url": f"{stub}/ant", "api_key": "sk-ant-1"},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"models": ["claude-haiku-5-5", "claude-opus-5-5"]}
    headers = {k.lower(): v for k, v in _Stub.requests[-1]["headers"].items()}
    assert _anthropic_key(headers) == "sk-ant-1"


@pytest.mark.asyncio
async def test_provider_errors(auth_client, stub):
    _Stub.status = 401
    resp = await auth_client.post(
        "/api/v1/scan-ai/models", json={"provider": "ollama", "base_url": f"{stub}/oai/v1"}
    )
    assert resp.status_code == 502
    assert resp.json()["detail"] == "The provider rejected the API key"
    resp = await auth_client.post(
        "/api/v1/scan-ai/models",
        json={"provider": "anthropic", "base_url": f"{stub}/ant", "api_key": "x"},
    )
    assert resp.status_code == 502
    assert resp.json()["detail"] == "The provider rejected the API key"

    # Nothing listens on port 9 (discard).
    resp = await auth_client.post(
        "/api/v1/scan-ai/models", json={"provider": "ollama", "base_url": "http://127.0.0.1:9/v1"}
    )
    assert resp.status_code == 502
    assert resp.json()["detail"] == "Could not connect to the provider"


@pytest.mark.asyncio
async def test_extract_openai_compatible(auth_client, stub):
    resp = await auth_client.put(
        "/api/v1/scan-ai/settings",
        json=_settings(enabled=True, base_url=f"{stub}/oai/v1", model="qwen2.5"),
    )
    assert resp.status_code == 200, resp.text
    resp = await auth_client.post("/api/v1/scan-ai/extract", json={"text": "HbA1c 71 % 4.0-56"})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"provider": "ollama", "model": "qwen2.5", "record": EXPECTED}
    sent = _Stub.requests[-1]["body"]
    assert sent["model"] == "qwen2.5"
    assert sent["response_format"] == {"type": "json_object"}
    assert sent["temperature"] == 0
    assert [m["role"] for m in sent["messages"]] == ["system", "user"]
    assert "HbA1c 71 % 4.0-56" in sent["messages"][1]["content"]


@pytest.mark.asyncio
async def test_extract_anthropic(auth_client, stub):
    resp = await auth_client.put(
        "/api/v1/scan-ai/settings",
        json=_settings(
            enabled=True,
            provider="anthropic",
            base_url=f"{stub}/ant",
            model="claude-opus-5-5",
            api_key="sk-ant-2",
        ),
    )
    assert resp.status_code == 200, resp.text
    resp = await auth_client.post("/api/v1/scan-ai/extract", json={"text": "Tab Dolo 650 1-0-1"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["record"] == EXPECTED
    req = _Stub.requests[-1]
    headers = {k.lower(): v for k, v in req["headers"].items()}
    assert _anthropic_key(headers) == "sk-ant-2"
    assert "server-side-fallback-2026-07-01" in headers.get("anthropic-beta", "")
    body = req["body"]
    assert body["model"] == "claude-opus-5-5"
    assert body["fallbacks"] == "default"
    assert body["output_config"]["format"]["type"] == "json_schema"
    assert "temperature" not in body
    assert "Tab Dolo 650 1-0-1" in body["messages"][0]["content"]


@pytest.mark.asyncio
async def test_extract_bad_answer(auth_client, stub):
    await auth_client.put(
        "/api/v1/scan-ai/settings",
        json=_settings(enabled=True, base_url=f"{stub}/oai/v1", model="m"),
    )
    _Stub.status = 500
    resp = await auth_client.post("/api/v1/scan-ai/extract", json={"text": "x"})
    assert resp.status_code == 502
    assert resp.json()["detail"] == "The provider returned HTTP 500"


# A tiny base64 JPEG-looking payload: the backend checks only the shape.
PAGE = "/9j/4AAQSkZJRgABAQAAAQABAAD" + "A" * 40


@pytest.mark.asyncio
async def test_extract_page_images_openai_compatible(auth_client, stub):
    await auth_client.put(
        "/api/v1/scan-ai/settings",
        json=_settings(enabled=True, base_url=f"{stub}/oai/v1", model="llava"),
    )
    # Handwriting: OCR found nothing, the pages carry the record.
    resp = await auth_client.post(
        "/api/v1/scan-ai/extract", json={"text": "", "images": [PAGE, PAGE]}
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["record"] == EXPECTED
    content = _Stub.requests[-1]["body"]["messages"][1]["content"]
    assert content[0]["type"] == "text"
    assert "handwritten" in content[0]["text"]
    assert "English" in content[0]["text"]
    assert [c["image_url"]["url"] for c in content[1:]] == ["data:image/jpeg;base64," + PAGE] * 2


@pytest.mark.asyncio
async def test_extract_page_images_anthropic(auth_client, stub):
    await auth_client.put(
        "/api/v1/scan-ai/settings",
        json=_settings(
            enabled=True,
            provider="anthropic",
            base_url=f"{stub}/ant",
            model="claude-opus-5-5",
            api_key="sk-ant-2",
        ),
    )
    resp = await auth_client.post("/api/v1/scan-ai/extract", json={"text": "Rx", "images": [PAGE]})
    assert resp.status_code == 200, resp.text
    assert resp.json()["record"] == EXPECTED
    content = _Stub.requests[-1]["body"]["messages"][0]["content"]
    assert content[0] == {
        "type": "image",
        "source": {"type": "base64", "media_type": "image/jpeg", "data": PAGE},
    }
    assert content[1]["type"] == "text"
    assert "Rx" in content[1]["text"]
    assert "handwritten" in content[1]["text"]


@pytest.mark.asyncio
async def test_extract_input_checks(auth_client, stub):
    await auth_client.put(
        "/api/v1/scan-ai/settings",
        json=_settings(enabled=True, base_url=f"{stub}/oai/v1", model="m"),
    )
    resp = await auth_client.post("/api/v1/scan-ai/extract", json={"text": "  "})
    assert resp.status_code == 400
    assert resp.json()["detail"] == "Send the document text or page images"
    resp = await auth_client.post("/api/v1/scan-ai/extract", json={"images": ["iVBORw0KGgo="]})
    assert resp.status_code == 400
    assert resp.json()["detail"] == "Page images must be base64 JPEG"
    resp = await auth_client.post("/api/v1/scan-ai/extract", json={"images": [PAGE] * 7})
    assert resp.status_code == 422
