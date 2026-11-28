from __future__ import annotations

import logging
from typing import Literal

from fastapi import APIRouter, Header, HTTPException, Query, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import ValidationError

from littlepress_foundation.contracts import GenerateRequest as ContractGenerateRequest

from littlepress_api.widget.request import GenerateRequest

from littlepress_generation import (
    DataUpdateFailed,
    DataUpdateRejected,
    compile_data_update,
    failure_trace,
)

from littlepress_api.runs.models import CancellationResponse
from littlepress_api.widget.models import (
    DataUpdateRequest,
    DataUpdateResponse,
    GenerationOperationResponse,
)
from littlepress_api.api.auth import CallerPrincipal
from littlepress_api.api.input_budget import WidgetInputBudgetRoute
from littlepress_api.api.errors import NonRetryableFailure, error_response, refusal
from littlepress_api.runs.routes import (
    event_stream_content,
    TERMINAL_STATUSES,
    create_run,
    find_run,
    request_cancellation,
    require_idempotency_key,
    stream_events,
)
from littlepress_api.report.routes import MATERIAL_FALLBACK_HEADER, MATERIAL_FALLBACK_MODEL
from littlepress_api.runs.store import GenerationRecord, Principal


_log = logging.getLogger(__name__)
router = APIRouter(
    prefix="/widget-generations",
    route_class=WidgetInputBudgetRoute,
    tags=["widget-generations"],
    responses={
        401: error_response("Bearer token missing or wrong."),
        422: error_response("The request does not match the contract; see `error.details`."),
    },
)


def _refuse_a_question_alone(
    body: GenerateRequest,
    engine: Literal["live", "offline"],
    material_fallback: str | None,
    live_configured: bool,
) -> None:
    """Refuse a request with only a question unless the Playground asked the model for its
    material, exactly as a Report does (`report.routes.MATERIAL_FALLBACK_HEADER`): only
    with the live engine on a deployment that has one. The refusal is the one the partner
    contract names, with the same body as any other request error."""
    if not body.question_only():
        return
    if material_fallback == MATERIAL_FALLBACK_MODEL and engine == "live" and live_configured:
        return
    try:
        # The contract's class keeps the rule and its words: this raises `missing_material`.
        body.contract_request()
    except ValidationError as exc:
        raise RequestValidationError(
            [{**error, "loc": ("body", *error["loc"])} for error in exc.errors()]
        ) from exc


def _response(record: GenerationRecord) -> GenerationOperationResponse:
    artifact = record.artifact
    error = None
    events = record.events
    if events:
        error = next((event.error for event in reversed(events) if event.error), None)
    run_id = record.run_id
    return GenerationOperationResponse(
        run_id=run_id,
        request_id=record.request.request_id,
        status=record.status,
        event_url=f"/v1/widget-generations/{run_id}/events",
        status_url=f"/v1/widget-generations/{run_id}",
        artifact=artifact,
        error=error,
        usage=record.usage,
    )


@router.post(
    "",
    response_model=GenerationOperationResponse,
    status_code=status.HTTP_202_ACCEPTED,
    responses={
        200: {
            "description": (
                "Synchronous delivery finished within the wait limit (JSON), or the run's "
                "events are streamed on this response (`Accept: text/event-stream`)."
            ),
            "model": GenerationOperationResponse,
            "content": {"application/json": {}, **event_stream_content("widget")},
        },
        202: {
            "description": (
                "Run accepted and still in progress: `Prefer: respond-async` was sent, or the "
                "synchronous wait limit passed. Follow `event_url` or poll `status_url`."
            ),
            "model": GenerationOperationResponse,
        },
        400: error_response(
            "Missing Idempotency-Key, bad Prefer value, partial_ui without a stream, or "
            "a model supplied with engine=offline."
        ),
        403: error_response("Project is not entitled to the requested catalog."),
        409: error_response("Idempotency-Key reused with a different body or partial_ui value."),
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
async def create_generation(
    body: GenerateRequest,
    request: Request,
    principal: Principal = CallerPrincipal,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    accept: str | None = Header(
        default=None,
        description=(
            "Explicitly asking for `text/event-stream` streams this run's events on the "
            "create response itself, with the same `id`/`event`/`data` framing as the "
            "events endpoint. Quality values are honoured, so `text/event-stream;q=0` "
            "refuses streaming, and a bare `*/*` is not treated as asking for it."
        ),
    ),
    prefer: str | None = Header(
        default=None,
        description=(
            "RFC 7240. `respond-async` answers 202 immediately; `wait=<seconds>` caps how long "
            "a synchronous call blocks (server maximum applies). Per-preference parameters "
            "(`respond-async; foo=bar`) are accepted and ignored. Without this header the call "
            "waits for the terminal event and answers 200."
        ),
    ),
    engine: Literal["live", "offline"] = Query(
        default="live",
        description=(
            "`offline` runs a deterministic workflow instead of a model: no provider call, "
            "no tokens, no cost, and a real compiled surface. Use it in your own tests and "
            "CI."
        ),
    ),
    partial_ui: bool = Query(
        default=False,
        description=(
            "Also emit a `progress` event (stage `streaming`) with a partial artifact each time a "
            "section of the widget is complete, so a renderer can show it while the model keeps "
            "writing. Partial artifact ids end in `.partial` and `revision` increases. Requires "
            "`Accept: text/event-stream` or `Prefer: respond-async`; a synchronous call has "
            "nowhere to deliver partials and is rejected with 400."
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
        request.app.state.generations.live_engine_configured("widget"),
    )
    key = require_idempotency_key(idempotency_key)
    return await create_run(
        request,
        body,
        principal,
        key,
        accept=accept,
        prefer=prefer,
        partial_ui=partial_ui,
        engine=engine,
        wait_maximum=request.app.state.settings.sync_wait_seconds,
        respond=_response,
    )


@router.get(
    "/{run_id}",
    response_model=GenerationOperationResponse,
    responses={404: error_response("Run not found, or it belongs to another project.")},
)
async def get_generation(
    run_id: str,
    request: Request,
    principal: Principal = CallerPrincipal,
) -> GenerationOperationResponse:
    return _response(await find_run(request, run_id, principal, "widget"))


@router.get(
    "/{run_id}/events",
    response_class=StreamingResponse,
    responses={
        200: {
            "description": "Replay and follow events with the optional Last-Event-ID cursor.",
            "content": event_stream_content("widget"),
        },
        404: error_response("Run not found, or it belongs to another project."),
        400: error_response("Last-Event-ID is not an integer."),
    },
)
async def generation_events(
    run_id: str,
    request: Request,
    principal: Principal = CallerPrincipal,
    last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
) -> StreamingResponse:
    record = await find_run(request, run_id, principal, "widget")
    return stream_events(request, record, last_event_id)


@router.post(
    "/{run_id}/data-updates",
    response_model=DataUpdateResponse,
    summary="Refresh a surface's data without generating it again",
    responses={
        404: error_response("Run not found, or it never produced a surface."),
        409: error_response("The run has not finished, so there is no surface to update."),
        422: error_response(
            "The replacement source data cannot satisfy the frozen field projection, "
            "Host actions, form identities or component capacity. Complete JSON input "
            "is limited to 1 MiB and 200 container levels; projected runtime data is "
            "limited to 64 KiB and 32 levels. Input refusals occur before any update."
        ),
    },
)
async def update_generation_data(
    run_id: str,
    body: DataUpdateRequest,
    request: Request,
    principal: Principal = CallerPrincipal,
) -> DataUpdateResponse:
    """Send new values for a surface the renderer already drew.

    A ticket changes state, a parcel moves: the numbers are different but the card is the
    same. Re-generating would spend a model call to arrive at the same components, and
    might arrive at different ones, so this returns one A2UI `updateDataModel` message
    instead. No model is called and nothing is metered.

    The result is returned here rather than appended to the run's event stream. That stream
    already ended with a terminal event, and clients are entitled to treat a terminal event
    as the last one they will ever see.
    """
    record = await find_run(request, run_id, principal, "widget")
    widget_request = record.request
    # A question-only run keeps the contract's request once the model supplied its material.
    assert isinstance(widget_request, ContractGenerateRequest), "find_run returned a Widget run"
    if record.status not in TERMINAL_STATUSES:
        raise refusal(
            status.HTTP_409_CONFLICT,
            "run_not_finished",
            "This generation has not finished, so it has no surface to update yet.",
            path="/path/run_id",
        )
    artifact = record.artifact
    if artifact is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This generation never produced a surface.")
    while True:
        # A previous write can commit even when its confirmation is lost. Re-read
        # invalidated state before recompiling a CAS retry held by an older request.
        record = await find_run(request, run_id, principal, "widget")
        artifact = record.artifact
        assert artifact is not None
        previous_updates = record.data_updates
        try:
            update = compile_data_update(
                widget_request,
                body.data,
                projection_plan=record.projection_plan or {},
                surface_messages=artifact.messages,
                surface_id=artifact.surface_id,
                run_id=record.run_id,
                update_id=f"update.{artifact.surface_id}.{previous_updates + 1}",
                revision=artifact.revision + 1,
                source=artifact.source,
                catalog_id=artifact.catalog.id,
                catalog_version=artifact.catalog.version,
            )
        except DataUpdateRejected as exc:
            raise refusal(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                exc.code,
                str(exc),
                path=exc.path,
            ) from exc
        except DataUpdateFailed as exc:
            # A bug the same request meets again; its cause may quote the request.
            _log.error("Data refresh failed unexpectedly (run_id=%s) trace=%s", run_id, failure_trace(exc))
            raise NonRetryableFailure(str(exc)) from exc
        committed = await request.app.state.generations.store.commit_data_update(
            run_id, expected=previous_updates, update=update
        )
        if committed is not None:
            break
    return DataUpdateResponse.model_validate(update.model_dump(mode="json"))


@router.post(
    "/{run_id}/cancel",
    response_model=CancellationResponse,
    responses={404: error_response("Run not found, or it belongs to another project.")},
)
async def cancel_generation(
    run_id: str,
    request: Request,
    principal: Principal = CallerPrincipal,
) -> CancellationResponse:
    record = await find_run(request, run_id, principal, "widget")
    request_cancellation(record)
    return CancellationResponse(run_id=record.run_id, status=record.status)


__all__ = ["router"]
