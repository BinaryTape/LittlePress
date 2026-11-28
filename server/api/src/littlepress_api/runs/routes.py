"""The run shell every generation resource shares: delivery, events, cancellation.

`/v1/widget-generations` and `/v1/report-generations` answer the same way (partner API
v1, section 5): the same headers (`Idempotency-Key`, `Accept`, `Prefer`), the same three
deliveries (synchronous, events on the create response, asynchronous), the same SSE
framing with `Last-Event-ID`, and the same cancellation. Only the request body and the
result fields differ, so each resource's route module keeps those and calls this one for
the rest.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from typing import Any, Literal

from fastapi import HTTPException, Request, status
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel
from pydantic.json_schema import models_json_schema

from littlepress_foundation.contracts import GenerationEvent
from littlepress_generation import ReportGenerationEvent

from littlepress_api.api.errors import refusal
from littlepress_api.runs.repository import TERMINAL_STATUSES
from littlepress_api.runs.service import EngineNotConfigured, ModelUnsupportedWithOffline, UnknownModelError
from littlepress_api.runs.store import (
    GenerationRecord,
    IdempotencyConflict,
    Principal,
    Product,
    RunRequest,
)


KEEP_ALIVE_SECONDS = 15.0
# Once draining starts the run has already been asked to stop, so its terminal event is
# imminent. A stream that still has nothing after this long is holding up the shutdown.
DRAINING_STREAM_TIMEOUT = 1.0
SSE_MEDIA_TYPE = "text/event-stream"
DeliveryMode = Literal["sync", "events", "async"]


_EVENT_MODELS: dict[Product, type[BaseModel]] = {
    "widget": GenerationEvent,
    "report": ReportGenerationEvent,
}


def event_stream_content(product: Product) -> dict[str, Any]:
    """Describe the text stream and the JSON inside each SSE data field separately."""
    model = _EVENT_MODELS[product]
    example = model(
        contract_version="1.0",
        event="started",
        request_id="request.1",
        run_id="run.1",
        sequence=0,
        stage="accepted",
    )
    return {
        SSE_MEDIA_TYPE: {
            "schema": {"type": "string"},
            "example": f"id: 0\nevent: started\ndata: {example.model_dump_json()}\n\n",
            "x-sse-data-schema": {"$ref": f"#/components/schemas/{model.__name__}"},
        },
    }


def _request_schema_names(document: dict[str, Any]) -> set[str]:
    """Find component schemas used by any request body, including nested references."""
    schemas = document["components"]["schemas"]
    pending = [
        operation["requestBody"]
        for path in document["paths"].values()
        for operation in path.values()
        if isinstance(operation, dict) and "requestBody" in operation
    ]
    names: set[str] = set()
    while pending:
        node = pending.pop()
        if isinstance(node, dict):
            ref = node.get("$ref")
            if isinstance(ref, str) and ref.startswith("#/components/schemas/"):
                name = ref.rsplit("/", 1)[-1]
                if name not in names:
                    names.add(name)
                    pending.append(schemas[name])
            pending.extend(node.values())
        elif isinstance(node, list):
            pending.extend(node)
    return names


def add_event_schemas(document: dict[str, Any]) -> None:
    """Publish the models used by the SSE serializer, which bypasses FastAPI response models."""
    _, definitions = models_json_schema(
        [(model, "serialization") for model in _EVENT_MODELS.values()],
        ref_template="#/components/schemas/{model}",
    )
    schemas = document["components"]["schemas"]
    request_names = _request_schema_names(document)
    for name, schema in definitions["$defs"].items():
        published = schemas.setdefault(name, schema)
        # Report documents are checked strictly as they are built. Consumers of published
        # response fields can still accept additions. The request-side types remain strict.
        if name not in request_names and published.get("additionalProperties") is False:
            del published["additionalProperties"]

    for product, model in _EVENT_MODELS.items():
        result_fields = ("artifact",) if product == "widget" else ("report", "answer")
        schemas[model.__name__]["allOf"] = [
            {
                "if": {"properties": {"event": {"enum": ["surface", "completed"]}}},
                "then": {
                    "required": list(result_fields),
                    "properties": {field: {"not": {"type": "null"}} for field in result_fields},
                },
            },
            {
                "if": {"properties": {"event": {"const": "failed"}}},
                "then": {"required": ["error"], "properties": {"error": {"type": "object"}}},
                "else": {"properties": {"error": {"type": "null"}}},
            },
        ]


def _split_outside_quotes(value: str, separator: str) -> list[str]:
    """Split on a separator that is not inside a quoted-string.

    RFC 7230 quoted-strings may contain separators and backslash escapes, so a plain
    `str.split` turns `note="x, respond-async, y"` into preferences that were never sent.
    """
    parts: list[str] = []
    current: list[str] = []
    quoted = False
    escaped = False
    for char in value:
        if escaped:
            current.append(char)
            escaped = False
            continue
        if quoted and char == "\\":
            current.append(char)
            escaped = True
            continue
        if char == '"':
            quoted = not quoted
            current.append(char)
            continue
        if char == separator and not quoted:
            parts.append("".join(current))
            current = []
            continue
        current.append(char)
    parts.append("".join(current))
    return parts


def _unquote(value: str) -> str:
    value = value.strip()
    if len(value) >= 2 and value.startswith('"') and value.endswith('"'):
        inner = value[1:-1]
        unescaped: list[str] = []
        escaped = False
        for char in inner:
            if escaped:
                unescaped.append(char)
                escaped = False
            elif char == "\\":
                escaped = True
            else:
                unescaped.append(char)
        return "".join(unescaped)
    return value


def _prefer_tokens(prefer: str | None) -> dict[str, str | None]:
    """Parse an RFC 7240 `Prefer` header into lower-cased `token -> value` pairs.

    Two shapes have to survive. Each preference may carry its own parameters after a
    semicolon (`respond-async; foo=bar`), which are not part of the preference name or
    value. And any value or parameter may be a quoted-string containing commas and
    semicolons (`wait=1; note="x, respond-async, y"`), which must not be read as further
    preferences.
    """
    tokens: dict[str, str | None] = {}
    for part in _split_outside_quotes(prefer or "", ","):
        preference = _split_outside_quotes(part, ";")[0].strip()
        if not preference:
            continue
        name, _, value = preference.partition("=")
        tokens[name.strip().lower()] = _unquote(value) or None
    return tokens


def _accept_quality(accept: str | None, media_type: str) -> tuple[float, int]:
    """Return the client's `(quality, specificity)` for one media type.

    Specificity is 2 for an exact `type/subtype` match, 1 for `type/*` and 0 for `*/*`,
    so an explicit choice outranks a wildcard. Quality comes from the matching range's
    `q` parameter, where `q=0` means the client refuses that type
    (`application/json, text/event-stream;q=0`).
    """
    if not accept:
        return (0.0, -1)
    wanted_type, _, wanted_subtype = media_type.partition("/")
    best = (0.0, -1)
    for part in _split_outside_quotes(accept, ","):
        segments = [
            segment.strip() for segment in _split_outside_quotes(part, ";") if segment.strip()
        ]
        if not segments:
            continue
        candidate = segments[0].lower()
        quality = 1.0
        for parameter in segments[1:]:
            name, _, value = parameter.partition("=")
            if name.strip().lower() == "q":
                try:
                    quality = float(_unquote(value))
                except ValueError:
                    quality = 0.0
        candidate_type, _, candidate_subtype = candidate.partition("/")
        if candidate == f"{wanted_type}/{wanted_subtype}":
            specificity = 2
        elif candidate_type == wanted_type and candidate_subtype == "*":
            specificity = 1
        elif candidate == "*/*":
            specificity = 0
        else:
            continue
        if specificity > best[1] or (specificity == best[1] and quality > best[0]):
            best = (quality, specificity)
    return best


def _delivery_mode(accept: str | None, prefer_tokens: dict[str, str | None]) -> DeliveryMode:
    """Decide how the create call answers.

    - `Prefer: respond-async` (or `wait=0`) answers 202 at once; poll or follow `event_url`.
    - An `Accept` header that explicitly asks for `text/event-stream` streams the run's
      events on this very response. A bare `*/*`, which most HTTP clients send by default,
      does not count as asking, and `text/event-stream;q=0` refuses it outright. When the
      client accepts both JSON and SSE with equal weight, the server streams.
    - Otherwise the call waits for the terminal event and answers 200 with the result.
    """
    if "respond-async" in prefer_tokens or prefer_tokens.get("wait") == "0":
        return "async"
    stream_quality, stream_specificity = _accept_quality(accept, SSE_MEDIA_TYPE)
    json_quality, _ = _accept_quality(accept, "application/json")
    if stream_quality > 0 and stream_specificity >= 1 and stream_quality >= json_quality:
        return "events"
    return "sync"


def _wait_seconds(prefer_tokens: dict[str, str | None], maximum: float) -> float:
    raw = prefer_tokens.get("wait")
    if raw is None:
        return maximum
    try:
        requested = float(raw)
    except ValueError as exc:
        raise refusal(
            status.HTTP_400_BAD_REQUEST,
            "invalid_header",
            "Prefer: wait must be a number of seconds.",
            path="/header/Prefer",
        ) from exc
    return max(0.0, min(requested, maximum))


async def _wait_until_changed_or_draining(
    record: GenerationRecord, draining: asyncio.Event | None, timeout: float
) -> Literal["changed", "draining", "timeout"]:
    """Sleep until this run moves on, the service starts draining, or the timeout passes.

    Waiting on the record alone is not enough: a stream that is already parked for fifteen
    seconds would ignore `draining` until its own timeout expired, which is exactly how a
    provider that does not answer cancellation pins a shutdown.
    """
    waiters: dict[asyncio.Task[bool], str] = {
        asyncio.ensure_future(record.changed.wait()): "changed"
    }
    if draining is not None and not draining.is_set():
        waiters[asyncio.ensure_future(draining.wait())] = "draining"
    try:
        done, _ = await asyncio.wait(
            waiters.keys(), timeout=timeout, return_when=asyncio.FIRST_COMPLETED
        )
    finally:
        for waiter in waiters:
            waiter.cancel()
        await asyncio.gather(*waiters, return_exceptions=True)
    if not done:
        return "timeout"
    # A record change is the more informative wake-up when both fired together.
    outcomes = {waiters[task] for task in done}
    return "changed" if "changed" in outcomes else "draining"


async def _wait_for_terminal(record: GenerationRecord, timeout: float) -> bool:
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while record.status not in TERMINAL_STATUSES:
        remaining = deadline - loop.time()
        if remaining <= 0:
            return False
        record.changed.clear()
        if record.status in TERMINAL_STATUSES:
            return True
        try:
            await asyncio.wait_for(record.changed.wait(), timeout=min(remaining, 0.5))
        except TimeoutError:
            continue
    return True


async def _event_stream(request: Request, record: GenerationRecord, after: int) -> AsyncIterator[str]:
    """Replay this run's events, then follow it live until it reaches a terminal event.

    While the service is draining the wait shrinks: the run has already been asked to stop,
    so its terminal event is imminent, and holding the connection open would block the
    server from closing. A run that refuses to end still loses its stream rather than
    pinning the shutdown.
    """
    draining: asyncio.Event | None = getattr(request.app.state, "draining", None)
    cursor = after
    while True:
        pending = tuple(event for event in record.events if event.sequence > cursor)
        for event in pending:
            cursor = event.sequence
            payload = json.dumps(event.model_dump(mode="json"), separators=(",", ":"))
            yield f"id: {event.sequence}\nevent: {event.event}\ndata: {payload}\n\n"
        if record.status in TERMINAL_STATUSES:
            return
        if await request.is_disconnected():
            return

        record.changed.clear()
        if any(event.sequence > cursor for event in record.events):
            continue
        is_draining = draining is not None and draining.is_set()
        outcome = await _wait_until_changed_or_draining(
            record, draining, timeout=DRAINING_STREAM_TIMEOUT if is_draining else KEEP_ALIVE_SECONDS
        )
        if outcome == "timeout":
            if is_draining:
                return
            yield ": keep-alive\n\n"


def _run_not_found() -> HTTPException:
    return refusal(
        status.HTTP_404_NOT_FOUND, "run_not_found", "Generation not found.", path="/path/run_id"
    )


def _draining_refusal() -> HTTPException:
    return refusal(
        status.HTTP_503_SERVICE_UNAVAILABLE,
        "draining",
        "The service is shutting down and is not accepting new generations.",
        headers={"Retry-After": "1", "Connection": "close"},
    )


def require_idempotency_key(idempotency_key: str | None) -> str:
    if not idempotency_key:
        raise refusal(
            status.HTTP_400_BAD_REQUEST,
            "missing_header",
            "A bounded Idempotency-Key is required.",
            path="/header/Idempotency-Key",
        )
    if len(idempotency_key) > 160:
        raise refusal(
            status.HTTP_400_BAD_REQUEST,
            "invalid_header",
            "Idempotency-Key must be at most 160 characters.",
            path="/header/Idempotency-Key",
        )
    return idempotency_key


async def create_run(
    request: Request,
    body: RunRequest,
    principal: Principal,
    idempotency_key: str,
    *,
    accept: str | None,
    prefer: str | None,
    partial_ui: bool,
    engine: Literal["live", "offline"],
    wait_maximum: float,
    respond: Callable[[GenerationRecord], BaseModel],
) -> JSONResponse | StreamingResponse:
    """Create or replay a run and answer in the delivery the headers ask for.

    `respond` turns the record into the resource's operation body; the events stream
    whatever the run emitted.
    """
    prefer_tokens = _prefer_tokens(prefer)
    mode = _delivery_mode(accept, prefer_tokens)
    if partial_ui and mode == "sync":
        raise refusal(
            status.HTTP_400_BAD_REQUEST,
            "invalid_value",
            "partial_ui=true needs a stream: send Accept: text/event-stream or Prefer: respond-async.",
            path="/query/partial_ui",
        )
    draining: asyncio.Event | None = getattr(request.app.state, "draining", None)
    if draining is not None and draining.is_set():
        # A request can arrive at the route after the exit signal, for instance because its
        # body was still being uploaded. Creating a run here would start a
        # task that the shutdown sweep has already taken its snapshot of, so the service
        # would wait on work nobody is going to cancel.
        raise _draining_refusal()
    wait_seconds = _wait_seconds(prefer_tokens, wait_maximum)
    try:
        record, created = await request.app.state.generations.submit(
            body, principal, idempotency_key, partial_ui=partial_ui, engine=engine
        )
    except EngineNotConfigured as exc:
        raise refusal(
            status.HTTP_501_NOT_IMPLEMENTED,
            "engine_not_configured",
            "No model is configured on this deployment, so engine=live cannot run. Use "
            "engine=offline, or ask the operator to configure a model provider.",
            path="/query/engine",
        ) from exc
    except UnknownModelError as exc:
        raise refusal(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "unknown_model",
            str(exc),
            path="/model",
        ) from exc
    except ModelUnsupportedWithOffline as exc:
        raise refusal(
            status.HTTP_400_BAD_REQUEST,
            "unsupported_with_offline",
            str(exc),
            path="/model",
        ) from exc
    except IdempotencyConflict as exc:
        raise refusal(
            status.HTTP_409_CONFLICT,
            "idempotency_conflict",
            str(exc),
            path="/header/Idempotency-Key",
        ) from exc
    except PermissionError as exc:
        raise refusal(
            status.HTTP_403_FORBIDDEN,
            "catalog_not_allowed",
            str(exc),
            path="/render_target/catalog/id",
        ) from exc
    request.state.run_id = record.run_id
    if created:
        # The service checks draining while holding the same lock it uses to start tasks.
        # Waiting for that lock must not let a new task escape the shutdown sweep.
        started = await request.app.state.generations.start(record.run_id, draining=draining)
        if not started:
            raise _draining_refusal()

    if mode == "events":
        return StreamingResponse(
            _event_stream(request, record, -1),
            status_code=status.HTTP_200_OK,
            media_type=SSE_MEDIA_TYPE,
        )
    if mode == "sync":
        finished = await _wait_for_terminal(record, wait_seconds)
        if finished:
            return JSONResponse(respond(record).model_dump(mode="json"), status_code=status.HTTP_200_OK)
    return JSONResponse(respond(record).model_dump(mode="json"), status_code=status.HTTP_202_ACCEPTED)


async def find_run(
    request: Request, run_id: str, principal: Principal, product: Product
) -> GenerationRecord:
    """The caller's run of this resource, or 404: a Widget run is not found at a Report URL."""
    record: GenerationRecord | None = await request.app.state.generations.store.get(
        run_id, principal
    )
    if record is None or record.product != product:
        raise _run_not_found()
    return record


def stream_events(request: Request, record: GenerationRecord, last_event_id: str | None) -> StreamingResponse:
    try:
        after = int(last_event_id) if last_event_id is not None else -1
    except ValueError as exc:
        raise refusal(
            status.HTTP_400_BAD_REQUEST,
            "invalid_header",
            "Last-Event-ID must be an integer.",
            path="/header/Last-Event-ID",
        ) from exc
    return StreamingResponse(_event_stream(request, record, after), media_type=SSE_MEDIA_TYPE)


def request_cancellation(record: GenerationRecord) -> None:
    if record.status not in TERMINAL_STATUSES:
        record.cancellation.cancel()


__all__ = [
    "DRAINING_STREAM_TIMEOUT",
    "KEEP_ALIVE_SECONDS",
    "SSE_MEDIA_TYPE",
    "TERMINAL_STATUSES",
    "create_run",
    "find_run",
    "request_cancellation",
    "require_idempotency_key",
    "stream_events",
]
