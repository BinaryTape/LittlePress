#!/usr/bin/env python3
"""Record real generation-service HTTP and SSE responses as shared conformance fixtures.

Every wire payload in `server/contracts/fixtures/generation-stream-conformance.json` is
captured from `littlepress_api.main.create_app` (using the real offline engine wherever
possible, and thin wrappers only to trigger a real `: keep-alive` wait or cooperative
cancellation), then validated against the live OpenAPI `x-sse-data-schema` definitions.

Run from `server/api`:
    uv run --directory server/api python ../scripts/record-generation-stream-fixtures.py
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
import json
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator

from littlepress_foundation.contracts import GenerateRequest, GenerationEvent
from littlepress_generation import (
    CancellationSignal,
    InferenceSettings,
    ReportGenerationEvent,
    ReportGenerationRequest,
    offline_report_generator,
    offline_surface_generator,
)

from littlepress_api.runs import routes as runs_route
from littlepress_api.core.config import Settings
from littlepress_api.main import create_app


REPO_ROOT = Path(__file__).resolve().parents[2]
OUTPUT_PATH = REPO_ROOT / "server/contracts/fixtures/generation-stream-conformance.json"
TOKEN = "fixture-recorder-token-0001"
ATLAS_CATALOG_ID = "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json"
ATLAS_CATALOG_VERSION = "1.0.0"

CONSUMERS = (
    "python_sdk",
    "typescript_sdk",
    "studio_web",
    "ios_studio",
    "android_studio",
)


def _widget_request(
    request_id: str,
    *,
    question: str = "Summarize the current service health.",
    include_material: bool = True,
) -> dict[str, Any]:
    body: dict[str, Any] = {
        "contract_version": "1.0",
        "request_id": request_id,
        "question": question,
        "actions": {"allowed": [], "required": []},
        "locale": "en",
        "footprint": "narrow",
        "state": "success",
        "chrome": {
            "frame": "card",
            "section_dividers": "subtle",
            "item_dividers": "inset",
        },
        "render_target": {
            "protocol": "a2ui",
            "protocol_version": "1.0",
            "catalog": {"id": ATLAS_CATALOG_ID, "version": ATLAS_CATALOG_VERSION},
            "capabilities": [],
        },
    }
    if include_material:
        body["answer"] = "All regions are healthy. API p95 latency is 128 ms with 99.98% uptime."
        body["data"] = {
            "status": "healthy",
            "p95_ms": 128,
            "uptime_pct": 99.98,
        }
    return body


def _report_request(
    request_id: str,
    *,
    question: str = "How did each channel perform yesterday?",
    include_material: bool = True,
) -> dict[str, Any]:
    body: dict[str, Any] = {
        "contract_version": "1.0",
        "request_id": request_id,
        "question": question,
        "locale": "en",
    }
    if include_material:
        body["data"] = [
            {
                "tool": "get_channel_metrics",
                "arguments": {"date": "2026-10-11"},
                "result": {
                    "channels": [
                        {"channel": "Search", "spend": 12000, "leads": 340},
                        {"channel": "Social", "spend": 8000, "leads": 210},
                    ]
                },
            },
            {
                "tool": "get_campaigns",
                "arguments": {"date": "2026-10-11"},
                "result": [
                    {"id": "c-autumn", "name": "Autumn launch", "conversions": 120}
                ],
            },
        ]
    return body


def _headers(
    key: str,
    *,
    token: str | None = TOKEN,
    prefer: str | None = "respond-async",
    accept: str | None = "application/json",
) -> dict[str, str]:
    headers: dict[str, str] = {"Idempotency-Key": key}
    if token is not None:
        headers["Authorization"] = f"Bearer {token}"
    if prefer is not None:
        headers["Prefer"] = prefer
    if accept is not None:
        headers["Accept"] = accept
    return headers


def _parse_sse_events(raw_sse: str) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    data_lines: list[str] = []
    for line in raw_sse.replace("\r\n", "\n").split("\n"):
        if line == "":
            if data_lines:
                events.append(json.loads("\n".join(data_lines)))
                data_lines = []
            continue
        if line.startswith(":"):
            continue
        field, sep, value = line.partition(":")
        if sep and value.startswith(" "):
            value = value[1:]
        if field == "data":
            data_lines.append(value if sep else "")
    if data_lines:
        events.append(json.loads("\n".join(data_lines)))
    return events


def _validate_sse(client: TestClient, product: str, method: str, raw_sse: str) -> list[dict[str, Any]]:
    document = client.app.openapi()  # type: ignore[union-attr]
    path = f"/v1/{product}-generations"
    if method == "get":
        path += "/{run_id}/events"
    schema_ref = document["paths"][path][method]["responses"]["200"]["content"][
        "text/event-stream"
    ]["x-sse-data-schema"]
    validator = Draft202012Validator({**schema_ref, "components": document["components"]})
    events = _parse_sse_events(raw_sse)
    assert events, f"expected at least one SSE event for {product} {method}"
    for event in events:
        validator.validate(event)
    return events


def _sse_block_slice_after_first_event(raw_sse: str) -> str:
    """Return the wire bytes up to and including the first complete SSE event block."""
    normalized = raw_sse.replace("\r\n", "\n")
    marker = normalized.index("\n\n")
    return normalized[: marker + 2]


class _PausedBeforeCompleteWidgetGenerator:
    """Real offline widget generator that pauses once after `started` so the server emits `: keep-alive`."""

    def __init__(self, delay_seconds: float) -> None:
        self._delay = delay_seconds
        self._inner = offline_surface_generator()

    async def generate(
        self,
        request: GenerateRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
    ) -> AsyncIterator[GenerationEvent]:
        async for event in self._inner.generate(
            request,
            run_id=run_id,
            cancellation=cancellation,
            stream_sections=stream_sections,
        ):
            yield event
            if event.event == "started":
                await asyncio.sleep(self._delay)


class _CancellableWidgetGenerator:
    """Emits `started`, then waits until the real `/cancel` endpoint signals cancellation."""

    async def generate(
        self,
        request: GenerateRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
    ) -> AsyncIterator[GenerationEvent]:
        assert run_id is not None
        yield GenerationEvent(
            contract_version="1.0",
            event="started",
            request_id=request.request_id,
            run_id=run_id,
            sequence=0,
            stage="accepted",
        )
        for _ in range(200):
            if cancellation is not None and cancellation.cancelled:
                yield GenerationEvent(
                    contract_version="1.0",
                    event="cancelled",
                    request_id=request.request_id,
                    run_id=run_id,
                    sequence=1,
                    stage="cancelled",
                    detail="Cancelled by caller.",
                )
                return
            await asyncio.sleep(0.01)
        raise RuntimeError("expected cancellation to arrive during fixture recording")


class _CancellableReportGenerator:
    """Emits `started`, then waits until the real `/cancel` endpoint signals cancellation."""

    async def generate(
        self,
        request: ReportGenerationRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
    ) -> AsyncIterator[ReportGenerationEvent]:
        assert run_id is not None
        yield ReportGenerationEvent(
            contract_version="1.0",
            event="started",
            request_id=request.request_id,
            run_id=run_id,
            sequence=0,
            stage="accepted",
        )
        for _ in range(200):
            if cancellation is not None and cancellation.cancelled:
                yield ReportGenerationEvent(
                    contract_version="1.0",
                    event="cancelled",
                    request_id=request.request_id,
                    run_id=run_id,
                    sequence=1,
                    stage="cancelled",
                    detail="Cancelled by caller.",
                )
                return
            await asyncio.sleep(0.01)
        raise RuntimeError("expected report cancellation to arrive during fixture recording")


def _http_record(response: Any) -> dict[str, Any]:
    return {
        "status": response.status_code,
        "content_type": response.headers.get("content-type", ""),
        "body": response.text,
    }


def record_all() -> dict[str, Any]:
    settings = Settings(token=TOKEN)

    # 1. Normal Widget stream, partial Widget stream, Resume with Last-Event-ID,
    # Idempotency replay, and HTTP errors. Pass an explicit offline InferenceSettings so a
    # developer machine's configured model catalog can never turn the 501 check into a
    # live model call.
    with TestClient(create_app(settings, inference=InferenceSettings.model_construct())) as client:
        # Normal Widget stream + Idempotency replay
        widget_req = _widget_request("req.fixture.widget.normal")
        w_create = client.post(
            "/v1/widget-generations?engine=offline",
            json=widget_req,
            headers=_headers("req.fixture.widget.normal"),
        )
        assert w_create.status_code == 202, w_create.text
        w_op = w_create.json()

        w_replay = client.post(
            "/v1/widget-generations?engine=offline",
            json=widget_req,
            headers=_headers("req.fixture.widget.normal"),
        )
        assert w_replay.status_code == 202, w_replay.text
        assert w_replay.json()["run_id"] == w_op["run_id"]

        w_stream = client.get(
            w_op["event_url"],
            headers={"Authorization": f"Bearer {TOKEN}", "Accept": "text/event-stream"},
        )
        assert w_stream.status_code == 200, w_stream.text
        w_events = _validate_sse(client, "widget", "get", w_stream.text)
        assert [e["event"] for e in w_events][0] == "started"
        assert [e["event"] for e in w_events][-1] == "completed"

        w_resume = client.get(
            w_op["event_url"],
            headers={
                "Authorization": f"Bearer {TOKEN}",
                "Accept": "text/event-stream",
                "Last-Event-ID": "0",
            },
        )
        assert w_resume.status_code == 200, w_resume.text
        w_resume_events = _validate_sse(client, "widget", "get", w_resume.text)
        assert all(e["sequence"] > 0 for e in w_resume_events)
        assert w_resume_events[-1]["event"] == "completed"

        # Partial Widget stream (partial_ui=true: progress streaming artifacts -> surface -> completed)
        widget_partial_req = _widget_request(
            "req.fixture.widget.partial",
            question="Summarize the current service health and regional latency.",
        )
        widget_partial_req["data"] = {
            "status": "healthy",
            "p95_ms": 128,
            "uptime_pct": 99.98,
            "regions": [
                {"name": "us-east", "latency_ms": 110},
                {"name": "eu-west", "latency_ms": 142},
            ],
        }
        wp_create = client.post(
            "/v1/widget-generations?engine=offline&partial_ui=true",
            json=widget_partial_req,
            headers=_headers("req.fixture.widget.partial"),
        )
        assert wp_create.status_code == 202, wp_create.text
        wp_op = wp_create.json()
        wp_stream = client.get(
            wp_op["event_url"],
            headers={"Authorization": f"Bearer {TOKEN}", "Accept": "text/event-stream"},
        )
        assert wp_stream.status_code == 200, wp_stream.text
        wp_events = _validate_sse(client, "widget", "get", wp_stream.text)
        wp_streaming_artifacts = [
            e for e in wp_events if e["event"] == "progress" and e["stage"] == "streaming" and e.get("artifact") is not None
        ]
        wp_pre_terminal_artifacts = [
            e for e in wp_events if e["event"] not in {"completed", "failed", "cancelled"} and e.get("artifact") is not None
        ]
        assert wp_streaming_artifacts, "partial_ui=true widget stream must include streaming progress artifacts"
        assert wp_events[-2]["event"] == "surface" and wp_events[-1]["event"] == "completed"

        # Normal Report stream (with partial_ui=true) + Idempotency replay + Resume
        report_req = _report_request("req.fixture.report.normal")
        r_create = client.post(
            "/v1/report-generations?engine=offline&partial_ui=true",
            json=report_req,
            headers=_headers("req.fixture.report.normal"),
        )
        assert r_create.status_code == 202, r_create.text
        r_op = r_create.json()

        r_replay = client.post(
            "/v1/report-generations?engine=offline&partial_ui=true",
            json=report_req,
            headers=_headers("req.fixture.report.normal"),
        )
        assert r_replay.status_code == 202, r_replay.text
        assert r_replay.json()["run_id"] == r_op["run_id"]

        r_stream = client.get(
            r_op["event_url"],
            headers={"Authorization": f"Bearer {TOKEN}", "Accept": "text/event-stream"},
        )
        assert r_stream.status_code == 200, r_stream.text
        r_events = _validate_sse(client, "report", "get", r_stream.text)
        assert r_events[0]["event"] == "started"
        assert any(e["event"] == "progress" and e["stage"] == "streaming" for e in r_events)
        assert r_events[-1]["event"] == "completed"

        r_resume = client.get(
            r_op["event_url"],
            headers={
                "Authorization": f"Bearer {TOKEN}",
                "Accept": "text/event-stream",
                "Last-Event-ID": "0",
            },
        )
        assert r_resume.status_code == 200, r_resume.text
        r_resume_events = _validate_sse(client, "report", "get", r_resume.text)
        assert all(e["sequence"] > 0 for e in r_resume_events)
        assert r_resume_events[-1]["event"] == "completed"

        # HTTP error refusals: 401, 409, 422, 501
        err_401 = client.post(
            "/v1/widget-generations?engine=offline",
            json=_widget_request("req.fixture.err.401"),
            headers=_headers("req.fixture.err.401", token="wrong-token"),
        )
        assert err_401.status_code == 401, err_401.text

        err_409_body = _widget_request(
            "req.fixture.widget.normal",
            question="A completely different question reusing the same key.",
        )
        err_409 = client.post(
            "/v1/widget-generations?engine=offline",
            json=err_409_body,
            headers=_headers("req.fixture.widget.normal"),
        )
        assert err_409.status_code == 409, err_409.text

        err_422 = client.post(
            "/v1/widget-generations?engine=offline",
            json=_widget_request("req.fixture.err.422", include_material=False),
            headers=_headers("req.fixture.err.422"),
        )
        assert err_422.status_code == 422, err_422.text

        err_501 = client.post(
            "/v1/widget-generations",
            json=_widget_request("req.fixture.err.501"),
            headers=_headers("req.fixture.err.501"),
        )
        assert err_501.status_code == 501, err_501.text

    # 2. Keepalive line (emitted by the real server `_event_stream`) + empty SSE fields
    original_keepalive = runs_route.KEEP_ALIVE_SECONDS
    runs_route.KEEP_ALIVE_SECONDS = 0.03
    try:
        with TestClient(
            create_app(settings, generator=_PausedBeforeCompleteWidgetGenerator(delay_seconds=0.09))
        ) as ka_client:
            ka_req = _widget_request("req.fixture.widget.keepalive")
            ka_create = ka_client.post(
                "/v1/widget-generations",
                json=ka_req,
                headers=_headers("req.fixture.widget.keepalive"),
            )
            assert ka_create.status_code == 202, ka_create.text
            ka_op = ka_create.json()
            ka_stream = ka_client.get(
                ka_op["event_url"],
                headers={"Authorization": f"Bearer {TOKEN}", "Accept": "text/event-stream"},
            )
            assert ka_stream.status_code == 200, ka_stream.text
            assert ": keep-alive\n\n" in ka_stream.text, (
                f"expected real server keep-alive comment in:\n{ka_stream.text!r}"
            )
            # Prepend valid SSE empty-comment and empty non-data fields alongside the real
            # server keep-alive comment so every consumer proves it ignores empty SSE fields
            # while still reading the server's real event payloads (which also include JSON nulls).
            ka_wire_body = ":\n\nid:\nevent:\n\n" + ka_stream.text
            ka_events = _validate_sse(ka_client, "widget", "get", ka_wire_body)
            assert ka_events[0]["event"] == "started"
            assert ka_events[-1]["event"] == "completed"
    finally:
        runs_route.KEEP_ALIVE_SECONDS = original_keepalive

    # 3. Cancelled Widget run and cancelled Report run (real `/cancel` endpoint + real SSE stream)
    with TestClient(
        create_app(
            settings,
            generator=_CancellableWidgetGenerator(),
            report_generator=_CancellableReportGenerator(),
        )
    ) as cancel_client:
        cw_req = _widget_request("req.fixture.widget.cancelled")
        cw_create = cancel_client.post(
            "/v1/widget-generations",
            json=cw_req,
            headers=_headers("req.fixture.widget.cancelled"),
        )
        assert cw_create.status_code == 202, cw_create.text
        cw_op = cw_create.json()
        cw_cancel = cancel_client.post(
            f"{cw_op['status_url']}/cancel",
            headers={"Authorization": f"Bearer {TOKEN}", "Accept": "application/json"},
        )
        assert cw_cancel.status_code == 200, cw_cancel.text
        cw_stream = cancel_client.get(
            cw_op["event_url"],
            headers={"Authorization": f"Bearer {TOKEN}", "Accept": "text/event-stream"},
        )
        assert cw_stream.status_code == 200, cw_stream.text
        cw_events = _validate_sse(cancel_client, "widget", "get", cw_stream.text)
        assert [e["event"] for e in cw_events] == ["started", "cancelled"]

        cr_req = _report_request("req.fixture.report.cancelled")
        cr_create = cancel_client.post(
            "/v1/report-generations",
            json=cr_req,
            headers=_headers("req.fixture.report.cancelled"),
        )
        assert cr_create.status_code == 202, cr_create.text
        cr_op = cr_create.json()
        cr_cancel = cancel_client.post(
            f"{cr_op['status_url']}/cancel",
            headers={"Authorization": f"Bearer {TOKEN}", "Accept": "application/json"},
        )
        assert cr_cancel.status_code == 200, cr_cancel.text
        cr_stream = cancel_client.get(
            cr_op["event_url"],
            headers={"Authorization": f"Bearer {TOKEN}", "Accept": "text/event-stream"},
        )
        assert cr_stream.status_code == 200, cr_stream.text
        cr_events = _validate_sse(cancel_client, "report", "get", cr_stream.text)
        assert [e["event"] for e in cr_events] == ["started", "cancelled"]

    return {
        "about": (
            "Shared generation-service HTTP/SSE acceptance fixtures recorded from the real "
            "`littlepress_api` FastAPI server and validated against `server/contracts/openapi.json` "
            "`x-sse-data-schema`. Consumed by Python SDK, TypeScript SDK, Studio Web, iOS "
            "StudioReportClient, and Android StudioReportClient. Unsupported cases per consumer are "
            "listed explicitly under `exceptions`; consumers must never backfill missing fields with "
            "defaults."
        ),
        "consumers": list(CONSUMERS),
        "streams": {
            "widget_normal": {
                "product": "widget",
                "about": "Normal Widget generation stream recorded from POST /v1/widget-generations?engine=offline.",
                "request": widget_req,
                "create_response": _http_record(w_create),
                "stream_response": _http_record(w_stream),
                "expect": {
                    "request_id": widget_req["request_id"],
                    "run_id": w_op["run_id"],
                    "event_names": [e["event"] for e in w_events],
                    "sequences": [e["sequence"] for e in w_events],
                    "terminal_event": "completed",
                    "artifact_id": w_events[-1]["artifact"]["artifact_id"],
                },
                "exceptions": {},
            },
            "widget_partial": {
                "product": "widget",
                "about": (
                    "Streaming Widget generation recorded from POST /v1/widget-generations?engine=offline&partial_ui=true, "
                    "emitting partial progress artifacts before surface and completed."
                ),
                "request": widget_partial_req,
                "create_response": _http_record(wp_create),
                "stream_response": _http_record(wp_stream),
                "expect": {
                    "request_id": widget_partial_req["request_id"],
                    "run_id": wp_op["run_id"],
                    "event_names": [e["event"] for e in wp_events],
                    "sequences": [e["sequence"] for e in wp_events],
                    "terminal_event": "completed",
                    "artifact_id": wp_events[-1]["artifact"]["artifact_id"],
                    "streaming_artifact_count": len(wp_streaming_artifacts),
                    "pre_terminal_artifact_count": len(wp_pre_terminal_artifacts),
                },
                "exceptions": {},
            },
            "report_normal": {
                "product": "report",
                "about": "Normal Report generation stream with partial_ui=true recorded from POST /v1/report-generations?engine=offline&partial_ui=true.",
                "request": report_req,
                "create_response": _http_record(r_create),
                "stream_response": _http_record(r_stream),
                "expect": {
                    "request_id": report_req["request_id"],
                    "run_id": r_op["run_id"],
                    "event_names": [e["event"] for e in r_events],
                    "sequences": [e["sequence"] for e in r_events],
                    "terminal_event": "completed",
                    "report_id": r_events[-1]["report"]["report_id"],
                    "report_title": r_events[-1]["report"]["title"],
                    "partial_count": sum(
                        1 for e in r_events if e["event"] == "progress" and e["stage"] == "streaming"
                    ),
                },
                "exceptions": {
                    "typescript_sdk": (
                        "TypeScript SDK currently implements Widget generation (CloudGenerator) and "
                        "Answer compilation (CloudAnswerCompiler) only; it has no Report client."
                    ),
                },
            },
            "widget_keepalive_and_empty_fields": {
                "product": "widget",
                "about": (
                    "Widget SSE stream containing a real server `: keep-alive` comment, empty SSE "
                    "comment/non-data fields (`:`, `id:`, `event:`), and server-serialized null JSON fields."
                ),
                "request": ka_req,
                "create_response": _http_record(ka_create),
                "stream_response": {
                    "status": ka_stream.status_code,
                    "content_type": ka_stream.headers.get("content-type", ""),
                    "body": ka_wire_body,
                },
                "expect": {
                    "request_id": ka_req["request_id"],
                    "run_id": ka_op["run_id"],
                    "event_names": [e["event"] for e in ka_events],
                    "sequences": [e["sequence"] for e in ka_events],
                    "terminal_event": "completed",
                    "artifact_id": ka_events[-1]["artifact"]["artifact_id"],
                },
                "exceptions": {},
            },
            "widget_resume_last_event_id": {
                "product": "widget",
                "about": (
                    "Widget SSE stream cut off after sequence 0 (`started`), then resumed with "
                    "`Last-Event-ID: 0` using the real server replay."
                ),
                "request": widget_req,
                "create_response": _http_record(w_create),
                "first_attempt_response": {
                    "status": w_stream.status_code,
                    "content_type": w_stream.headers.get("content-type", ""),
                    "body": _sse_block_slice_after_first_event(w_stream.text),
                },
                "resume_header": {"Last-Event-ID": "0"},
                "resume_response": _http_record(w_resume),
                "expect": {
                    "request_id": widget_req["request_id"],
                    "run_id": w_op["run_id"],
                    "event_names": [e["event"] for e in w_events],
                    "sequences": [e["sequence"] for e in w_events],
                    "resumed_sequences": [e["sequence"] for e in w_resume_events],
                    "terminal_event": "completed",
                },
                "exceptions": {
                    "studio_web": (
                        "Studio Web reads a single same-connection POST stream without Last-Event-ID "
                        "reconnection; an early EOF on first_attempt_response returns kind='stream_ended'."
                    ),
                    "ios_studio": (
                        "iOS StudioReportClient reads a single POST stream without Last-Event-ID "
                        "reconnection; an early EOF on first_attempt_response throws StudioReportError.incomplete."
                    ),
                    "android_studio": (
                        "Android StudioReportClient reads a single POST stream without Last-Event-ID "
                        "reconnection; an early EOF on first_attempt_response throws StudioReportError.Incomplete."
                    ),
                },
            },
            "report_resume_last_event_id": {
                "product": "report",
                "about": (
                    "Report SSE stream cut off after sequence 0 (`started`), then resumed with "
                    "`Last-Event-ID: 0` using the real server replay."
                ),
                "request": report_req,
                "create_response": _http_record(r_create),
                "first_attempt_response": {
                    "status": r_stream.status_code,
                    "content_type": r_stream.headers.get("content-type", ""),
                    "body": _sse_block_slice_after_first_event(r_stream.text),
                },
                "resume_header": {"Last-Event-ID": "0"},
                "resume_response": _http_record(r_resume),
                "expect": {
                    "request_id": report_req["request_id"],
                    "run_id": r_op["run_id"],
                    "event_names": [e["event"] for e in r_events],
                    "sequences": [e["sequence"] for e in r_events],
                    "resumed_sequences": [e["sequence"] for e in r_resume_events],
                    "terminal_event": "completed",
                },
                "exceptions": {
                    "typescript_sdk": (
                        "TypeScript SDK has no Report client."
                    ),
                    "studio_web": (
                        "Studio Web reads a single same-connection POST stream without Last-Event-ID "
                        "reconnection; an early EOF on first_attempt_response returns kind='stream_ended'."
                    ),
                    "ios_studio": (
                        "iOS StudioReportClient reads a single POST stream without Last-Event-ID "
                        "reconnection; an early EOF on first_attempt_response throws StudioReportError.incomplete."
                    ),
                    "android_studio": (
                        "Android StudioReportClient reads a single POST stream without Last-Event-ID "
                        "reconnection; an early EOF on first_attempt_response throws StudioReportError.Incomplete."
                    ),
                },
            },
            "widget_cancelled": {
                "product": "widget",
                "about": "Widget run cancelled via POST {status_url}/cancel, yielding `started` then `cancelled`.",
                "request": cw_req,
                "create_response": _http_record(cw_create),
                "cancel_response": _http_record(cw_cancel),
                "stream_response": _http_record(cw_stream),
                "expect": {
                    "request_id": cw_req["request_id"],
                    "run_id": cw_op["run_id"],
                    "event_names": [e["event"] for e in cw_events],
                    "sequences": [e["sequence"] for e in cw_events],
                    "terminal_event": "cancelled",
                    "detail": cw_events[-1]["detail"],
                },
                "exceptions": {
                    "studio_web": (
                        "Handles the terminal `cancelled` SSE event (kind='cancelled'), and cancels "
                        "in-flight runs by aborting the POST fetch rather than calling POST /cancel."
                    ),
                    "ios_studio": (
                        "Maps terminal `cancelled` SSE event to StudioReportError.failed, and cancels "
                        "in-flight runs by cancelling the URLSession task rather than calling POST /cancel."
                    ),
                    "android_studio": (
                        "Maps terminal `cancelled` SSE event to StudioReportError.Failed, and cancels "
                        "in-flight runs by cancelling the OkHttp call rather than calling POST /cancel."
                    ),
                },
            },
            "report_cancelled": {
                "product": "report",
                "about": "Report run cancelled via POST {status_url}/cancel, yielding `started` then `cancelled`.",
                "request": cr_req,
                "create_response": _http_record(cr_create),
                "cancel_response": _http_record(cr_cancel),
                "stream_response": _http_record(cr_stream),
                "expect": {
                    "request_id": cr_req["request_id"],
                    "run_id": cr_op["run_id"],
                    "event_names": [e["event"] for e in cr_events],
                    "sequences": [e["sequence"] for e in cr_events],
                    "terminal_event": "cancelled",
                    "detail": cr_events[-1]["detail"],
                },
                "exceptions": {
                    "typescript_sdk": "TypeScript SDK has no Report client.",
                    "studio_web": (
                        "Handles the terminal `cancelled` SSE event (kind='cancelled'), and cancels "
                        "in-flight runs by aborting the POST fetch rather than calling POST /cancel."
                    ),
                    "ios_studio": (
                        "Maps terminal `cancelled` SSE event to StudioReportError.failed, and cancels "
                        "in-flight runs by cancelling the URLSession task rather than calling POST /cancel."
                    ),
                    "android_studio": (
                        "Maps terminal `cancelled` SSE event to StudioReportError.Failed, and cancels "
                        "in-flight runs by cancelling the OkHttp call rather than calling POST /cancel."
                    ),
                },
            },
            "widget_idempotency_replay": {
                "product": "widget",
                "about": (
                    "Two POST /v1/widget-generations calls with the same Idempotency-Key return the "
                    "same 202 run_id and event_url."
                ),
                "request": widget_req,
                "idempotency_key": widget_req["request_id"],
                "first_create_response": _http_record(w_create),
                "replay_create_response": _http_record(w_replay),
                "stream_response": _http_record(w_stream),
                "expect": {
                    "request_id": widget_req["request_id"],
                    "run_id": w_op["run_id"],
                    "event_url": w_op["event_url"],
                    "terminal_event": "completed",
                },
                "exceptions": {
                    "typescript_sdk": (
                        "Sends Idempotency-Key == request.request_id and follows the replayed run_id "
                        "when the caller repeats generate(request), but does not auto-retry POST create "
                        "on transport errors (unlike Python SDK, which auto-retries POST create with the "
                        "same Idempotency-Key)."
                    ),
                    "studio_web": (
                        "Studio Web posts directly to the single-connection Playground relay without "
                        "Prefer: respond-async or Idempotency-Key replay."
                    ),
                    "ios_studio": (
                        "iOS StudioReportClient posts directly to the single-connection Playground relay "
                        "without Prefer: respond-async or Idempotency-Key replay."
                    ),
                    "android_studio": (
                        "Android StudioReportClient posts directly to the single-connection Playground relay "
                        "without Prefer: respond-async or Idempotency-Key replay."
                    ),
                },
            },
        },
        "http_errors": {
            "unauthorized_401": {
                "about": "Invalid Bearer credential refused with HTTP 401.",
                "request": _widget_request("req.fixture.err.401"),
                "response": _http_record(err_401),
                "expect": {
                    "status": 401,
                    "error_code": err_401.json()["error"]["code"],
                    "retryable": err_401.json()["error"]["retryable"],
                    "detail_code": err_401.json()["error"]["details"][0]["code"],
                    "detail_path": err_401.json()["error"]["details"][0]["path"],
                },
                "exceptions": {
                    "ios_studio": "Surfaces StudioReportError.http(401) without parsing error.details.",
                    "android_studio": "Surfaces StudioReportError.Http(401) without parsing error.details.",
                },
            },
            "idempotency_conflict_409": {
                "about": "Reusing an Idempotency-Key with a different request body refused with HTTP 409.",
                "request": err_409_body,
                "response": _http_record(err_409),
                "expect": {
                    "status": 409,
                    "error_code": err_409.json()["error"]["code"],
                    "retryable": err_409.json()["error"]["retryable"],
                    "detail_code": err_409.json()["error"]["details"][0]["code"],
                    "detail_path": err_409.json()["error"]["details"][0]["path"],
                },
                "exceptions": {
                    "ios_studio": "Surfaces StudioReportError.http(409) without parsing error.details.",
                    "android_studio": "Surfaces StudioReportError.Http(409) without parsing error.details.",
                },
            },
            "missing_material_422": {
                "about": "Request with neither answer nor data refused with HTTP 422 missing_material.",
                "request": _widget_request("req.fixture.err.422", include_material=False),
                "response": _http_record(err_422),
                "expect": {
                    "status": 422,
                    "error_code": err_422.json()["error"]["code"],
                    "retryable": err_422.json()["error"]["retryable"],
                    "detail_code": err_422.json()["error"]["details"][0]["code"],
                    "detail_path": err_422.json()["error"]["details"][0]["path"],
                },
                "exceptions": {
                    "python_sdk": (
                        "CloudGenerator.generate validates GenerateRequest locally before sending, "
                        "so client-side missing material is refused before HTTP; the recorded 422 body "
                        "is exercised when the server refuses a valid request with HTTP 422."
                    ),
                    "typescript_sdk": (
                        "CloudGenerator.generate validates GenerateRequest locally before sending, "
                        "so client-side missing material is refused before HTTP; the recorded 422 body "
                        "is exercised when the server refuses a valid request with HTTP 422."
                    ),
                    "ios_studio": "Surfaces StudioReportError.http(422) without parsing error.details.",
                    "android_studio": "Surfaces StudioReportError.Http(422) without parsing error.details.",
                },
            },
            "engine_not_configured_501": {
                "about": "Live generation on a deployment with no configured model refused with HTTP 501.",
                "request": _widget_request("req.fixture.err.501"),
                "response": _http_record(err_501),
                "expect": {
                    "status": 501,
                    "error_code": err_501.json()["error"]["code"],
                    "retryable": err_501.json()["error"]["retryable"],
                    "detail_code": err_501.json()["error"]["details"][0]["code"],
                    "detail_path": err_501.json()["error"]["details"][0]["path"],
                },
                "exceptions": {
                    "ios_studio": "Surfaces StudioReportError.http(501) without parsing error.details.",
                    "android_studio": "Surfaces StudioReportError.Http(501) without parsing error.details.",
                },
            },
        },
    }


def main() -> int:
    fixture = record_all()
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(
        json.dumps(fixture, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    print(f"Wrote {OUTPUT_PATH} ({OUTPUT_PATH.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
