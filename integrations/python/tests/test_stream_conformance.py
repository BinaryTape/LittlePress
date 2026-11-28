"""Shared generation-stream conformance tests for Python SDK (Widget and Report)."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Iterable
import json
from pathlib import Path
from typing import Any

import httpx
import pytest

from littlepress_foundation.contracts import GenerateRequest
from littlepress_integrations.cloud import (
    CloudGenerator,
    CloudHttpError,
    HttpRequest,
    HttpResponse,
)
from littlepress_integrations.report import (
    CloudReportClient,
    ReportFailed,
    ReportGenerationRequest,
    ReportReady,
    report_outcome,
)


REPO_ROOT = Path(__file__).resolve().parents[3]
FIXTURE_PATH = REPO_ROOT / "server/contracts/fixtures/generation-stream-conformance.json"
FIXTURE: dict[str, Any] = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
CONSUMER = "python_sdk"


class _RecordedResponse:
    def __init__(
        self,
        body: bytes,
        *,
        status_code: int,
        content_type: str,
        splits: Iterable[int] = (),
    ) -> None:
        self.status_code = status_code
        self.headers = {"Content-Type": content_type}
        self._body = body
        self._splits = tuple(splits)
        self.closed = False

    async def aiter_bytes(self) -> AsyncIterator[bytes]:
        boundaries = [b for b in (*self._splits, len(self._body)) if 0 < b <= len(self._body)]
        offset = 0
        for boundary in boundaries:
            if boundary > offset:
                yield self._body[offset:boundary]
                offset = boundary
        if offset < len(self._body):
            yield self._body[offset:]

    async def aclose(self) -> None:
        self.closed = True


class _ScriptedTransport:
    def __init__(self, handler: Any) -> None:
        self._handler = handler
        self.requests: list[HttpRequest] = []

    async def send(self, request: HttpRequest) -> HttpResponse:
        self.requests.append(request)
        return self._handler(request, len(self.requests) - 1)


def _response_from_record(
    record: dict[str, Any], *, splits: Iterable[int] = ()
) -> _RecordedResponse:
    return _RecordedResponse(
        record["body"].encode("utf-8"),
        status_code=record["status"],
        content_type=record["content_type"],
        splits=splits,
    )


async def _collect(iterator: AsyncIterator[Any]) -> list[Any]:
    return [item async for item in iterator]


def test_widget_normal_and_keepalive_streams_from_shared_fixture() -> None:
    for case_name in ("widget_normal", "widget_partial", "widget_keepalive_and_empty_fields"):
        case = FIXTURE["streams"][case_name]
        assert CONSUMER not in case["exceptions"]
        splits = (1, 7, 19, 41, 113) if case_name == "widget_keepalive_and_empty_fields" else ()
        partial_ui = case_name == "widget_partial"

        def handler(
            req: HttpRequest,
            idx: int,
            c: dict[str, Any] = case,
            sp: tuple[int, ...] = splits,
            want_partial: bool = partial_ui,
        ) -> HttpResponse:
            if idx == 0:
                assert req.method == "POST"
                assert req.headers["Idempotency-Key"] == c["expect"]["request_id"]
                assert req.headers["Prefer"] == "respond-async"
                if want_partial:
                    assert "partial_ui=true" in req.url
                return _response_from_record(c["create_response"])
            assert req.method == "GET"
            assert req.headers["Accept"] == "text/event-stream"
            return _response_from_record(c["stream_response"], splits=sp)

        transport = _ScriptedTransport(handler)
        generator = CloudGenerator(
            base_url="https://cloud.example.test",
            api_token="test-token",
            transport=transport,
            partial_ui=partial_ui,
            max_reconnects=0,
        )
        request = GenerateRequest.model_validate(case["request"])
        events = asyncio.run(_collect(generator.generate(request)))

        assert [e.event for e in events] == case["expect"]["event_names"], case_name
        assert [e.sequence for e in events] == case["expect"]["sequences"], case_name
        assert events[-1].request_id == case["expect"]["request_id"]
        assert events[-1].run_id == case["expect"]["run_id"]
        assert events[-1].artifact is not None
        assert events[-1].artifact.artifact_id == case["expect"]["artifact_id"]
        if partial_ui:
            streaming = [
                e
                for e in events
                if e.event == "progress" and e.stage == "streaming" and e.artifact is not None
            ]
            assert len(streaming) == case["expect"]["streaming_artifact_count"]


def test_report_normal_stream_from_shared_fixture() -> None:
    case = FIXTURE["streams"]["report_normal"]
    assert CONSUMER not in case["exceptions"]

    def handler(req: HttpRequest, idx: int) -> HttpResponse:
        if idx == 0:
            assert req.method == "POST"
            assert "partial_ui=true" in req.url
            assert req.headers["Idempotency-Key"] == case["expect"]["request_id"]
            return _response_from_record(case["create_response"])
        assert req.method == "GET"
        return _response_from_record(case["stream_response"])

    transport = _ScriptedTransport(handler)
    client = CloudReportClient(
        base_url="https://cloud.example.test",
        api_token="test-token",
        transport=transport,
        max_reconnects=0,
    )
    request = ReportGenerationRequest.model_validate(case["request"])
    events = asyncio.run(_collect(client.stream(request, partial_ui=True)))

    assert [e.event for e in events] == case["expect"]["event_names"]
    assert [e.sequence for e in events] == case["expect"]["sequences"]
    outcome = report_outcome(events[-1])
    assert isinstance(outcome, ReportReady)
    assert outcome.report["report_id"] == case["expect"]["report_id"]
    assert outcome.report["title"] == case["expect"]["report_title"]
    assert outcome.answer


def test_widget_and_report_resume_with_last_event_id() -> None:
    # Widget resume
    w_case = FIXTURE["streams"]["widget_resume_last_event_id"]
    assert CONSUMER not in w_case["exceptions"]

    def w_handler(req: HttpRequest, idx: int) -> HttpResponse:
        if idx == 0:
            return _response_from_record(w_case["create_response"])
        if idx == 1:
            assert "Last-Event-ID" not in req.headers
            return _response_from_record(w_case["first_attempt_response"])
        assert req.headers["Last-Event-ID"] == w_case["resume_header"]["Last-Event-ID"]
        return _response_from_record(w_case["resume_response"])

    w_transport = _ScriptedTransport(w_handler)
    w_gen = CloudGenerator(
        base_url="https://cloud.example.test",
        api_token="test-token",
        transport=w_transport,
        max_reconnects=2,
    )
    w_events = asyncio.run(
        _collect(w_gen.generate(GenerateRequest.model_validate(w_case["request"])))
    )
    assert [e.event for e in w_events] == w_case["expect"]["event_names"]
    assert [e.sequence for e in w_events] == w_case["expect"]["sequences"]
    assert len(w_transport.requests) == 3

    # Report resume
    r_case = FIXTURE["streams"]["report_resume_last_event_id"]
    assert CONSUMER not in r_case["exceptions"]

    def r_handler(req: HttpRequest, idx: int) -> HttpResponse:
        if idx == 0:
            return _response_from_record(r_case["create_response"])
        if idx == 1:
            assert "Last-Event-ID" not in req.headers
            return _response_from_record(r_case["first_attempt_response"])
        assert req.headers["Last-Event-ID"] == r_case["resume_header"]["Last-Event-ID"]
        return _response_from_record(r_case["resume_response"])

    r_transport = _ScriptedTransport(r_handler)
    r_client = CloudReportClient(
        base_url="https://cloud.example.test",
        api_token="test-token",
        transport=r_transport,
        max_reconnects=2,
    )
    r_events = asyncio.run(
        _collect(
            r_client.stream(
                ReportGenerationRequest.model_validate(r_case["request"]), partial_ui=True
            )
        )
    )
    assert [e.event for e in r_events] == r_case["expect"]["event_names"]
    assert [e.sequence for e in r_events] == r_case["expect"]["sequences"]
    assert len(r_transport.requests) == 3


def test_cancelled_streams_and_early_exit_cancel_requests() -> None:
    # 1. Server-emitted cancelled terminal event for Widget and Report
    for case_name in ("widget_cancelled", "report_cancelled"):
        case = FIXTURE["streams"][case_name]
        assert CONSUMER not in case["exceptions"]

        def handler(req: HttpRequest, idx: int, c: dict[str, Any] = case) -> HttpResponse:
            if idx == 0:
                return _response_from_record(c["create_response"])
            return _response_from_record(c["stream_response"])

        transport = _ScriptedTransport(handler)
        if case["product"] == "widget":
            gen = CloudGenerator(
                base_url="https://cloud.example.test", api_token="t", transport=transport
            )
            events = asyncio.run(
                _collect(gen.generate(GenerateRequest.model_validate(case["request"])))
            )
            assert [e.event for e in events] == case["expect"]["event_names"]
            assert events[-1].detail == case["expect"]["detail"]
        else:
            client = CloudReportClient(
                base_url="https://cloud.example.test", api_token="t", transport=transport
            )
            outcome = asyncio.run(
                client.generate(ReportGenerationRequest.model_validate(case["request"]))
            )
            assert isinstance(outcome, ReportFailed)
            assert outcome.cancelled is True
            assert outcome.error is None
        # Terminal cancelled event received -> no follow-up POST /cancel needed.
        assert len(transport.requests) == 2

    # 2. Early caller stop triggers POST {status_url}/cancel
    w_case = FIXTURE["streams"]["widget_cancelled"]
    cancel_calls: list[HttpRequest] = []

    def early_stop_handler(req: HttpRequest, idx: int) -> HttpResponse:
        if idx == 0:
            return _response_from_record(w_case["create_response"])
        if req.url.endswith("/cancel"):
            cancel_calls.append(req)
            return _response_from_record(w_case["cancel_response"])
        return _response_from_record(w_case["stream_response"])

    transport = _ScriptedTransport(early_stop_handler)
    gen = CloudGenerator(base_url="https://cloud.example.test", api_token="t", transport=transport)

    async def stop_after_first() -> str:
        stream = gen.generate(GenerateRequest.model_validate(w_case["request"]))
        try:
            async for event in stream:
                return event.event
        finally:
            await stream.aclose()  # type: ignore[attr-defined]
        raise AssertionError("expected started event")

    assert asyncio.run(stop_after_first()) == "started"
    assert len(cancel_calls) == 1
    assert cancel_calls[0].method == "POST"
    assert cancel_calls[0].url.endswith(
        f"/v1/widget-generations/{w_case['expect']['run_id']}/cancel"
    )


def test_idempotency_replay_retries_post_create_with_same_key() -> None:
    case = FIXTURE["streams"]["widget_idempotency_replay"]
    assert CONSUMER not in case["exceptions"]
    post_keys: list[str] = []

    def handler(req: HttpRequest, idx: int) -> HttpResponse:
        if req.method == "POST":
            post_keys.append(req.headers["Idempotency-Key"])
            if len(post_keys) == 1:
                raise httpx.RemoteProtocolError("connection reset after create arrived")
            return _response_from_record(case["replay_create_response"])
        return _response_from_record(case["stream_response"])

    transport = _ScriptedTransport(handler)
    gen = CloudGenerator(
        base_url="https://cloud.example.test",
        api_token="test-token",
        transport=transport,
        max_reconnects=2,
    )
    events = asyncio.run(_collect(gen.generate(GenerateRequest.model_validate(case["request"]))))

    assert post_keys == [case["idempotency_key"], case["idempotency_key"]]
    assert events[-1].event == case["expect"]["terminal_event"]
    assert events[-1].run_id == case["expect"]["run_id"]


@pytest.mark.parametrize(
    "case_name",
    [
        "unauthorized_401",
        "idempotency_conflict_409",
        "missing_material_422",
        "engine_not_configured_501",
    ],
)
def test_http_error_refusals_preserve_status_and_error_contract(case_name: str) -> None:
    case = FIXTURE["http_errors"][case_name]
    expect = case["expect"]
    # For 422 missing_material, Python SDK validates locally before HTTP; send a valid request
    # so the recorded server 422 response body is parsed by _http_error without altering the response.
    outbound = (
        FIXTURE["streams"]["widget_normal"]["request"]
        if case_name == "missing_material_422"
        else case["request"]
    )
    if case_name == "missing_material_422":
        assert CONSUMER in case["exceptions"]
    else:
        assert CONSUMER not in case["exceptions"]

    transport = _ScriptedTransport(lambda _req, _idx: _response_from_record(case["response"]))
    gen = CloudGenerator(
        base_url="https://cloud.example.test",
        api_token="test-token",
        transport=transport,
        max_reconnects=2,
    )
    with pytest.raises(CloudHttpError) as exc_info:
        asyncio.run(_collect(gen.generate(GenerateRequest.model_validate(outbound))))

    err = exc_info.value
    assert err.status == expect["status"]
    assert err.error is not None
    assert err.error.code == expect["error_code"]
    assert err.error.retryable is expect["retryable"]
    assert err.error.details[0].code == expect["detail_code"]
    assert err.error.details[0].path == expect["detail_path"]
    # Non-retryable HTTP errors (including 501) must never retry.
    assert len(transport.requests) == 1
