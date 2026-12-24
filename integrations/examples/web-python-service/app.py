"""Customer-owned FastAPI BFF for the LittlePress Web integration example."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator, AsyncIterator, Awaitable, Callable, Mapping
from contextlib import suppress
from dataclasses import dataclass
import json
import logging
import math
import os
from pathlib import Path
from typing import Any, cast
from urllib.parse import urlsplit
from uuid import uuid4

import anyio
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
import httpx
from pydantic import BaseModel, ConfigDict

from littlepress_contracts.contracts import (
    ActionEvent,
    GenerateRequest,
    GenerationError,
    GenerationEvent,
    SurfaceArtifact,
    pinned_protocol_descriptor,
)
from littlepress_integrations import (
    ActionInvocation,
    CatalogTarget,
    CloudGenerator,
    CloudHttpError,
    CloudProtocolError,
    CloudReportClient,
    Engine,
    HostActionError,
    HostBridge,
    IdempotencyConflictError,
    ReportGenerationEvent,
    ReportGenerationRequest,
)

from store import JsonResultStore, SavedKind, SavedRecord
from telemetry import LiveSource, open_live_source

logger = logging.getLogger(__name__)


RunEvent = GenerationEvent | ReportGenerationEvent


# Request templates for the runs; set LITTLEPRESS_EXAMPLES_DIR to use your own.
SAMPLES_DIR = Path(__file__).resolve().parent / "samples"
# Each data update is one service write; a shorter interval only adds load.
MIN_LIVE_INTERVAL_SECONDS = 0.5


@dataclass(frozen=True, slots=True)
class ExampleConfig:
    api_base_url: str
    api_token: str
    examples_dir: Path
    saved_dir: Path
    engine: str = "offline"
    live_interval_seconds: float = 2.0
    # One live stream ends after this many updates; the browser can start another.
    live_max_updates: int = 150

    @classmethod
    def from_environment(cls, values: Mapping[str, str] | None = None) -> ExampleConfig:
        environment = os.environ if values is None else values
        required = {
            "LITTLEPRESS_API_BASE_URL": environment.get("LITTLEPRESS_API_BASE_URL"),
            "LITTLEPRESS_API_TOKEN": environment.get("LITTLEPRESS_API_TOKEN"),
        }
        missing = [name for name, value in required.items() if value is None or not value.strip()]
        if missing:
            raise ValueError("Set " + ", ".join(missing) + " before starting the example.")
        base_url = cast(str, required["LITTLEPRESS_API_BASE_URL"]).strip().rstrip("/")
        parsed = urlsplit(base_url)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            raise ValueError("LITTLEPRESS_API_BASE_URL must be an absolute HTTP(S) URL.")
        engine = environment.get("LITTLEPRESS_GENERATION_ENGINE", "offline").strip()
        if engine not in {"live", "offline"}:
            raise ValueError("LITTLEPRESS_GENERATION_ENGINE must be 'live' or 'offline'.")
        saved = environment.get("LITTLEPRESS_SAVED_DIR", "./saved-results")
        interval_text = environment.get("LITTLEPRESS_LIVE_INTERVAL_SECONDS", "2").strip()
        try:
            interval = float(interval_text)
        except ValueError:
            interval = -1.0
        if not math.isfinite(interval) or interval < MIN_LIVE_INTERVAL_SECONDS:
            raise ValueError(
                "LITTLEPRESS_LIVE_INTERVAL_SECONDS must be a number of seconds, at least "
                f"{MIN_LIVE_INTERVAL_SECONDS}."
            )
        return cls(
            api_base_url=base_url,
            api_token=cast(str, required["LITTLEPRESS_API_TOKEN"]).strip(),
            examples_dir=Path(environment.get("LITTLEPRESS_EXAMPLES_DIR") or SAMPLES_DIR),
            saved_dir=Path(saved),
            engine=engine,
            live_interval_seconds=interval,
        )


class RendererDeclaration(BaseModel):
    """The exact target exported by the installed browser renderer."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str
    version: str
    protocol: str
    protocol_version: str


class ReportRunInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    renderer: RendererDeclaration
    scenario: str = "success"


class ActionInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    payload: dict[str, Any]
    itemId: str | None = None
    invocationId: str
    simulateResponseLoss: bool = False


def _new_request_id(kind: str) -> str:
    return f"customer.{kind}.{uuid4().hex}"


def _read_json(path: Path) -> dict[str, Any]:
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ValueError(f"{path.name} must contain one JSON object.")
    return value


def _matches_target(candidate: CatalogTarget, target: RendererDeclaration) -> bool:
    return (
        candidate.id,
        candidate.version,
        candidate.protocol,
        candidate.protocol_version,
    ) == (target.id, target.version, target.protocol, target.protocol_version)


async def _require_target(generator: CloudGenerator, target: RendererDeclaration) -> None:
    if not any(_matches_target(candidate, target) for candidate in await generator.list_catalogs()):
        raise HTTPException(
            status_code=409,
            detail="The installed renderer target is not available to this server credential.",
        )


def _checked_artifact(value: object, target: RendererDeclaration) -> SurfaceArtifact:
    artifact = SurfaceArtifact.model_validate(value)
    if (
        target.protocol != "a2ui"
        or target.protocol_version != "1.0"
        or artifact.protocol != pinned_protocol_descriptor()
    ):
        raise CloudProtocolError("The generated artifact protocol does not match the renderer.")
    if artifact.catalog.id != target.id or artifact.catalog.version != target.version:
        raise CloudProtocolError("The generated artifact catalog does not match the renderer.")
    return artifact


def _event_json(event: RunEvent, *, saved_id: str | None = None) -> str:
    payload = event.model_dump(mode="json", exclude_none=True)
    if saved_id is not None:
        payload["saved_id"] = saved_id
    return f"data: {json.dumps(payload, ensure_ascii=False, separators=(',', ':'))}\n\n"


async def _wait_for_disconnect(
    is_disconnected: Callable[[], Awaitable[bool]], stop: asyncio.Event
) -> bool:
    while not await is_disconnected():
        try:
            await asyncio.wait_for(stop.wait(), timeout=0.01)
        except TimeoutError:
            continue
        return False
    return True


async def _next_or_disconnect(
    stream: AsyncIterator[RunEvent], is_disconnected: Callable[[], Awaitable[bool]]
) -> RunEvent | None:
    next_task: asyncio.Future[RunEvent] = asyncio.ensure_future(anext(stream))
    stop = asyncio.Event()
    disconnect_task = asyncio.create_task(_wait_for_disconnect(is_disconnected, stop))
    try:
        done, _ = await asyncio.wait(
            {
                cast(asyncio.Future[object], next_task),
                cast(asyncio.Future[object], disconnect_task),
            },
            return_when=asyncio.FIRST_COMPLETED,
        )
        # A terminal event that arrived in the same turn wins over cancellation.
        if next_task in done:
            return next_task.result()
        if disconnect_task.result():
            return None
        return await next_task
    finally:
        stop.set()
        # Starlette cancels this response through an AnyIO cancel scope. Drain the
        # read once under a shield so repeated cancellation cannot interrupt the
        # SDK's bounded remote-cancel cleanup or race generator.aclose().
        with anyio.CancelScope(shield=True):
            if not next_task.done():
                next_task.cancel()
                with suppress(asyncio.CancelledError):
                    await next_task
            await disconnect_task


async def _close_stream(stream: AsyncGenerator[RunEvent, None]) -> None:
    with anyio.CancelScope(shield=True):
        await stream.aclose()


def _upstream_error(error: CloudHttpError, token: str) -> dict[str, Any]:
    if error.error is not None:
        body = error.error.model_dump(mode="json", exclude_none=True)
        body["message"] = str(body.get("message", "")).replace(token, "[REDACTED]")
        return body
    return {
        "code": "upstream_http",
        "message": f"The generation service returned HTTP {error.status}.",
        "retryable": error.status == 429 or error.status >= 500,
        "details": [],
    }


def _cloud_error(error: CloudHttpError, token: str) -> JSONResponse:
    status = 502 if 400 <= error.status < 500 and error.status != 422 else error.status
    return JSONResponse(status_code=status, content={"error": _upstream_error(error, token)})


def _frame(payload: dict[str, Any]) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False, separators=(',', ':'))}\n\n"


def _live_target(request: GenerateRequest) -> RendererDeclaration:
    target = request.render_target
    return RendererDeclaration(
        id=target.catalog.id,
        version=target.catalog.version,
        protocol=target.protocol,
        protocol_version=target.protocol_version,
    )


async def _stream_response(
    *,
    http_request: Request,
    events: AsyncIterator[RunEvent],
    target: RendererDeclaration,
    request_body: dict[str, Any],
    kind: SavedKind,
    store: JsonResultStore,
    token: str,
) -> Response:
    stream = cast(AsyncGenerator[RunEvent, None], events)

    async def save_terminal(event: RunEvent) -> str | None:
        if event.event != "completed":
            return None
        if kind == "widget":
            if not isinstance(event, GenerationEvent) or event.artifact is None:
                raise CloudProtocolError("A completed Widget event must contain its artifact.")
            artifact = _checked_artifact(event.artifact, target)
            result = artifact.model_dump(mode="json")
        else:
            if not isinstance(event, ReportGenerationEvent) or event.report is None:
                raise CloudProtocolError("A completed Report event must contain its report.")
            report = dict(event.report)
            _checked_artifact(report.get("body"), target)
            result = {"report": report, "answer": event.answer}
        return store.save(
            kind=kind,
            run_id=event.run_id,
            request=request_body,
            result=result,
        ).saved_id

    try:
        first = await _next_or_disconnect(stream, http_request.is_disconnected)
        if first is None:
            await _close_stream(stream)
            return Response(status_code=499)
        first_saved = await save_terminal(first)
    except CloudHttpError as exc:
        await _close_stream(stream)
        return _cloud_error(exc, token)
    except (CloudProtocolError, httpx.TransportError, StopAsyncIteration, ValueError, OSError):
        await _close_stream(stream)
        return JSONResponse(
            status_code=502,
            content={
                "error": {
                    "code": "upstream_gateway",
                    "message": "The BFF could not read a compatible generation result.",
                    "retryable": True,
                    "details": [],
                }
            },
        )
    except BaseException:
        await _close_stream(stream)
        raise

    async def body() -> AsyncIterator[str]:
        try:
            last = first
            yield _event_json(first, saved_id=first_saved)
            try:
                if first.event in {"completed", "failed", "cancelled"}:
                    return
                async for event in stream:
                    saved_id = await save_terminal(event)
                    last = event
                    yield _event_json(event, saved_id=saved_id)
                    if event.event in {"completed", "failed", "cancelled"}:
                        return
                if last.event not in {"completed", "failed", "cancelled"}:
                    raise StopAsyncIteration
            except (
                CloudHttpError,
                CloudProtocolError,
                httpx.TransportError,
                StopAsyncIteration,
                ValueError,
                OSError,
            ):
                # Headers are already sent. Report a BFF failure inside the stream rather
                # than making a compatibility/storage failure look like a dropped network.
                yield _event_json(
                    GenerationEvent(
                        contract_version="1.0",
                        event="failed",
                        request_id=last.request_id,
                        run_id=last.run_id,
                        sequence=last.sequence + 1,
                        stage="bff",
                        error=GenerationError(
                            code="internal",
                            message="The BFF could not read or save a compatible generation result. The remote run status is unknown.",
                            retryable=True,
                        ),
                    )
                )
        finally:
            await _close_stream(stream)

    return StreamingResponse(
        body(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


def create_app(
    config: ExampleConfig | None = None,
    *,
    widgets: CloudGenerator | None = None,
    reports: CloudReportClient | None = None,
    result_store: JsonResultStore | None = None,
    live_sources: Callable[[str], LiveSource | None] = open_live_source,
) -> FastAPI:
    settings = config or ExampleConfig.from_environment()
    engine = cast(Engine, settings.engine)
    widget_client = widgets or CloudGenerator(
        base_url=settings.api_base_url,
        api_token=settings.api_token,
        engine=engine,
        partial_ui=True,
    )
    report_client = reports or CloudReportClient(
        base_url=settings.api_base_url,
        api_token=settings.api_token,
        engine=engine,
    )
    saved = result_store or JsonResultStore(settings.saved_dir)

    bridge = HostBridge()

    async def escalate(event: ActionEvent) -> dict[str, object]:
        receipt = {
            "accepted": True,
            "action": event.action_name,
            "ticket_id": event.payload.get("ticket_id"),
            "receipt_id": f"receipt_{uuid4().hex}",
        }
        scope = json.dumps([event.run_id, event.surface_id, event.revision])
        saved.save_action_receipt(scope, event.invocation_id, receipt)
        return receipt

    action_handlers = {"ticket.escalate": escalate}
    for name, handler in action_handlers.items():
        bridge.register(name, handler)

    app = FastAPI(title="LittlePress customer integration example")

    @app.exception_handler(CloudHttpError)
    async def upstream_http_error(_: Request, error: CloudHttpError) -> JSONResponse:
        return _cloud_error(error, settings.api_token)

    @app.exception_handler(CloudProtocolError)
    @app.exception_handler(httpx.TransportError)
    async def upstream_read_error(_: Request, error: Exception) -> JSONResponse:
        return JSONResponse(
            status_code=502,
            content={
                "error": {
                    "code": "upstream_gateway",
                    "message": "The BFF could not read the generation service response.",
                    "retryable": True,
                    "details": [],
                }
            },
        )

    @app.post("/api/bootstrap")
    async def bootstrap(target: RendererDeclaration) -> dict[str, object]:
        await _require_target(widget_client, target)
        return {"renderer": target.model_dump(mode="json"), "matched": True}

    async def widget_run_from(
        sample: str, target: RendererDeclaration, request: Request
    ) -> Response:
        await _require_target(widget_client, target)
        raw = _read_json(settings.examples_dir / f"{sample}.json")
        raw["request_id"] = _new_request_id(sample)
        raw["render_target"] = {
            "protocol": target.protocol,
            "protocol_version": target.protocol_version,
            "catalog": {"id": target.id, "version": target.version},
            "capabilities": [],
        }
        generated = GenerateRequest.model_validate(raw)
        if any(action.name not in action_handlers for action in generated.actions.allowed):
            raise HTTPException(
                status_code=422,
                detail="A selected action has no configured Host handler.",
            )
        return await _stream_response(
            http_request=request,
            events=widget_client.generate(generated),
            target=target,
            request_body=generated.model_dump(mode="json", exclude_none=True),
            kind="widget",
            store=saved,
            token=settings.api_token,
        )

    @app.post("/api/widget-runs")
    async def widget_run(target: RendererDeclaration, request: Request) -> Response:
        return await widget_run_from("widget", target, request)

    @app.post("/api/monitor-runs")
    async def monitor_run(target: RendererDeclaration, request: Request) -> Response:
        return await widget_run_from("monitor", target, request)

    @app.post("/api/report-runs")
    async def report_run(input: ReportRunInput, request: Request) -> Response:
        await _require_target(widget_client, input.renderer)
        raw = _read_json(settings.examples_dir / "report.json")
        raw["request_id"] = _new_request_id("report")
        if input.scenario == "missing_material":
            raw["answer"] = None
            raw["data"] = None
        elif input.scenario != "success":
            raise HTTPException(
                status_code=422, detail="scenario must be success or missing_material"
            )
        generated = ReportGenerationRequest.model_validate(raw)
        return await _stream_response(
            http_request=request,
            events=report_client.stream(generated, partial_ui=True),
            target=input.renderer,
            request_body=generated.model_dump(mode="json", exclude_none=True),
            kind="report",
            store=saved,
            token=settings.api_token,
        )

    @app.get("/api/saved")
    async def list_saved() -> list[dict[str, str]]:
        return saved.list()

    @app.get("/api/saved/{saved_id}")
    async def get_saved(saved_id: str) -> dict[str, Any]:
        try:
            return saved.get(saved_id).to_json()
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Saved result was not found.") from exc

    # Runs with an open live stream. Each update increments the service revision, so a second
    # writer for the same card would interleave revisions the first browser never sees.
    live_runs: set[str] = set()

    @app.get("/api/saved/{saved_id}/live")
    async def live_updates(saved_id: str) -> Response:
        """Refresh a saved Widget from the Host's own data and stream each new revision.

        The saved record keeps the generated snapshot; updates are not written back.
        """
        try:
            record = saved.get(saved_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Saved result was not found.") from exc
        request = (
            GenerateRequest.model_validate(record.request) if record.kind == "widget" else None
        )
        base = request.data if request is not None and isinstance(request.data, dict) else None
        device_id = base.get("device_id") if base is not None else None
        source = live_sources(device_id) if isinstance(device_id, str) else None
        if request is None or base is None or source is None:
            raise HTTPException(status_code=409, detail="This result has no live data source.")
        if record.run_id in live_runs:
            raise HTTPException(status_code=409, detail="This Widget already has a live stream.")
        target = _live_target(request)

        async def body() -> AsyncIterator[str]:
            # Checked again here: another request may have started a stream since the check above.
            if record.run_id in live_runs:
                yield _frame(
                    {
                        "event": "failed",
                        "error": {
                            "code": "already_live",
                            "message": "This Widget already has a live stream.",
                            "retryable": False,
                            "details": [],
                        },
                    }
                )
                return
            live_runs.add(record.run_id)
            try:
                yield _frame({"event": "live", "interval_seconds": settings.live_interval_seconds})
                for _ in range(settings.live_max_updates):
                    await asyncio.sleep(settings.live_interval_seconds)
                    try:
                        # A Host's own source may block on a network read; keep it off the event loop.
                        data = await asyncio.to_thread(source.next_data, base)
                        artifact = await widget_client.update_data(request, record.run_id, data)
                        _checked_artifact(artifact, target)
                    except CloudHttpError as exc:
                        # A `regenerate_required` detail means this card cannot take the new
                        # data in place; the browser keeps the last revision it applied.
                        error = _upstream_error(exc, settings.api_token)
                        yield _frame({"event": "failed", "error": error})
                        return
                    except (CloudProtocolError, httpx.TransportError, ValueError):
                        yield _frame(
                            {
                                "event": "failed",
                                "error": {
                                    "code": "upstream_gateway",
                                    "message": "The BFF could not read the refreshed Widget.",
                                    "retryable": True,
                                    "details": [],
                                },
                            }
                        )
                        return
                    except Exception:
                        # Anything the Host's source raises. Without a last frame the browser would
                        # keep showing the card as live; the reason goes to the log, not to it.
                        logger.exception("Live update failed for run %s", record.run_id)
                        yield _frame(
                            {
                                "event": "failed",
                                "error": {
                                    "code": "live_source",
                                    "message": "The live data source could not be read.",
                                    "retryable": True,
                                    "details": [],
                                },
                            }
                        )
                        return
                    yield _frame(
                        {
                            "event": "data",
                            "revision": artifact.revision,
                            "artifact": artifact.model_dump(mode="json"),
                        }
                    )
                yield _frame({"event": "ended", "updates": settings.live_max_updates})
            finally:
                live_runs.discard(record.run_id)

        return StreamingResponse(
            body(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )

    @app.post("/api/saved/{saved_id}/actions")
    async def run_action(saved_id: str, input: ActionInput) -> Any:
        try:
            record: SavedRecord = saved.get(saved_id)
            if record.kind != "widget":
                raise HTTPException(status_code=409, detail="Only Widget results have actions.")
            attached = bridge.attach(
                GenerateRequest.model_validate(record.request),
                SurfaceArtifact.model_validate(record.result),
            )
            outcome = await attached.dispatch(
                ActionInvocation(
                    action_name=input.name,
                    payload=input.payload,
                    item_id=input.itemId,
                    invocation_id=input.invocationId,
                )
            )
            if input.simulateResponseLoss:
                return JSONResponse(status_code=504, content={"outcome": {"status": "unknown"}})
            return {
                "invocation_id": input.invocationId,
                "result": outcome,
                "outcome": {"status": "succeeded", "message": "The demo escalation was recorded."},
            }
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Saved result was not found.") from exc
        except IdempotencyConflictError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except HostActionError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.get("/api/saved/{saved_id}/actions/{invocation_id}")
    async def action_result(saved_id: str, invocation_id: str) -> dict[str, object]:
        """Query the original business receipt. Never dispatch from this route."""
        try:
            record = saved.get(saved_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Saved result was not found.") from exc
        if record.kind != "widget":
            raise HTTPException(status_code=409, detail="Only Widget results have actions.")
        scope = json.dumps([record.run_id, record.result["surface_id"], record.result["revision"]])
        receipt = saved.get_action_receipt(scope, invocation_id)
        return {
            "outcome": {"status": "succeeded", "message": "The demo escalation was recorded."}
            if receipt
            else {"status": "unknown"},
            "result": receipt,
        }

    return app
