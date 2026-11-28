"""Versioned HTTP/SSE Cloud Generator with an injectable transport."""

from __future__ import annotations

import asyncio
import codecs
from collections.abc import AsyncGenerator, AsyncIterator, Callable, Mapping
from dataclasses import dataclass
import json
from typing import Any, Literal, Protocol, TypeVar
from urllib.parse import quote, urlencode, urljoin, urlsplit

import anyio
import httpx
from pydantic import BaseModel, ConfigDict

from littlepress_foundation.contracts import (
    CONTRACT_VERSION,
    GenerateRequest,
    GenerationError,
    GenerationEvent,
    SurfaceArtifact,
    UsageSummary,
    validate_input_json,
)

# Cloud Run caps a request's lifetime and replaces instances on deploy; its guidance is
# that clients reconnect, so a closed stream is resumed rather than failed.
DEFAULT_MAX_RECONNECTS = 5
RECONNECT_BACKOFF_SECONDS = 0.25

# Allow 32 error details with 500-character paths and messages, including JSON escapes.
_ERROR_BODY_LIMIT_BYTES = 256 * 1024
_ERROR_MESSAGE_LIMIT = 500
_CANCEL_CLEANUP_TIMEOUT_SECONDS = 1.0

CLOUD_API_VERSION = "v1"
DEFAULT_GENERATION_PATH = "/v1/widget-generations"
DEFAULT_MODELS_PATH = "/v1/models"
_TERMINAL_RUN_STATUSES = frozenset({"completed", "failed", "cancelled"})


class CloudProtocolError(RuntimeError):
    """The Cloud response does not satisfy the public streaming contract."""


class CloudHttpError(RuntimeError):
    """The Cloud endpoint returned a non-successful HTTP status.

    ``error`` is the object Cloud sent, the same shape as a ``failed`` event's ``error``:
    ``code``, ``retryable``, ``retry_after_ms`` and ``details`` for a program to branch on.
    It is ``None`` when the body was not a Cloud error, for example a proxy's HTML page.
    """

    def __init__(self, status: int, message: str, *, error: GenerationError | None = None) -> None:
        super().__init__(message)
        self.status = status
        self.error = error


class ModelSummary(BaseModel):
    """One public model that this deployment accepts in a generation request."""

    model_config = ConfigDict(extra="ignore", frozen=True)

    id: str
    provider: str
    model: str


class ModelDefaults(BaseModel):
    """The model used when a Widget or Report request omits ``model``."""

    model_config = ConfigDict(extra="ignore", frozen=True)

    widget: str | None
    report: str | None


class ModelCatalog(BaseModel):
    """The public model choices and product defaults returned by ``GET /v1/models``."""

    model_config = ConfigDict(extra="ignore", frozen=True)

    models: tuple[ModelSummary, ...]
    defaults: ModelDefaults


class CatalogTarget(BaseModel):
    """One renderer target available to the current server credential."""

    model_config = ConfigDict(extra="ignore", frozen=True)

    id: str
    version: str
    protocol: str
    protocol_version: str


class _CatalogListResponse(BaseModel):
    model_config = ConfigDict(extra="ignore", frozen=True)

    catalogs: tuple[CatalogTarget, ...]


@dataclass(frozen=True, slots=True)
class HttpRequest:
    method: str
    url: str
    headers: Mapping[str, str]
    body: bytes


class HttpResponse(Protocol):
    status_code: int
    headers: Mapping[str, str]

    def aiter_bytes(self) -> AsyncIterator[bytes]:
        """Body chunks, with any `Content-Encoding` already decoded.

        Cloud compresses JSON and streamed events, so a transport that leaves gzip in
        place would hand the SSE parser bytes it cannot split into lines. `httpx` decodes
        by default; an injected transport has to do the same.
        """
        ...

    async def aclose(self) -> None: ...


class HttpTransport(Protocol):
    async def send(self, request: HttpRequest) -> HttpResponse: ...


class _HttpxResponse:
    def __init__(self, response: httpx.Response, client: httpx.AsyncClient) -> None:
        self._response = response
        self._client = client
        self.status_code = response.status_code
        self.headers: Mapping[str, str] = response.headers

    def aiter_bytes(self) -> AsyncIterator[bytes]:
        return self._response.aiter_bytes()

    async def aclose(self) -> None:
        await self._response.aclose()
        await self._client.aclose()


class HttpxTransport:
    """Default transport. A new client is scoped to each generation stream."""

    def __init__(self, *, timeout: float = 60.0) -> None:
        self._timeout = timeout

    async def send(self, request: HttpRequest) -> HttpResponse:
        client = httpx.AsyncClient(timeout=self._timeout)
        try:
            outbound = client.build_request(
                request.method,
                request.url,
                headers=request.headers,
                content=request.body,
            )
            response = await client.send(outbound, stream=True)
        except BaseException:
            await client.aclose()
            raise
        return _HttpxResponse(response, client)


def _stream_url(base_url: str, path: str) -> str:
    parsed = urlsplit(base_url)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError("Cloud base_url must be an absolute HTTP(S) URL.")
    return f"{base_url.rstrip('/')}/{path.lstrip('/')}"


def _linked_url(base_url: str, path: str, label: str) -> str:
    linked = urljoin(f"{base_url.rstrip('/')}/", path)
    base_parts = urlsplit(base_url)
    linked_parts = urlsplit(linked)
    if (linked_parts.scheme, linked_parts.netloc) != (base_parts.scheme, base_parts.netloc):
        raise CloudProtocolError(f"{label} must stay on the configured Cloud origin.")
    return linked


def _header(headers: Mapping[str, str], name: str) -> str | None:
    target = name.lower()
    return next((value for key, value in headers.items() if key.lower() == target), None)


def _take_lines(buffer: str, *, at_end: bool) -> tuple[list[str], str]:
    lines: list[str] = []
    start = 0
    index = 0
    while index < len(buffer):
        character = buffer[index]
        if character not in {"\r", "\n"}:
            index += 1
            continue
        if character == "\r" and index == len(buffer) - 1 and not at_end:
            break
        lines.append(buffer[start:index])
        if character == "\r" and index + 1 < len(buffer) and buffer[index + 1] == "\n":
            index += 1
        start = index + 1
        index += 1
    if at_end and start < len(buffer):
        lines.append(buffer[start:])
        start = len(buffer)
    return lines, buffer[start:]


async def _sse_data(response: HttpResponse) -> AsyncGenerator[str, None]:
    decoder = codecs.getincrementaldecoder("utf-8")()
    buffer = ""
    data_lines: list[str] = []

    def process_line(line: str) -> str | None:
        nonlocal data_lines
        if line == "":
            if not data_lines:
                return None
            payload = "\n".join(data_lines)
            data_lines = []
            return payload
        if line.startswith(":"):
            return None
        field, separator, value = line.partition(":")
        if separator and value.startswith(" "):
            value = value[1:]
        if field == "data":
            data_lines.append(value if separator else "")
        return None

    try:
        async for chunk in response.aiter_bytes():
            try:
                buffer += decoder.decode(chunk)
            except UnicodeDecodeError as exc:
                raise CloudProtocolError("Cloud SSE body is not valid UTF-8.") from exc
            lines, buffer = _take_lines(buffer, at_end=False)
            for line in lines:
                payload = process_line(line)
                if payload is not None:
                    yield payload
        try:
            buffer += decoder.decode(b"", final=True)
        except UnicodeDecodeError as exc:
            raise CloudProtocolError("Cloud SSE body ends with invalid UTF-8.") from exc
        lines, buffer = _take_lines(buffer, at_end=True)
        for line in lines:
            payload = process_line(line)
            if payload is not None:
                yield payload
        if data_lines:
            yield "\n".join(data_lines)
    finally:
        try:
            await response.aclose()
        except httpx.TransportError:
            # Closing is best effort and must not replace the read or protocol error.
            pass


async def _http_error(label: str, response: HttpResponse) -> CloudHttpError:
    """Turn a Cloud refusal into a `CloudHttpError` that keeps what Cloud said.

    Every Cloud refusal is `{"error": {"code", "message", ...}}`. Anything else (a proxy's
    HTML page, an empty body) is not a sentence Cloud wrote for the caller, so only the
    status code is reported. A message without the rest of the contract is still shown, but
    only an object that matches `GenerationError` is handed over for a program to branch on.
    """
    payload = await _error_payload(response)
    error = payload.get("error") if isinstance(payload, dict) else None
    raw = error.get("message") if isinstance(error, dict) else None
    message = raw[:_ERROR_MESSAGE_LIMIT] if isinstance(raw, str) and raw else None
    cloud_error: GenerationError | None = None
    if isinstance(error, dict):
        try:
            cloud_error = GenerationError.model_validate(error)
        except ValueError:
            cloud_error = None
    suffix = f": {message}" if message else "."
    return CloudHttpError(
        response.status_code,
        f"{label} failed with HTTP {response.status_code}{suffix}",
        error=cloud_error,
    )


def _is_retryable(error: CloudHttpError) -> bool:
    """Cloud says whether to retry; without a Cloud body, 429 and 5xx other than 501 are."""
    if error.error is not None:
        return error.error.retryable
    return error.status == 429 or (error.status >= 500 and error.status != 501)


async def _error_payload(response: HttpResponse) -> object:
    content = bytearray()
    try:
        async for chunk in response.aiter_bytes():
            if len(content) + len(chunk) > _ERROR_BODY_LIMIT_BYTES:
                return None
            content.extend(chunk)
    finally:
        await response.aclose()
    try:
        return json.loads(bytes(content))
    except (json.JSONDecodeError, UnicodeDecodeError):
        return None


async def _response_body(response: HttpResponse) -> bytes:
    content = bytearray()
    try:
        async for chunk in response.aiter_bytes():
            content.extend(chunk)
    finally:
        await response.aclose()
    return bytes(content)


@dataclass(frozen=True, slots=True)
class _RunOperation:
    run_id: str
    request_id: str
    event_url: str
    status_url: str


def _parse_operation(payload: object, request_id: str, request_label: str) -> _RunOperation:
    if not isinstance(payload, dict):
        raise CloudProtocolError("Cloud create response must be a generation operation object.")
    values: dict[str, str] = {}
    for field in ("run_id", "request_id", "event_url", "status_url"):
        value = payload.get(field)
        if not isinstance(value, str) or not value:
            raise CloudProtocolError(f"Cloud create response is missing {field}.")
        values[field] = value
    if values["request_id"] != request_id:
        raise CloudProtocolError(f"Cloud operation request_id does not match the {request_label}.")
    return _RunOperation(
        run_id=values["run_id"],
        request_id=values["request_id"],
        event_url=values["event_url"],
        status_url=values["status_url"],
    )


# Transport failures after which nobody knows whether the request arrived. A malformed URL
# or an unsupported scheme fails the same way every time, so it is not among them.
_NO_ANSWER = (httpx.TimeoutException, httpx.NetworkError, httpx.RemoteProtocolError)


class _RunEvent(Protocol):
    """The run-shell fields every Cloud event carries, Widget or Report."""

    @property
    def event(self) -> str: ...

    @property
    def request_id(self) -> str: ...

    @property
    def run_id(self) -> str: ...

    @property
    def sequence(self) -> int: ...


EventT = TypeVar("EventT", bound=_RunEvent)


class _CloudRuns:
    """The run shell both Cloud resources share.

    Create the run with ``Prefer: respond-async``, follow its ``event_url`` (resuming with
    ``Last-Event-ID`` after an early close, a transport failure or a retryable HTTP error),
    check correlation and ordering, and ask Cloud to cancel the run when the caller stops
    before a terminal event. Widget and Report differ only in the request body and the
    event type, which the caller passes in.
    """

    def __init__(
        self,
        *,
        base_url: str,
        api_token: str | None,
        transport: HttpTransport | None,
        headers: Mapping[str, str] | None,
        max_reconnects: int,
    ) -> None:
        if (
            not isinstance(max_reconnects, int)
            or isinstance(max_reconnects, bool)
            or max_reconnects < 0
        ):
            raise ValueError("max_reconnects must be a non-negative integer.")
        self.base_url = base_url
        self._api_token = api_token
        self.transport = transport or HttpxTransport()
        self._headers = dict(headers or {})
        self._max_reconnects = max_reconnects

    def url(self, path: str, query: Mapping[str, str] | None = None) -> str:
        url = _stream_url(self.base_url, path)
        if query:
            url = f"{url}?{urlencode(dict(query))}"
        return url

    def headers(self) -> dict[str, str]:
        common = {**self._headers, "X-LittlePress-Contract-Version": CONTRACT_VERSION}
        if self._api_token:
            common["Authorization"] = f"Bearer {self._api_token}"
        return common

    async def list_models(self) -> ModelCatalog:
        """Return the deployment's public model choices and product defaults."""
        response = await self.transport.send(
            HttpRequest(
                method="GET",
                url=self.url(DEFAULT_MODELS_PATH),
                headers={**self.headers(), "Accept": "application/json"},
                body=b"",
            )
        )
        if not 200 <= response.status_code < 300:
            raise await _http_error("Cloud models query", response)
        try:
            payload = json.loads(await _response_body(response))
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise CloudProtocolError("Cloud models query is not valid JSON.") from exc
        try:
            return ModelCatalog.model_validate(payload)
        except ValueError as exc:
            raise CloudProtocolError("Cloud models query has an invalid response.") from exc

    async def list_catalogs(self) -> tuple[CatalogTarget, ...]:
        """Return renderer targets available to the current server credential."""
        response = await self.transport.send(
            HttpRequest(
                method="GET",
                url=self.url("/v1/catalogs"),
                headers={**self.headers(), "Accept": "application/json"},
                body=b"",
            )
        )
        if not 200 <= response.status_code < 300:
            raise await _http_error("Cloud catalogs query", response)
        try:
            payload = json.loads(await _response_body(response))
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise CloudProtocolError("Cloud catalogs query is not valid JSON.") from exc
        try:
            return _CatalogListResponse.model_validate(payload).catalogs
        except ValueError as exc:
            raise CloudProtocolError("Cloud catalogs query has an invalid response.") from exc

    async def cancel(self, status_url: str) -> None:
        """Ask Cloud to stop the run at ``status_url`` (absolute, on the configured origin).

        Cancelling is cooperative: a model call already sent runs to its end and is billed.
        """
        response = await self.transport.send(
            HttpRequest(
                method="POST",
                url=f"{status_url}/cancel",
                headers={**self.headers(), "Accept": "application/json"},
                body=b"",
            )
        )
        if response.status_code < 200 or response.status_code >= 300:
            raise await _http_error("Cloud cancel request", response)
        await response.aclose()

    async def _cancel_after_stream_exit(self, status_url: str) -> None:
        """Give cooperative cancellation one bounded chance after the caller stops.

        ASGI servers cancel the task that owns a streaming response when its client
        disconnects. The nested shield lets this cleanup reach Cloud without delaying that
        cancelled caller for more than one second.
        """
        with anyio.move_on_after(_CANCEL_CLEANUP_TIMEOUT_SECONDS, shield=True):
            try:
                await self.cancel(status_url)
            except Exception:
                pass

    async def get_final_usage(
        self, *, resource_url: str, run_id: str, resource_label: str
    ) -> UsageSummary:
        """Read validated usage after a Widget or Report run reaches a terminal state."""
        response = await self.transport.send(
            HttpRequest(
                method="GET",
                url=f"{resource_url}/{quote(run_id, safe='')}",
                headers={**self.headers(), "Accept": "application/json"},
                body=b"",
            )
        )
        if not 200 <= response.status_code < 300:
            raise await _http_error(f"Cloud {resource_label} query", response)
        try:
            payload = json.loads(await _response_body(response))
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise CloudProtocolError(f"Cloud {resource_label} query is not valid JSON.") from exc
        if not isinstance(payload, dict) or payload.get("run_id") != run_id:
            raise CloudProtocolError(
                f"Cloud {resource_label} query run_id does not match the requested run."
            )
        status = payload.get("status")
        if not isinstance(status, str):
            raise CloudProtocolError(
                f"Cloud {resource_label} query has an invalid operation status."
            )
        if status in {"accepted", "running"}:
            raise ValueError(
                f"Final usage is unavailable while the Cloud {resource_label} run is "
                f"{status}. Wait for a terminal event before querying it."
            )
        if status not in _TERMINAL_RUN_STATUSES:
            raise CloudProtocolError(
                f"Cloud {resource_label} query has an invalid operation status."
            )
        try:
            return UsageSummary.model_validate(payload.get("usage"))
        except ValueError as exc:
            raise CloudProtocolError(
                f"Cloud {resource_label} query has no valid usage summary."
            ) from exc

    async def follow(
        self,
        *,
        create_url: str,
        body: bytes,
        request_id: str,
        parse: Callable[[str], EventT],
        request_label: str,
        event_label: str,
    ) -> AsyncGenerator[EventT, None]:
        common_headers = self.headers()
        create_request = HttpRequest(
            method="POST",
            url=create_url,
            headers={
                **common_headers,
                "Accept": "application/json",
                "Content-Type": "application/json",
                "Idempotency-Key": request_id,
                # Answer 202 at once; the events are read from event_url below.
                "Prefer": "respond-async",
            },
            body=body,
        )
        sent = 0
        while True:
            try:
                create_response = await self.transport.send(create_request)
                if create_response.status_code < 200 or create_response.status_code >= 300:
                    raise await _http_error("Cloud generation request", create_response)
                # The body is streamed, so the connection can still drop after the status line.
                create_body = await _response_body(create_response)
                break
            except _NO_ANSWER:
                # No complete answer came back, so Cloud may or may not have created the run.
                # The same request with the same Idempotency-Key finds that run rather than
                # starting a second one, so it is sent again. A caller that retried with a new
                # request_id instead could pay for two runs.
                sent += 1
                if sent > self._max_reconnects:
                    raise
                await asyncio.sleep(min(RECONNECT_BACKOFF_SECONDS * sent, 2.0))
        try:
            operation = _parse_operation(json.loads(create_body), request_id, request_label)
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise CloudProtocolError("Cloud create response is not valid JSON.") from exc

        event_url = _linked_url(self.base_url, operation.event_url, "event_url")
        status_url = _linked_url(self.base_url, operation.status_url, "status_url")
        terminal = False
        previous_sequence: int | None = None
        attempts = 0
        try:
            # A closed stream is expected rather than exceptional. Cloud Run caps how long
            # one request may live and replaces instances on deploy, and its guidance is that
            # clients reconnect. Resume from the last delivered sequence; the server can
            # replay only events it retained, which may be terminal-only after a restart.
            while not terminal:
                headers = {**common_headers, "Accept": "text/event-stream"}
                if previous_sequence is not None:
                    headers["Last-Event-ID"] = str(previous_sequence)
                try:
                    response = await self.transport.send(
                        HttpRequest(method="GET", url=event_url, headers=headers, body=b"")
                    )
                except httpx.TransportError as exc:
                    attempts = await _wait_before_reconnect(
                        attempts,
                        self._max_reconnects,
                        "Cloud SSE transport failed",
                        exc,
                    )
                    continue
                if response.status_code < 200 or response.status_code >= 300:
                    # The run is still going. Cancelling it over a temporary error would leave
                    # the caller nothing to come back to, so treat it like an early close.
                    error = await _http_error("Cloud event stream", response)
                    if not _is_retryable(error):
                        raise error
                    attempts = await _wait_before_reconnect(
                        attempts,
                        self._max_reconnects,
                        "Cloud event stream answered a retryable HTTP error",
                        error,
                        retry_after_ms=error.error.retry_after_ms if error.error else None,
                    )
                    continue
                content_type = (_header(response.headers, "content-type") or "").lower()
                if not content_type.startswith("text/event-stream"):
                    await response.aclose()
                    received = content_type or "no content type"
                    raise CloudProtocolError(
                        f"Cloud response must be text/event-stream, received {received}."
                    )

                try:
                    stream = _sse_data(response)
                    try:
                        async for data in stream:
                            if terminal:
                                raise CloudProtocolError(
                                    "Cloud stream sent an event after a terminal event."
                                )
                            try:
                                event = parse(data)
                            except ValueError as exc:
                                raise CloudProtocolError(
                                    f"Cloud SSE data is not a valid {event_label}: {exc}"
                                ) from exc
                            if event.request_id != request_id:
                                raise CloudProtocolError(
                                    f"Cloud event request_id does not match the {request_label}."
                                )
                            if event.run_id != operation.run_id:
                                raise CloudProtocolError(
                                    "Cloud event run_id does not match the generation operation."
                                )
                            if (
                                previous_sequence is not None
                                and event.sequence <= previous_sequence
                            ):
                                raise CloudProtocolError(
                                    "Cloud event sequence must strictly increase."
                                )
                            previous_sequence = event.sequence
                            terminal = event.event in {"completed", "failed", "cancelled"}
                            yield event
                    finally:
                        await stream.aclose()
                except httpx.TransportError as exc:
                    attempts = await _wait_before_reconnect(
                        attempts,
                        self._max_reconnects,
                        "Cloud SSE transport failed",
                        exc,
                    )
                    continue

                if terminal:
                    break
                attempts = await _wait_before_reconnect(
                    attempts,
                    self._max_reconnects,
                    "Cloud SSE stream ended before a terminal event",
                )
        finally:
            if not terminal:
                await self._cancel_after_stream_exit(status_url)


Engine = Literal["live", "offline"]


class CloudGenerator:
    """Foundation Generator backed by LittlePress Cloud."""

    def __init__(
        self,
        *,
        base_url: str,
        api_token: str | None = None,
        transport: HttpTransport | None = None,
        generation_path: str = DEFAULT_GENERATION_PATH,
        headers: Mapping[str, str] | None = None,
        partial_ui: bool = False,
        max_reconnects: int = DEFAULT_MAX_RECONNECTS,
        engine: Engine | None = None,
    ) -> None:
        """``partial_ui=True`` asks Cloud to also emit partial artifacts as sections complete.

        They arrive as ``progress`` events (stage ``streaming``); the validated surface still
        ends the run.

        An early EOF, a transport failure or a retryable HTTP error on the event stream (429,
        5xx) before a terminal event is resumed: the client reconnects with ``Last-Event-ID``
        set to the last sequence it saw, up to ``max_reconnects`` times. Protocol errors,
        other HTTP errors, and caller cancellation are not retried. Cloud Run asks clients to
        reconnect because it caps how long one request may live and replaces instances on
        deploy. ``max_reconnects=0`` fails immediately.

        ``engine="offline"`` asks for the deterministic engine: no model call and no cost, for
        your own tests and CI. Leave it unset for the deployment's model.
        """
        self._runs = _CloudRuns(
            base_url=base_url,
            api_token=api_token,
            transport=transport,
            headers=headers,
            max_reconnects=max_reconnects,
        )
        query: dict[str, str] = {}
        if partial_ui:
            query["partial_ui"] = "true"
        if engine is not None:
            query["engine"] = engine
        self._generation_url = self._runs.url(generation_path)
        self._create_url = self._runs.url(generation_path, query)

    def generate(self, request: GenerateRequest) -> AsyncIterator[GenerationEvent]:
        """Create a run and yield its events.

        ``request.request_id`` is also the ``Idempotency-Key``, so it names one attempt:
        sending it again returns that run, even one that failed. To generate again, send a
        new ``request_id``.
        """
        try:
            # The request's own class: the contract's refuses a question alone, as Cloud does.
            # Our Playground relays one with a subclass that lets it through
            # (littlepress_playground.cloud_generation), and Cloud then decides.
            validated = type(request).model_validate(request.model_dump(mode="json"))
        except ValueError as exc:
            raise CloudProtocolError(f"GenerateRequest is invalid: {exc}") from exc
        return self._runs.follow(
            create_url=self._create_url,
            body=validated.model_dump_json(exclude_none=True).encode(),
            request_id=validated.request_id,
            parse=GenerationEvent.model_validate_json,
            request_label="GenerateRequest",
            event_label="GenerationEvent",
        )

    async def list_models(self) -> ModelCatalog:
        """Return model IDs accepted by this deployment and both product defaults."""
        return await self._runs.list_models()

    async def list_catalogs(self) -> tuple[CatalogTarget, ...]:
        """Return renderer targets available to this server credential."""
        return await self._runs.list_catalogs()

    async def get_final_usage(self, run_id: str) -> UsageSummary:
        """Return the server's usage summary after this run reaches a terminal event."""
        return await self._runs.get_final_usage(
            resource_url=self._generation_url,
            run_id=run_id,
            resource_label="Widget generation",
        )

    async def get_artifact(self, request: GenerateRequest | str, run_id: str) -> SurfaceArtifact:
        """Get the latest complete committed artifact after a lost refresh response.

        ``request`` is the ``GenerateRequest`` or only its ``request_id``: the query checks
        nothing else, and a LangGraph card keeps only the id.
        """
        request_id = request if isinstance(request, str) else request.request_id
        response = await self._runs.transport.send(
            HttpRequest(
                method="GET",
                url=f"{self._generation_url}/{quote(run_id, safe='')}",
                headers={**self._runs.headers(), "Accept": "application/json"},
                body=b"",
            )
        )
        if not 200 <= response.status_code < 300:
            raise await _http_error("Cloud generation query", response)
        try:
            payload = json.loads(await _response_body(response))
            if (
                not isinstance(payload, dict)
                or payload.get("run_id") != run_id
                or payload.get("request_id") != request_id
            ):
                raise CloudProtocolError(
                    "Cloud query correlation does not match the request and run."
                )
            artifact = SurfaceArtifact.model_validate(payload.get("artifact"))
        except ValueError as exc:
            raise CloudProtocolError("Cloud query has no valid complete SurfaceArtifact.") from exc
        if artifact.request_id != request_id or artifact.run_id != run_id:
            raise CloudProtocolError(
                "Cloud artifact correlation does not match the request and run."
            )
        return artifact

    async def update_data(
        self, request: GenerateRequest, run_id: str, data: Any
    ) -> SurfaceArtifact:
        """Refresh raw JSON and return the full artifact for ``HostBridge.attach()``.

        A network failure may happen after the server committed. Recover with
        ``get_artifact()`` before retrying the write; refresh has no exactly-once promise.
        """
        request_id = request.request_id
        try:
            validate_input_json({"data": data})
            body = json.dumps(
                {"data": data}, ensure_ascii=False, separators=(",", ":"), allow_nan=False
            ).encode()
            if len(body) > 1024 * 1024:
                raise ValueError("The complete refresh JSON exceeds 1 MiB.")
        except (ValueError, TypeError) as exc:
            raise CloudProtocolError(
                "Replacement data must be valid JSON within 1 MiB and 200 container levels."
            ) from exc
        response = await self._runs.transport.send(
            HttpRequest(
                method="POST",
                url=f"{self._generation_url}/{quote(run_id, safe='')}/data-updates",
                headers={
                    **self._runs.headers(),
                    "Accept": "application/json",
                    "Content-Type": "application/json",
                },
                body=body,
            )
        )
        if not 200 <= response.status_code < 300:
            raise await _http_error("Cloud data update", response)
        try:
            update = json.loads(await _response_body(response))
        except ValueError as exc:
            raise CloudProtocolError("Cloud data update is not valid JSON.") from exc
        if (
            not isinstance(update, dict)
            or update.get("run_id") != run_id
            or update.get("request_id") != request_id
            or type(update.get("revision")) is not int
        ):
            raise CloudProtocolError("Cloud data update correlation or revision is invalid.")
        artifact = await self.get_artifact(request_id, run_id)
        if artifact.surface_id != str(update.get("surface_id")) or (
            artifact.revision < update["revision"]
        ):
            raise CloudProtocolError("Cloud query did not return the committed surface revision.")
        return artifact


async def _wait_before_reconnect(
    attempts: int,
    max_reconnects: int,
    reason: str,
    cause: Exception | None = None,
    retry_after_ms: int | None = None,
) -> int:
    next_attempt = attempts + 1
    if next_attempt > max_reconnects:
        error = CloudProtocolError(
            f"{reason}, and reconnecting {max_reconnects} time(s) did not reach a terminal event."
        )
        if cause is not None:
            raise error from cause
        raise error
    await asyncio.sleep(
        max(min(RECONNECT_BACKOFF_SECONDS * next_attempt, 2.0), (retry_after_ms or 0) / 1000)
    )
    return next_attempt


__all__ = [
    "CLOUD_API_VERSION",
    "DEFAULT_GENERATION_PATH",
    "DEFAULT_MODELS_PATH",
    "CloudGenerator",
    "CatalogTarget",
    "Engine",
    "CloudHttpError",
    "CloudProtocolError",
    "HttpRequest",
    "HttpResponse",
    "HttpTransport",
    "HttpxTransport",
    "ModelCatalog",
    "ModelDefaults",
    "ModelSummary",
]
