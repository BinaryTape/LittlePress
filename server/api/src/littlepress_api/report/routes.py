"""`/v1/report-generations`: one report per run, behind the Widget run shell.

The partner sends a question, the answer its agent may already have written and the data
its tools returned (partner API v1, section 5.5). Headers, `partial_ui`, `engine`, the
three deliveries, idempotency and cancellation are the Widget resource's
(`littlepress_api.runs.routes`). There is no `data-updates`: when the data changes, the
sentences about it may no longer hold, so a new report is generated instead.

A request with only a question is refused as `missing_material`, exactly as the partner
contract says, with one exception that is not part of it: our Playground may ask for the model
to supply the material (`MATERIAL_FALLBACK_HEADER`).
"""

from __future__ import annotations

import json
from typing import Any, Literal

from fastapi import APIRouter, Header, Query, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import ValidationError

from littlepress_generation import ReportGenerationRequest

from littlepress_api.api.auth import CallerPrincipal
from littlepress_api.api.errors import error_response, refusal
from littlepress_api.api.input_budget import ReportInputBudgetRoute
from littlepress_api.runs.routes import (
    event_stream_content,
    create_run,
    find_run,
    request_cancellation,
    require_idempotency_key,
    stream_events,
)
from littlepress_api.runs.models import CancellationResponse
from littlepress_api.report.models import ReportOperationResponse
from littlepress_api.runs.store import GenerationRecord, Principal


#: Our Playground sends this, set to `model`, so that a request with only a question is first
#: answered from the model's own knowledge (or given clearly illustrative sample data), and the
#: report is written from that answer (generation-core `report/knowledge.py`).
#: Kept out of the published OpenAPI and the partner docs. It takes effect only with the live
#: engine on a deployment that has a model configured; anywhere else the request is handled
#: exactly as without it.
MATERIAL_FALLBACK_HEADER = "X-LittlePress-Material-Fallback"
MATERIAL_FALLBACK_MODEL = "model"


router = APIRouter(
    prefix="/report-generations",
    route_class=ReportInputBudgetRoute,
    tags=["report-generations"],
    responses={
        401: error_response("Bearer token missing or wrong."),
        422: error_response(
            "The request does not match the contract; see `error.details`. `missing_material` "
            "when neither `answer` nor `data` carries anything, `data_too_deep` when `data` "
            "nests deeper than 200 levels of objects and arrays, `invalid_value` with an empty "
            "`path` when the complete request body exceeds 4 MiB (4,194,304 bytes). The size "
            "is checked while the body is read, after the credential and before parsing."
        ),
    },
)


def _response(record: GenerationRecord) -> ReportOperationResponse:
    error = next((event.error for event in reversed(record.events) if event.error), None)
    run_id = record.run_id
    return ReportOperationResponse(
        run_id=run_id,
        request_id=record.request.request_id,
        status=record.status,
        event_url=f"/v1/report-generations/{run_id}/events",
        status_url=f"/v1/report-generations/{run_id}",
        report=record.report,
        answer=record.answer,
        error=error,
        usage=record.usage,
    )


def _refuse_a_question_alone(
    body: ReportGenerationRequest,
    engine: Literal["live", "offline"],
    material_fallback: str | None,
    live_configured: bool,
) -> None:
    """Refuse a request with only a question unless the Playground asked the model for its
    material. The run shell parses such a request so this route can decide; the refusal is
    the one the partner contract names, with the same body as any other request error."""
    if not body.question_only():
        return
    if material_fallback == MATERIAL_FALLBACK_MODEL and engine == "live" and live_configured:
        return
    try:
        # The workflow's request keeps the rule and its words: this raises `missing_material`.
        body.report_request()
    except ValidationError as exc:
        raise RequestValidationError(
            [{**error, "loc": ("body", *error["loc"])} for error in exc.errors()]
        ) from exc


def _refuse_text_storage_cannot_keep(body: ReportGenerationRequest) -> None:
    """Text JSON can carry but a stored run should not: a lone surrogate escape (half of an
    emoji, such as \\ud800) is not Unicode, and the NUL character (\\u0000) is refused by most
    stores a run may be copied into. Both are refused here, before the run is accepted, as the
    partner contract says."""
    dumped = body.model_dump(mode="json")
    try:
        json.dumps(dumped, ensure_ascii=False).encode("utf-8")
    except UnicodeEncodeError as exc:
        raise refusal(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "invalid_value",
            "This request holds text that is not valid Unicode (a lone surrogate escape).",
        ) from exc
    if _holds_nul(dumped):
        raise refusal(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "invalid_value",
            "This request holds a NUL character (\\u0000), which cannot be stored. Remove it.",
        )


def _holds_nul(value: Any) -> bool:
    """Whether any key or text in the request holds the NUL character. A loop, not
    recursion: `data` may nest up to 200 levels."""
    pending = [value]
    while pending:
        item = pending.pop()
        if isinstance(item, str):
            if "\x00" in item:
                return True
        elif isinstance(item, dict):
            pending.extend(item.keys())
            pending.extend(item.values())
        elif isinstance(item, list):
            pending.extend(item)
    return False


@router.post(
    "",
    response_model=ReportOperationResponse,
    status_code=status.HTTP_202_ACCEPTED,
    responses={
        200: {
            "description": (
                "Synchronous delivery finished within the wait limit (JSON), or the run's "
                "events are streamed on this response (`Accept: text/event-stream`)."
            ),
            "model": ReportOperationResponse,
            "content": {"application/json": {}, **event_stream_content("report")},
        },
        202: {
            "description": (
                "Run accepted and still in progress: `Prefer: respond-async` was sent, or the "
                "synchronous wait limit passed. Follow `event_url` or poll `status_url`."
            ),
            "model": ReportOperationResponse,
        },
        400: error_response(
            "Missing Idempotency-Key, bad Prefer value, partial_ui without a stream, or the "
            "upload ended before the complete body arrived (`invalid_body`), or a model was "
            "supplied with engine=offline."
        ),
        409: error_response(
            "Idempotency-Key reused with a different body, partial_ui value or engine, or "
            "already used for a Widget generation."
        ),
        501: error_response(
            "engine=live on a deployment with no model configured "
            "(`details[].code: engine_not_configured`); nothing was created."
        ),
        503: error_response(
            "The service is draining for shutdown and is not accepting new generations. "
            "Retry against another instance; see Retry-After."
        ),
    },
)
async def create_report_generation(
    body: ReportGenerationRequest,
    request: Request,
    principal: Principal = CallerPrincipal,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    accept: str | None = Header(
        default=None,
        description=(
            "Explicitly asking for `text/event-stream` streams this run's events on the "
            "create response itself, with the same `id`/`event`/`data` framing as the "
            "events endpoint."
        ),
    ),
    prefer: str | None = Header(
        default=None,
        description=(
            "RFC 7240. `respond-async` answers 202 immediately; `wait=<seconds>` lowers how "
            "long a synchronous call blocks (300 seconds at most by default). Without this "
            "header the call waits for the terminal event and answers 200."
        ),
    ),
    engine: Literal["live", "offline"] = Query(
        default="live",
        description=(
            "`offline` writes the report without a model: no provider call, no tokens, no "
            "cost. The report lists the values in `data` as they are and draws no "
            "conclusions. Use it in your own tests and CI."
        ),
    ),
    partial_ui: bool = Query(
        default=False,
        description=(
            "Also emit a `progress` event (stage `streaming`) with a partial report each time "
            "a section is finished. Requires `Accept: text/event-stream` or "
            "`Prefer: respond-async`; a synchronous call is rejected with 400."
        ),
    ),
    # Kept out of the published OpenAPI: it is for our own Playground, not for partners.
    material_fallback: str | None = Header(
        default=None, alias=MATERIAL_FALLBACK_HEADER, include_in_schema=False
    ),
) -> JSONResponse | StreamingResponse:
    _refuse_a_question_alone(
        body,
        engine,
        material_fallback,
        request.app.state.generations.live_engine_configured("report"),
    )
    key = require_idempotency_key(idempotency_key)
    _refuse_text_storage_cannot_keep(body)
    return await create_run(
        request,
        body,
        principal,
        key,
        accept=accept,
        prefer=prefer,
        partial_ui=partial_ui,
        engine=engine,
        wait_maximum=request.app.state.settings.report_sync_wait_seconds,
        respond=_response,
    )


@router.get(
    "/{run_id}",
    response_model=ReportOperationResponse,
    responses={404: error_response("Run not found, or it belongs to another project.")},
)
async def get_report_generation(
    run_id: str,
    request: Request,
    principal: Principal = CallerPrincipal,
) -> ReportOperationResponse:
    return _response(await find_run(request, run_id, principal, "report"))


@router.get(
    "/{run_id}/events",
    response_class=StreamingResponse,
    responses={
        200: {
            "description": "Replay and follow events with the optional Last-Event-ID cursor.",
            "content": event_stream_content("report"),
        },
        404: error_response("Run not found, or it belongs to another project."),
        400: error_response("Last-Event-ID is not an integer."),
    },
)
async def report_generation_events(
    run_id: str,
    request: Request,
    principal: Principal = CallerPrincipal,
    last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
) -> StreamingResponse:
    record = await find_run(request, run_id, principal, "report")
    return stream_events(request, record, last_event_id)


@router.post(
    "/{run_id}/cancel",
    response_model=CancellationResponse,
    responses={404: error_response("Run not found, or it belongs to another project.")},
)
async def cancel_report_generation(
    run_id: str,
    request: Request,
    principal: Principal = CallerPrincipal,
) -> CancellationResponse:
    record = await find_run(request, run_id, principal, "report")
    request_cancellation(record)
    return CancellationResponse(run_id=record.run_id, status=record.status)


__all__ = ["MATERIAL_FALLBACK_HEADER", "MATERIAL_FALLBACK_MODEL", "router"]
