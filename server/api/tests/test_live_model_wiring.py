"""The deployment's model reaches the API (generation/README.md).

Three ways to start: nothing configured (offline only, `engine=live` is a 501), half
configured (refuses to start), and fully configured against a local fake of Chat Completions
API. Nothing here spends money: the fake answers on 127.0.0.1.
"""

from __future__ import annotations

import json
import threading
from collections import Counter
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr, ValidationError

from littlepress_api import main
from littlepress_api.core.config import Settings
from littlepress_generation import InferenceSettings

TOKEN = "test-project-token-0001"
KEY = "sk-test-FEATURE-91c2"
CATALOG_ID = "https://littlepress.ai/catalogs/base"

# A report a model could write for `_body()`: it passes every check.
ANSWER = """<ui-surface title="Channels on 2026-10-11">
<ui-column gap="sm">
<ui-title id="answer" value="Answer" role="title" />
<ui-text value="Search brought 340 leads and Social 210." />
</ui-column>
<ui-column gap="sm">
<ui-title id="channels" value="Channels" role="title" />
<ui-comparison source="{$/0/result/channels}" label-path="channel">
<data-field path="leads" label="Leads" />
</ui-comparison>
</ui-column>
</ui-surface>"""


def _body() -> dict[str, Any]:
    return {
        "contract_version": "1.0",
        "request_id": "report.daily.1",
        "question": "How did each channel do yesterday?",
        "locale": "en",
        "data": [
            {
                "tool": "get_channel_metrics",
                "arguments": {"date": "2026-10-11"},
                "result": {
                    "channels": [
                        {"channel": "Search", "leads": 340},
                        {"channel": "Social", "leads": 210},
                    ]
                },
            }
        ],
    }


class FakeChatCompletions:
    """Answers Chat Completions with each scripted (status, body, headers) in turn."""

    def __init__(
        self,
        replies: list[tuple[int, dict[str, Any], dict[str, str]]],
        *,
        replies_by_model: dict[str, list[tuple[int, dict[str, Any], dict[str, str]]]]
        | None = None,
    ) -> None:
        self.replies = replies
        self.replies_by_model = replies_by_model
        self.paths: list[str] = []
        self.models: list[str] = []
        #: Each request body, in order, so a test can read the prompt the model was sent.
        self.bodies: list[dict[str, Any]] = []
        self.lock = threading.Lock()
        #: When set by a test, each reply waits for it (to cancel a run while a call is out).
        self.gate: threading.Event | None = None
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args: Any) -> None:
                pass

            def do_POST(self) -> None:  # noqa: N802 - the http.server name
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))))
                model = body["model"]
                with fake.lock:
                    fake.paths.append(self.path)
                    fake.models.append(model)
                    fake.bodies.append(body)
                if fake.gate is not None:
                    fake.gate.wait(10)
                with fake.lock:
                    replies = (
                        fake.replies_by_model[model]
                        if fake.replies_by_model is not None
                        else fake.replies
                    )
                    status, reply, headers = replies.pop(0)
                if body.get("stream") and status == 200:
                    # A streamed call gets the same reply as OpenAI-style chunks.
                    content = reply["choices"][0]["message"]["content"]
                    chunks = [
                        {"choices": [{"index": 0, "delta": {"content": content[at : at + 24]}}]}
                        for at in range(0, len(content), 24)
                    ]
                    chunks.append(
                        {
                            "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                            "usage": reply.get("usage", {}),
                        }
                    )
                    stream = "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks)
                    stream += "data: [DONE]\n\n"
                    encoded = stream.encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.send_header("Content-Length", str(len(encoded)))
                    self.end_headers()
                    self.wfile.write(encoded)
                    return
                body = reply
                payload = json.dumps(body).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                for name, value in headers.items():
                    self.send_header(name, value)
                self.end_headers()
                self.wfile.write(payload)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(
            target=self.server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True
        ).start()

    def inference(self) -> InferenceSettings:
        return InferenceSettings(  # type: ignore[call-arg]
            _env_file=None,
            api_key=SecretStr(KEY),
            base_url=f"http://127.0.0.1:{self.server.server_address[1]}/v1",
            model="widget-fast",
            report_model="report-accurate",
            reasoning_effort="low",
        )


def _answered() -> tuple[int, dict[str, Any], dict[str, str]]:
    return (
        200,
        {
            "choices": [{"message": {"content": ANSWER}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 1200, "completion_tokens": 300},
        },
        {},
    )


@pytest.fixture
def chat() -> Iterator[list[FakeChatCompletions]]:
    started: list[FakeChatCompletions] = []
    yield started
    for fake in started:
        fake.server.shutdown()
        fake.server.server_close()


def _start(started: list[FakeChatCompletions], *replies: tuple[int, dict[str, Any], dict[str, str]]) -> FakeChatCompletions:
    fake = FakeChatCompletions(list(replies))
    started.append(fake)
    return fake


def _start_by_model(
    started: list[FakeChatCompletions],
    replies: dict[str, list[tuple[int, dict[str, Any], dict[str, str]]]],
) -> FakeChatCompletions:
    fake = FakeChatCompletions([], replies_by_model=replies)
    started.append(fake)
    return fake


def _settings() -> Settings:
    return Settings(
        token=TOKEN
    )


def _headers(key: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {TOKEN}", "Idempotency-Key": key}


def test_health_names_the_models_and_never_the_key(
    chat: list[FakeChatCompletions]
) -> None:
    fake = _start(chat)
    with TestClient(main.create_app(_settings(), inference=fake.inference())) as client:
        response = client.get("/health")
    body = response.json()
    assert body["model_count"] == 2
    assert body["defaults"] == {
        "widget": "widget-fast",
        "report": "report-accurate",
    }
    assert KEY not in response.text and "127.0.0.1" not in response.text
    assert fake.paths == [], "health calls no model"


def test_a_live_report_calls_the_configured_model_and_counts_the_call(
    chat: list[FakeChatCompletions],
) -> None:
    fake = _start(chat, _answered())
    with TestClient(main.create_app(_settings(), inference=fake.inference())) as client:
        response = client.post("/v1/report-generations", json=_body(), headers=_headers("live-1"))
        stored = client.get(f"/v1/report-generations/{response.json()['run_id']}", headers=_headers("x"))

    assert response.status_code == 200, response.text
    result = response.json()
    assert result["status"] == "completed", result
    assert fake.paths == ["/v1/chat/completions"]
    assert fake.models == ["report-accurate"]
    for usage in (result["usage"], stored.json()["usage"]):
        assert (usage["provider"], usage["model"], usage["model_calls"]) == ("chat_completions", "report-accurate", 1)
        assert (usage["input_tokens"], usage["output_tokens"]) == (1200, 300)


def test_an_explicit_report_model_is_not_replaced_by_the_report_default(
    chat: list[FakeChatCompletions],
) -> None:
    fake = _start(chat, _answered())
    body = {**_body(), "model": "widget-fast"}
    with TestClient(main.create_app(_settings(), inference=fake.inference())) as client:
        response = client.post(
            "/v1/report-generations", json=body, headers=_headers("explicit-report-model")
        )

    assert response.status_code == 200, response.text
    assert response.json()["status"] == "completed"
    assert response.json()["usage"]["model"] == "widget-fast"
    assert fake.paths == ["/v1/chat/completions"]
    assert fake.models == ["widget-fast"]


def test_concurrent_runs_keep_their_model_through_retry_and_repair(
    chat: list[FakeChatCompletions],
) -> None:
    fast_path = "widget-fast"
    accurate_path = "report-accurate"
    overloaded: tuple[int, dict[str, Any], dict[str, str]] = (
        503,
        {"error": {"message": "The model is overloaded."}},
        {},
    )
    malformed: tuple[int, dict[str, Any], dict[str, str]] = (
        200,
        {
            "choices": [{"message": {"content": "not a report"}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 50, "completion_tokens": 5},
        },
        {},
    )
    fake = _start_by_model(
        chat,
        {
            fast_path: [overloaded, _answered()],
            accurate_path: [malformed, _answered()],
        },
    )

    with TestClient(main.create_app(_settings(), inference=fake.inference())) as client:
        def submit(model: str, key: str) -> dict[str, Any]:
            response = client.post(
                "/v1/report-generations",
                json={**_body(), "request_id": f"report.{key}", "model": model},
                headers=_headers(key),
            )
            assert response.status_code == 200, response.text
            return cast(dict[str, Any], response.json())

        with ThreadPoolExecutor(max_workers=2) as workers:
            fast = workers.submit(submit, "widget-fast", "retry-model")
            accurate = workers.submit(submit, "report-accurate", "repair-model")
            results = [fast.result(), accurate.result()]

    assert Counter(fake.models) == Counter({fast_path: 2, accurate_path: 2})
    assert [result["status"] for result in results] == ["completed", "completed"]
    assert [result["usage"]["model"] for result in results] == [
        "widget-fast",
        "report-accurate",
    ]
    assert [result["usage"]["model_calls"] for result in results] == [2, 2]


def test_a_provider_failure_reads_as_the_table_says_without_the_key(
    chat: list[FakeChatCompletions],
) -> None:
    echo = f"Rate limited for key {KEY}. Set LITTLEPRESS_MODEL_API_KEY."
    fake = _start(chat, (429, {"error": {"message": echo}}, {"Retry-After": "30"}))
    with TestClient(main.create_app(_settings(), inference=fake.inference())) as client:
        response = client.post("/v1/report-generations", json=_body(), headers=_headers("live-2"))

    result = response.json()
    assert result["status"] == "failed"
    error = result["error"]
    assert (error["code"], error["retryable"], error["retry_after_ms"]) == ("provider", True, 30_000)
    assert [detail["code"] for detail in error["details"]] == ["provider_rate_limited"]
    assert result["usage"]["model_calls"] == 1, "a 30-second wait is too long to retry"
    for leak in (KEY, "LITTLEPRESS_", "Rate limited for key", "127.0.0.1"):
        assert leak not in response.text


def test_offline_never_reaches_the_configured_model(
    chat: list[FakeChatCompletions]
) -> None:
    fake = _start(chat)  # no replies scripted: any call would fail the test's server
    with TestClient(main.create_app(_settings(), inference=fake.inference())) as client:
        widget = client.post(
            "/v1/widget-generations?engine=offline",
            json=_widget_body(),
            headers=_headers("offline-widget"),
        )
        report = client.post(
            "/v1/report-generations?engine=offline", json=_body(), headers=_headers("offline-report")
        )

    assert fake.paths == []
    for response in (widget, report):
        assert response.json()["status"] == "completed", response.text
        usage = response.json()["usage"]
        assert (usage["provider"], usage["model"], usage["model_calls"]) == (None, None, 0)


def test_widget_live_without_a_model_is_refused_too() -> None:
    with TestClient(main.create_app(_settings())) as client:
        response = client.post(
            "/v1/widget-generations", json=_widget_body(), headers=_headers("widget-live")
        )
    assert response.status_code == 501
    assert [detail["code"] for detail in response.json()["error"]["details"]] == [
        "engine_not_configured"
    ]


def test_a_missing_endpoint_refuses_to_start(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LITTLEPRESS_MODEL", "fixture")
    monkeypatch.delenv("LITTLEPRESS_MODEL_BASE_URL", raising=False)
    with pytest.raises(ValidationError, match="LITTLEPRESS_MODEL_BASE_URL"):
        main.create_app(_settings())


def test_the_api_settings_read_the_secrets_directory(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    (tmp_path / "LITTLEPRESS_CLOUD_REPORT_SYNC_WAIT_SECONDS").write_text("120\n", encoding="utf-8")
    monkeypatch.delenv("LITTLEPRESS_CLOUD_REPORT_SYNC_WAIT_SECONDS", raising=False)
    monkeypatch.setenv("LITTLEPRESS_SECRETS_DIR", str(tmp_path))
    assert Settings().report_sync_wait_seconds == 120.0


def _widget_body() -> dict[str, Any]:
    from test_partner_api_doc_example import _documented_request

    body: dict[str, Any] = _documented_request()
    return body


def test_a_refusal_at_startup_does_not_print_the_token(monkeypatch: pytest.MonkeyPatch) -> None:
    # Too short to trust, so refused at startup; the error must not carry the value.
    token = "lp_FEATURE_7x"
    monkeypatch.setenv("LITTLEPRESS_TOKEN", token)
    with pytest.raises(ValidationError) as raised:
        Settings()
    assert token not in str(raised.value)
