"""Private browser-to-SDK relay for formal Widget and Report generation."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator, AsyncIterator, Awaitable, Callable, Mapping
from contextlib import suppress
from dataclasses import dataclass, replace
import json
import logging
import os
from typing import Any, ClassVar, cast
from urllib.parse import urlsplit

import anyio
from fastapi import APIRouter, Request
import httpx
from starlette.responses import JSONResponse, Response, StreamingResponse
from starlette.types import Receive, Scope, Send

from littlepress_foundation.contracts import (
    GenerateRequest,
    GenerationEvent,
)
from littlepress_integrations import (
    CloudGenerator,
    CloudHttpError,
    CloudProtocolError,
    CloudReportClient,
    Engine,
    HostActionError,
    HttpTransport,
    IdempotencyConflictError,
    ReportGenerationEvent,
    ReportGenerationRequest,
)

from littlepress_playground.sse import SSE_HEADERS
from littlepress_playground.studio_token import TOKEN_ENV
from littlepress_playground.widget_actions import WidgetActionRegistry, WidgetActionRequest


_WIDGET_RELAY_PATH = "/api/service/widget-generations/stream"
_REPORT_RELAY_PATH = "/api/service/report-generations/stream"
RelayEvent = GenerationEvent | ReportGenerationEvent
logger = logging.getLogger(__name__)


class CloudRelayConfigurationError(ValueError):
    """The private relay does not have enough safe server-side configuration."""


@dataclass(frozen=True, slots=True)
class CloudRelayConfig:
    """Where the API is and the token it takes. Without `api_token` the relay sends the
    Playground's own studio token (`LITTLEPRESS_TOKEN`), which is the same shared secret."""

    base_url: str | None
    api_token: str | None
    engine: str = "live"

    @classmethod
    def from_environment(cls, environment: Mapping[str, str] | None = None) -> CloudRelayConfig:
        values = os.environ if environment is None else environment
        return cls(
            base_url=values.get("LITTLEPRESS_PLAYGROUND_API_BASE_URL"),
            api_token=values.get(TOKEN_ENV),
            engine=values.get("LITTLEPRESS_PLAYGROUND_GENERATION_ENGINE", "live"),
        )

    def with_token(self, token: Callable[[], str] | None) -> CloudRelayConfig:
        if token is None or (self.api_token and self.api_token.strip()):
            return self
        return replace(self, api_token=token())

    def validated(self) -> tuple[str, str, Engine]:
        missing = [
            name
            for name, value in (
                ("LITTLEPRESS_PLAYGROUND_API_BASE_URL", self.base_url),
                (TOKEN_ENV, self.api_token),
            )
            if value is None or not value.strip()
        ]
        if missing:
            raise CloudRelayConfigurationError(
                "Set " + " and ".join(missing) + " before using Playground Cloud generation."
            )
        assert self.base_url is not None and self.api_token is not None
        base_url = self.base_url.strip().rstrip("/")
        parsed = urlsplit(base_url)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.netloc
            or parsed.path not in {"", "/"}
            or parsed.query
            or parsed.fragment
            or parsed.username is not None
            or parsed.password is not None
        ):
            raise CloudRelayConfigurationError(
                "LITTLEPRESS_PLAYGROUND_API_BASE_URL must be an HTTP(S) origin without "
                "credentials, a path, query, or fragment."
            )
        engine = self.engine.strip()
        if engine not in {"live", "offline"}:
            raise CloudRelayConfigurationError(
                "LITTLEPRESS_PLAYGROUND_GENERATION_ENGINE must be 'live' or 'offline'."
            )
        return base_url, self.api_token.strip(), cast(Engine, engine)


def _error_response(status: int, code: str, message: str, *, retryable: bool) -> JSONResponse:
    return JSONResponse(
        status_code=status,
        content={
            "error": {
                "code": code,
                "message": message,
                "retryable": retryable,
                "details": [],
            }
        },
    )


def _redact_text(value: str, secrets: tuple[str, ...]) -> str:
    redacted = value
    for secret in secrets:
        if secret:
            redacted = redacted.replace(secret, "[REDACTED]")
    # All formal free-text error and event-detail fields have a 500-character ceiling.
    # A short credential can make the replacement longer than the valid input.
    return redacted[:500]


def _redact_error_fields(error: dict[str, Any], secrets: tuple[str, ...]) -> dict[str, Any]:
    redacted = dict(error)
    message = redacted.get("message")
    if isinstance(message, str):
        redacted["message"] = _redact_text(message, secrets)
    details = redacted.get("details")
    if isinstance(details, list):
        redacted_details = []
        for item in details:
            if not isinstance(item, dict):
                redacted_details.append(item)
                continue
            redacted_item = dict(item)
            detail_message = redacted_item.get("message")
            if isinstance(detail_message, str):
                redacted_item["message"] = _redact_text(detail_message, secrets)
            redacted_details.append(redacted_item)
        redacted["details"] = redacted_details
    return redacted


def _cloud_http_error(error: CloudHttpError, secrets: tuple[str, ...]) -> JSONResponse:
    if error.status == 401:
        # The API refused the token the relay sent: a configuration problem on the studio's side,
        # so the page is not asked for its token again.
        logger.error("The API rejected the Playground token (HTTP 401); check %s on both services.", TOKEN_ENV)
        return _error_response(
            502,
            "upstream_gateway",
            "The generation service is unavailable right now. Try again later.",
            retryable=True,
        )
    if error.error is not None:
        content = _redact_error_fields(
            error.error.model_dump(mode="json", exclude_none=True), secrets
        )
        return JSONResponse(
            status_code=error.status,
            content={"error": content},
        )
    return _error_response(
        error.status,
        "upstream_http",
        f"The generation service returned HTTP {error.status} without a valid error body.",
        retryable=error.status == 429 or error.status >= 500,
    )


def _encode_event(event: RelayEvent, secrets: tuple[str, ...]) -> str:
    payload = event.model_dump(mode="json", exclude_none=True)
    detail = payload.get("detail")
    if isinstance(detail, str):
        payload["detail"] = _redact_text(detail, secrets)
    error = payload.get("error")
    if isinstance(error, dict):
        payload["error"] = _redact_error_fields(error, secrets)
    return (
        f"id: {event.sequence}\n"
        f"event: {event.event}\n"
        f"data: {json.dumps(payload, ensure_ascii=False, separators=(',', ':'))}\n\n"
    )


async def relay_response(events: AsyncIterator[RelayEvent]) -> Response:
    """Prefetch one SDK event, then keep the SDK iterator open for the browser stream."""
    return await _relay_response(events)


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


async def _cancel_and_drain(task: asyncio.Future[object]) -> None:
    """Finish cancellation even when Starlette's disconnect scope is cancelling this task."""
    with anyio.CancelScope(shield=True):
        if not task.done():
            task.cancel()
        with suppress(asyncio.CancelledError):
            await task


async def _close_relay_stream(stream: AsyncGenerator[RelayEvent, None]) -> None:
    """Let the SDK finish its bounded remote-cancel cleanup after a browser disconnect."""
    with anyio.CancelScope(shield=True):
        await stream.aclose()


class _DisconnectAwareStreamingResponse(StreamingResponse):
    """Stop the relay as soon as the browser leaves, even while the upstream is quiet.

    Starlette 1.x stops listening for ``http.disconnect`` when the server speaks ASGI
    spec 2.4 (Uvicorn does) and relies on ``send`` failing instead. The relay only sends
    when Cloud produces an event, so a closed tab would keep the Cloud run going until its
    next event. Listening for the disconnect cancels the body, whose ``finally`` closes the
    SDK stream and cancels the Cloud run.
    """

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            async with anyio.create_task_group() as task_group:

                async def stream_then_stop() -> None:
                    try:
                        await self.stream_response(send)
                    except OSError:
                        pass  # The browser left mid-send; the listener sees the disconnect too.
                    task_group.cancel_scope.cancel()

                task_group.start_soon(stream_then_stop)
                await self.listen_for_disconnect(receive)
                task_group.cancel_scope.cancel()
        except BaseExceptionGroup as group:
            error: BaseException = group
            while isinstance(error, BaseExceptionGroup) and len(error.exceptions) == 1:
                error = error.exceptions[0]
            raise error from None
        if self.background is not None:
            await self.background()


async def _relay_response(
    events: AsyncIterator[RelayEvent],
    *,
    is_disconnected: Callable[[], Awaitable[bool]] | None = None,
    secrets: tuple[str, ...] = (),
    before_send: Callable[[RelayEvent], Awaitable[None]] | None = None,
) -> Response:
    stream = cast(AsyncGenerator[RelayEvent, None], events)
    try:
        first_task: asyncio.Future[RelayEvent] = asyncio.ensure_future(anext(stream))
        if is_disconnected is None:
            first = await first_task
        else:
            stop_disconnect_check = asyncio.Event()
            disconnect_task = asyncio.create_task(
                _wait_for_disconnect(is_disconnected, stop_disconnect_check)
            )
            try:
                wait_tasks = {
                    cast(asyncio.Future[object], first_task),
                    cast(asyncio.Future[object], disconnect_task),
                }
                done, _ = await asyncio.wait(wait_tasks, return_when=asyncio.FIRST_COMPLETED)
                # A terminal event that arrived in the same turn wins over disconnect.
                if first_task in done:
                    first = first_task.result()
                elif disconnect_task.result():
                    await _cancel_and_drain(cast(asyncio.Future[object], first_task))
                    await _close_relay_stream(stream)
                    return Response(status_code=499)
                else:
                    first = await first_task
            except BaseException:
                await _cancel_and_drain(cast(asyncio.Future[object], first_task))
                raise
            finally:
                stop_disconnect_check.set()
                with anyio.CancelScope(shield=True):
                    await disconnect_task
    except CloudHttpError as exc:
        await _close_relay_stream(stream)
        return _cloud_http_error(exc, secrets)
    except httpx.TimeoutException:
        await _close_relay_stream(stream)
        return _error_response(
            504,
            "upstream_timeout",
            "The generation service did not answer before the timeout.",
            retryable=True,
        )
    except (CloudProtocolError, httpx.TransportError, StopAsyncIteration):
        await _close_relay_stream(stream)
        return _error_response(
            502,
            "upstream_gateway",
            "The Playground could not read a valid response from the generation service.",
            retryable=True,
        )
    except asyncio.CancelledError:
        await _close_relay_stream(stream)
        raise

    if before_send is not None:
        await before_send(first)

    async def body() -> AsyncIterator[str]:
        try:
            yield _encode_event(first, secrets)
            async for event in stream:
                if before_send is not None:
                    await before_send(event)
                yield _encode_event(event, secrets)
        finally:
            await _close_relay_stream(stream)

    return _DisconnectAwareStreamingResponse(
        body(), media_type="text/event-stream", headers=SSE_HEADERS
    )


def create_cloud_generation_router(
    config: CloudRelayConfig | None = None,
    *,
    transport: HttpTransport | None = None,
    action_registry: WidgetActionRegistry | None = None,
    token: Callable[[], str] | None = None,
) -> APIRouter:
    base_config = config or CloudRelayConfig.from_environment()
    router = APIRouter()
    actions = action_registry or WidgetActionRegistry()
    router.add_event_handler("shutdown", actions.close)

    def configuration_error(exc: CloudRelayConfigurationError) -> JSONResponse:
        return _error_response(503, "configuration", str(exc), retryable=False)

    async def final_usage(run_id: str, *, report: bool) -> Response:
        try:
            base_url, api_token, engine = base_config.with_token(token).validated()
        except CloudRelayConfigurationError as exc:
            return configuration_error(exc)
        client_type = CloudReportClient if report else CloudGenerator
        client = client_type(
            base_url=base_url,
            api_token=api_token,
            transport=transport,
            engine=engine,
        )
        try:
            usage = await client.get_final_usage(run_id)
        except CloudHttpError as exc:
            return _cloud_http_error(exc, (api_token,))
        except httpx.TimeoutException:
            return _error_response(
                504, "upstream_timeout", "Usage query timed out.", retryable=True
            )
        except (CloudProtocolError, httpx.TransportError):
            return _error_response(
                502,
                "upstream_gateway",
                "The service returned no valid usage summary.",
                retryable=True,
            )
        except ValueError:
            return _error_response(
                409, "usage_not_ready", "The run has not finished yet.", retryable=True
            )
        return JSONResponse(usage.model_dump(mode="json"))

    @router.get("/api/service/models")
    async def service_models() -> Response:
        """Return the deployment catalog without exposing its Cloud credential."""
        try:
            base_url, api_token, engine = base_config.with_token(token).validated()
        except CloudRelayConfigurationError as exc:
            return configuration_error(exc)
        client = CloudGenerator(
            base_url=base_url,
            api_token=api_token,
            transport=transport,
            engine=engine,
        )
        try:
            catalog = await client.list_models()
        except CloudHttpError as exc:
            return _cloud_http_error(exc, (api_token,))
        except httpx.TimeoutException:
            return _error_response(
                504,
                "upstream_timeout",
                "The model catalog query timed out.",
                retryable=True,
            )
        except (CloudProtocolError, httpx.TransportError):
            return _error_response(
                502,
                "upstream_gateway",
                "The service returned no valid model catalog.",
                retryable=True,
            )
        return JSONResponse(
            {
                "engine": engine,
                **catalog.model_dump(mode="json"),
            }
        )

    @router.get("/api/service/widget-generations/{run_id}/usage")
    async def widget_usage(run_id: str) -> Response:
        return await final_usage(run_id, report=False)

    @router.get("/api/service/report-generations/{run_id}/usage")
    async def report_usage(run_id: str) -> Response:
        return await final_usage(run_id, report=True)

    @router.post(_WIDGET_RELAY_PATH)
    async def stream_widget(request: QuestionOnlyGenerateRequest, http_request: Request) -> Response:
        try:
            base_url, api_token, engine = base_config.with_token(token).validated()
        except CloudRelayConfigurationError as exc:
            return configuration_error(exc)
        widget_client = CloudGenerator(
            base_url=base_url,
            api_token=api_token,
            transport=transport,
            headers={MATERIAL_FALLBACK_HEADER: MATERIAL_FALLBACK_MODEL},
            partial_ui=True,
            engine=engine,
        )

        async def remember_completed(event: RelayEvent) -> None:
            if isinstance(event, GenerationEvent) and event.event == "completed":
                # The completed result stays readable if every retained context is busy.
                # Its action then receives the same clear response as an expired card.
                try:
                    await actions.remember(request, event)
                except HostActionError as exc:
                    # Rendering a valid completed result must not depend on retaining the
                    # optional in-memory demo action context. Do not log request material.
                    logger.warning(
                        "Widget completed, but its demo action context was rejected (%s); "
                        "the result remains visible and its actions are unavailable.",
                        type(exc).__name__,
                    )

        return await _relay_response(
            widget_client.generate(request),
            is_disconnected=http_request.is_disconnected,
            secrets=(api_token,),
            before_send=remember_completed,
        )

    @router.post("/api/service/widget-generations/{run_id}/actions")
    async def invoke_widget_action(run_id: str, body: WidgetActionRequest) -> Response:
        try:
            result = await actions.dispatch(run_id, body)
        except LookupError as exc:
            return JSONResponse(status_code=404, content={"detail": str(exc)})
        except IdempotencyConflictError as exc:
            return JSONResponse(status_code=409, content={"detail": str(exc)})
        except OverflowError as exc:
            return JSONResponse(status_code=429, content={"detail": str(exc)})
        except HostActionError as exc:
            return JSONResponse(status_code=422, content={"detail": str(exc)})
        return JSONResponse(
            {
                "status": "simulated",
                "invocation_id": body.invocation_id,
                "action_name": body.action_name,
                "result": result,
            }
        )

    @router.post(_REPORT_RELAY_PATH)
    async def stream_report(request: ReportGenerationRequest, http_request: Request) -> Response:
        try:
            base_url, api_token, engine = base_config.with_token(token).validated()
        except CloudRelayConfigurationError as exc:
            return configuration_error(exc)
        report_client = CloudReportClient(
            base_url=base_url,
            api_token=api_token,
            transport=transport,
            headers={MATERIAL_FALLBACK_HEADER: MATERIAL_FALLBACK_MODEL},
            engine=engine,
        )
        return await _relay_response(
            report_client.stream(request, partial_ui=True),
            is_disconnected=http_request.is_disconnected,
            secrets=(api_token,),
        )

    return router


class QuestionOnlyGenerateRequest(GenerateRequest):
    """A Widget request as the Playground relays it: a question alone parses, and Cloud decides
    whether the model may supply its material (`MATERIAL_FALLBACK_HEADER`)."""

    material_required: ClassVar[bool] = False


#: Asks Cloud to answer a Report or Widget question that came without an answer or data from
#: the model's own knowledge (or clearly illustrative sample data) before building the result.
#: Not part of the partner API: the API honors it only with the live engine
#: (`server/api/src/littlepress_api/report/routes.py` and
#: `widget/routes.py`), so with the offline engine a question alone is still
#: `missing_material`.
MATERIAL_FALLBACK_HEADER = "X-LittlePress-Material-Fallback"
MATERIAL_FALLBACK_MODEL = "model"


__all__ = [
    "CloudRelayConfig",
    "CloudRelayConfigurationError",
    "WidgetActionRegistry",
    "WidgetActionRequest",
    "create_cloud_generation_router",
    "relay_response",
]
