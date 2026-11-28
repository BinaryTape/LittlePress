"""A real HTTP provider that fails on purpose.

A local ``http.server`` answers in the OpenAI-compatible Chat Completions
format, so the production client makes real HTTP requests.
Each test scripts its answers and checks what a partner would read: ``error.code``,
``retryable``, ``retry_after_ms``, ``details[].code``, how many calls were sent
(``model_calls``), the usage recorded, and that no key, setting name or provider words
reach the partner.
"""

from __future__ import annotations

import asyncio
import json
import logging
import threading
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest
from pydantic import SecretStr

from littlepress_generation import (
    CommercialSurfaceGenerator,
    GenerationUsage,
    ReportGenerationEvent,
    ReportGenerationRequest,
    ReportGenerator,
)
from littlepress_generation.config import InferenceSettings
from littlepress_generation.providers import run_calls
from littlepress_generation.providers.model_client import ProviderRunResult
from littlepress_generation.providers.registry import build_surface_authoring_client
from littlepress_generation.report import workflow as report_workflow
from littlepress_generation.report.offline import offline_answer

KEY = "sk-test-FEATURE-7f3a"


@dataclass
class Reply:
    status: int = 200
    body: Any = None
    headers: dict[str, str] = field(default_factory=dict)
    #: Seconds to wait before answering.
    delay: float = 0.0
    #: Send this many SSE pieces of the answer, then drop the connection.
    cut_stream_after: int | None = None


class FakeProvider:
    """Answers each request with the next scripted ``Reply``; keeps every request path."""

    def __init__(self, replies: list[Reply]) -> None:
        self.replies = replies
        self.paths: list[str] = []
        provider_self = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args: Any) -> None:
                pass

            def do_POST(self) -> None:  # noqa: N802 - the http.server name
                self.rfile.read(int(self.headers.get("Content-Length", "0")))
                provider_self.paths.append(self.path)
                reply = provider_self.replies.pop(0)
                time.sleep(reply.delay)
                if reply.cut_stream_after is not None:
                    self._cut_stream(reply.cut_stream_after)
                    return
                raw = reply.body if isinstance(reply.body, str) else json.dumps(reply.body)
                payload = raw.encode("utf-8")
                self.send_response(reply.status)
                self.send_header("Content-Type", reply.headers.get("Content-Type", "application/json"))
                self.send_header("Content-Length", str(len(payload)))
                for name, value in reply.headers.items():
                    if name != "Content-Type":
                        self.send_header(name, value)
                self.end_headers()
                self.wfile.write(payload)

            def _cut_stream(self, pieces: int) -> None:
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Transfer-Encoding", "chunked")
                self.end_headers()
                for piece in _ANSWER_PIECES[:pieces]:
                    data = json.dumps({"choices": [{"index": 0, "delta": {"content": piece}}]})
                    chunk = f"data: {data}\n\n".encode("utf-8")
                    self.wfile.write(f"{len(chunk):x}\r\n".encode("ascii") + chunk + b"\r\n")
                self.wfile.flush()
                # No closing chunk: the connection drops mid-stream.
                self.close_connection = True

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.thread = threading.Thread(
            target=self.server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True
        )

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.server.server_address[1]}/v1"

    def settings(self, **update: Any) -> InferenceSettings:
        return InferenceSettings(  # type: ignore[call-arg]
            _env_file=None, base_url=self.base_url, api_key=SecretStr(KEY), model="fixture", **update
        )


@pytest.fixture
def provider() -> Iterator[Callable[..., FakeProvider]]:
    started: list[FakeProvider] = []

    def start(*replies: Reply) -> FakeProvider:
        fake = FakeProvider(list(replies))
        fake.thread.start()
        started.append(fake)
        return fake

    yield start
    for fake in started:
        fake.server.shutdown()
        fake.server.server_close()


@pytest.fixture(autouse=True)
def _quick_retries(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(run_calls, "RETRY_WAIT_DEFAULT_SECONDS", 0.01)
    monkeypatch.setattr(run_calls, "sleep", lambda _seconds: None)


def _request() -> ReportGenerationRequest:
    return ReportGenerationRequest.model_validate(
        {
            "contract_version": "1.0",
            "request_id": "report.daily.1",
            "question": "How did each channel do yesterday?",
            "locale": "en",
            "data": [
                {
                    "tool": "get_channel_metrics",
                    "arguments": {"date": "2026-10-11"},
                    "result": [
                        {"channel": "Search", "leads": 340},
                        {"channel": "Social", "leads": 210},
                    ],
                }
            ],
        }
    )


_ANSWER, _NOTE = offline_answer(_request().report_request())
_ANSWER_PIECES = [_ANSWER[start : start + 48] for start in range(0, len(_ANSWER), 48)]


def _answer() -> Reply:
    """A successful response that passes the Report checks."""
    return Reply(body={
        "choices": [{"index": 0, "message": {"content": _ANSWER}, "finish_reason": "stop"}],
        "usage": {"prompt_tokens": 1000, "completion_tokens": 200},
    })


def _report(
    settings: InferenceSettings, *, stream: bool = False
) -> tuple[list[ReportGenerationEvent], list[GenerationUsage]]:
    usage: list[GenerationUsage] = []
    generator = ReportGenerator(settings, usage_sink=usage.append)

    async def collect() -> list[ReportGenerationEvent]:
        return [
            event
            async for event in generator.generate(_request(), run_id="run.live.1", stream_sections=stream)
        ]

    return asyncio.run(collect()), usage


def _failure(events: list[ReportGenerationEvent]) -> dict[str, Any]:
    last = events[-1]
    assert last.event == "failed" and last.error is not None, [event.event for event in events]
    return last.error.model_dump(mode="json")


def test_a_passing_429_is_retried_once_and_both_calls_count(
    provider: Callable[..., FakeProvider]
) -> None:
    fake = provider(
        Reply(429, {"error": {"message": "Too many requests"}}, {"Retry-After": "0"}),
        _answer(),
    )
    events, usage = _report(fake.settings())

    assert events[-1].event == "completed"
    assert len(fake.paths) == 2
    assert [(u.model_calls, u.input_tokens, u.output_tokens) for u in usage] == [(2, 1000, 200)]


def test_a_429_asking_for_a_long_wait_fails_at_once_and_passes_the_wait_on(
    provider: Callable[..., FakeProvider],
) -> None:
    # Gemini writes the wait in its message, not in a header.
    body = {"error": {"code": 429, "message": "Quota exceeded. Please retry in 30.5s.", "status": "RESOURCE_EXHAUSTED"}}
    fake = provider(Reply(429, body))
    events, usage = _report(fake.settings())

    error = _failure(events)
    assert (error["code"], error["retryable"], error["retry_after_ms"]) == ("provider", True, 30_500)
    assert [detail["code"] for detail in error["details"]] == ["provider_rate_limited"]
    assert len(fake.paths) == 1
    assert [u.model_calls for u in usage] == [1]


def test_a_used_up_quota_is_not_retried(provider: Callable[..., FakeProvider]) -> None:
    body = {"error": {"message": "You exceeded your current quota.", "type": "insufficient_quota", "code": "insufficient_quota"}}
    fake = provider(Reply(429, body))
    events, _usage = _report(fake.settings())

    error = _failure(events)
    assert (error["code"], error["retryable"]) == ("provider", False)
    assert [detail["code"] for detail in error["details"]] == ["provider_quota_exhausted"]
    assert len(fake.paths) == 1


def test_a_lasting_503_is_retried_once_then_fails(provider: Callable[..., FakeProvider]) -> None:
    overloaded = Reply(503, {"error": {"message": "The model is overloaded."}})
    fake = provider(overloaded, overloaded)
    events, usage = _report(fake.settings())

    error = _failure(events)
    assert (error["code"], error["retryable"], error["details"]) == ("provider", True, [])
    assert len(fake.paths) == 2
    assert [(u.model_calls, u.output_tokens) for u in usage] == [(2, 0)]


def test_a_500_is_not_retried(provider: Callable[..., FakeProvider]) -> None:
    fake = provider(Reply(500, {"error": {"message": "internal"}}))
    events, _usage = _report(fake.settings())

    error = _failure(events)
    assert (error["code"], error["retryable"]) == ("provider", True)
    assert len(fake.paths) == 1


@pytest.mark.parametrize(
    "body",
    [
        {"error": {"code": 400, "message": "The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).", "status": "INVALID_ARGUMENT"}},
        {"error": {"message": "This model's maximum context length is 131072 tokens. However, you requested 200000 tokens.", "type": "invalid_request_error"}},
        {"error": {"message": "Your input exceeds the context window of this model.", "code": "context_length_exceeded"}},
    ],
)
def test_material_too_long_for_the_model(
    provider: Callable[..., FakeProvider], body: dict[str, Any]
) -> None:
    fake = provider(Reply(400, body))
    events, _usage = _report(fake.settings())

    error = _failure(events)
    assert (error["code"], error["retryable"]) == ("provider", False)
    assert [detail["code"] for detail in error["details"]] == ["input_too_long"]


@pytest.mark.parametrize("status", [400, 401, 403, 404])
def test_the_providers_refusal_of_our_settings(provider: Callable[..., FakeProvider], status: int) -> None:
    fake = provider(Reply(status, {"error": {"message": "Model Not Exist"}}))
    events, _usage = _report(fake.settings())

    error = _failure(events)
    assert (error["code"], error["retryable"]) == ("provider", False)
    assert [detail["code"] for detail in error["details"]] == ["provider_configuration"]
    assert len(fake.paths) == 1


def test_a_stream_cut_off_midway_fails_without_a_retry(provider: Callable[..., FakeProvider]) -> None:
    fake = provider(Reply(cut_stream_after=3))
    events, usage = _report(fake.settings(), stream=True)

    error = _failure(events)
    assert (error["code"], error["retryable"]) == ("provider", True)
    assert len(fake.paths) == 1, "output had arrived, so the call is not sent again"
    assert [u.model_calls for u in usage] == [1]


def test_a_provider_that_never_answers_times_out(
    provider: Callable[..., FakeProvider], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(report_workflow, "REPORT_MIN_TIMEOUT_SECONDS", 0.2)
    fake = provider(Reply(delay=1.0, body={}))
    events, usage = _report(fake.settings(timeout_seconds=0.2))

    error = _failure(events)
    assert (error["code"], error["retryable"]) == ("timeout", True)
    assert [u.model_calls for u in usage] == [1]


def test_no_key_setting_name_or_provider_words_reach_the_partner(
    provider: Callable[..., FakeProvider], caplog: pytest.LogCaptureFixture
) -> None:
    # A provider can echo the key back (OpenAI does, partly masked), and our own messages
    # used to name settings. The partner reads only our fixed sentences; the operator's log
    # keeps the provider's words without the key.
    echo = f"Incorrect API key provided: {KEY}. Set LITTLEPRESS_MODEL_API_KEY."
    replies = [
        Reply(401, {"error": {"message": echo}}),
        Reply(400, {"error": {"message": f"{echo} maximum context length"}}),
        Reply(429, {"error": {"message": echo}}, {"Retry-After": "60"}),
        Reply(500, {"error": {"message": echo}}),
    ]
    caplog.set_level(logging.WARNING, logger="littlepress.generation")
    for reply in replies:
        fake = provider(reply)
        events, _usage = _report(fake.settings())
        seen = json.dumps([event.model_dump(mode="json") for event in events])
        assert _failure(events)["code"] == "provider"
        for leak in (KEY, "LITTLEPRESS_", "Incorrect API key", "127.0.0.1"):
            assert leak not in seen
    assert KEY not in caplog.text
    assert "Incorrect API key provided: [key]" in caplog.text, "the operator still reads the reason"


def test_the_widget_reads_the_same_table(provider: Callable[..., FakeProvider]) -> None:
    request = _widget_request()
    limited = Reply(429, {"error": {"message": "slow down"}}, {"Retry-After": "2"})
    fake = provider(limited, limited)
    generator = CommercialSurfaceGenerator(fake.settings())

    async def collect() -> list[Any]:
        return [event async for event in generator.generate(request, run_id="run.widget.1")]

    last = asyncio.run(collect())[-1]
    assert last.event == "failed" and last.error is not None
    error = last.error.model_dump(mode="json")
    assert (error["code"], error["retryable"], error["retry_after_ms"]) == ("provider", True, 2_000)
    assert [detail["code"] for detail in error["details"]] == ["provider_rate_limited"]
    assert len(fake.paths) == 2


def _cut_answer() -> Reply:
    """An answer that stopped at the output ceiling two thirds of the way through."""
    cut = _ANSWER[: len(_ANSWER) * 2 // 3]
    body: dict[str, Any] = {
        "choices": [{"message": {"content": cut}, "finish_reason": "length"}],
        "usage": {"prompt_tokens": 1000, "completion_tokens": 32000},
    }
    return Reply(body=body)


def test_a_report_cut_at_the_ceiling_is_not_repaired(provider: Callable[..., FakeProvider]) -> None:
    # A repair would write as much again and hit the same ceiling, billing a second call.
    fake = provider(_cut_answer())
    events, usage = _report(fake.settings())

    error = _failure(events)
    assert (error["code"], error["retryable"]) == ("provider", False)
    assert [detail["code"] for detail in error["details"]] == ["output_limit_reached"]
    assert len(fake.paths) == 1
    assert [(u.model_calls, u.output_tokens) for u in usage] == [(1, 32000)]


def test_a_200_whose_body_is_not_json_is_a_failed_call(
    provider: Callable[..., FakeProvider]
) -> None:
    # A proxy's page, or a body cut short: the provider's trouble, not a bad answer. The
    # Widget generator reads any other ValueError as `validation`, so it shows the difference.
    fake = provider(Reply(body="<html>Bad gateway</html>"))
    generator = CommercialSurfaceGenerator(fake.settings())

    async def collect() -> list[Any]:
        return [event async for event in generator.generate(_widget_request(), run_id="run.widget.2")]

    last = asyncio.run(collect())[-1]
    assert last.event == "failed" and last.error is not None
    assert (last.error.code, last.error.retryable) == ("provider", True)


def _widget_request() -> Any:
    from littlepress_foundation.contracts import GenerateRequest

    return GenerateRequest.model_validate(
        {
            "contract_version": "1.0",
            "request_id": "request.widget.1",
            "question": "Show the ticket",
            "data": {"title": "Result"},
            "actions": {"allowed": [], "required": []},
            "locale": "en",
            "footprint": "medium",
            "state": "success",
            "chrome": {"frame": "card", "section_dividers": "subtle", "item_dividers": "inset"},
            "render_target": {
                "protocol": "a2ui",
                "protocol_version": "1.0",
                "catalog": {
                    "id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
                    "version": "1.0.0",
                },
                "capabilities": [],
            },
        }
    )


@pytest.mark.parametrize("stream", [False, True], ids=["plain", "streamed"])
@pytest.mark.parametrize("product", ["report", "widget"])
@pytest.mark.parametrize(
    "choices",
    [
        pytest.param([], id="missing-choices"),
        pytest.param([None], id="invalid-choice"),
        pytest.param([{"finish_reason": "stop"}], id="missing-content"),
        pytest.param(
            [{"finish_reason": "stop", "message": {"content": "  "}, "delta": {"content": "  "}}],
            id="blank-content",
        ),
        pytest.param([{"finish_reason": "length", "message": {"content": ""}}], id="output-limit"),
    ],
)
def test_a_200_without_visible_text_is_a_provider_failure_with_usage(
    provider: Callable[..., FakeProvider], choices: list[Any], product: str, stream: bool,
) -> None:
    truncated = any(isinstance(choice, dict) and choice.get("finish_reason") == "length"
                    for choice in choices)
    body = {"choices": choices, "usage": _STREAM_USAGE}
    if stream:
        reply = Reply(
            body=f"data: {json.dumps(body)}\n\ndata: [DONE]\n\n",
            headers={"Content-Type": "text/event-stream"},
        )
    else:
        reply = Reply(body=body)
    fake = provider(reply)
    if product == "report":
        events, usage = _report(fake.settings(), stream=stream)
    else:
        usage = []
        generator = CommercialSurfaceGenerator(fake.settings(), usage_sink=usage.append)

        async def collect() -> list[Any]:
            return [event async for event in generator.generate(
                _widget_request(), run_id="run.empty.widget", stream_sections=stream
            )]

        events = asyncio.run(collect())

    failure = events[-1]
    assert failure.event == "failed" and failure.error is not None
    assert (failure.error.code, failure.error.retryable, failure.error.message) == (
        "provider", not truncated,
        "The model reached its output limit before it finished. Send less material." if truncated
        else "The call to the model provider failed. Try again with a new request_id."
    )
    assert [detail.code for detail in failure.error.details] == (
        ["output_limit_reached"] if truncated else []
    )
    assert len(fake.paths) == 1, "no automatic retry or paid repair for an empty provider response"
    assert [(u.model_calls, u.input_tokens, u.output_tokens, u.reasoning_tokens) for u in usage] == [
        # A failed Widget run now counts its calls too (from the run's call record).
        (1, 100, 20, 3)
    ]


_STREAM_USAGE = {
    "prompt_tokens": 100,
    "completion_tokens": 20,
    "completion_tokens_details": {"reasoning_tokens": 3},
}


def _chat_ceiling_with_usage_trailer(text: str) -> Reply:
    chunks = [
        {"choices": [{"finish_reason": "length", "delta": {"content": text}}]},
        {"choices": [], "usage": _STREAM_USAGE},
    ]
    return Reply(
        body="".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks) + "data: [DONE]\n\n",
        headers={"Content-Type": "text/event-stream"},
    )


@pytest.mark.parametrize("text", ["", "<report"], ids=["empty", "partial-text"])
def test_chat_usage_trailer_preserves_the_streams_output_limit(
    provider: Callable[..., FakeProvider], text: str,
) -> None:
    fake = provider(_chat_ceiling_with_usage_trailer(text))
    client = build_surface_authoring_client(fake.settings())
    items = list(client.stream_text("developer", "user"))  # type: ignore[attr-defined]
    runs = [item for item in items if isinstance(item, ProviderRunResult)]
    assert len(runs) == 1
    run = runs[0]
    assert run.output_truncated
    assert run.raw_text == text
    assert [warning.code for warning in run.warnings] == ["provider_finish_reason"]
    assert (run.usage.input_tokens, run.usage.output_tokens, run.usage.reasoning_tokens) == (100, 20, 3)
    assert len(fake.paths) == 1


@pytest.mark.parametrize(
    ("product", "text"), [("report", ""), ("report", "<report"), ("widget", "")],
    ids=["report-empty", "report-partial-text", "widget-empty"],
)
def test_chat_usage_trailer_keeps_the_generators_output_limit_failure(
    provider: Callable[..., FakeProvider], product: str, text: str,
) -> None:
    fake = provider(_chat_ceiling_with_usage_trailer(text))
    if product == "report":
        events, usage = _report(fake.settings(), stream=True)
    else:
        usage = []
        generator = CommercialSurfaceGenerator(fake.settings(), usage_sink=usage.append)

        async def collect() -> list[Any]:
            return [event async for event in generator.generate(
                _widget_request(), run_id="run.chat.trailer", stream_sections=True
            )]

        events = asyncio.run(collect())
    failure = events[-1]
    assert failure.event == "failed" and failure.error is not None
    assert (failure.error.code, failure.error.retryable) == ("provider", False)
    assert [detail.code for detail in failure.error.details] == ["output_limit_reached"]
    assert [(u.input_tokens, u.output_tokens, u.reasoning_tokens) for u in usage] == [(100, 20, 3)]
    assert len(fake.paths) == 1, "a usage trailer cannot turn truncation into a paid repair"
