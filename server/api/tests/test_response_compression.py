"""Compression has to leave an SSE stream readable as it is written.

The failure this file exists for is not "the bytes are bigger": it is a compressor that
holds a small chunk until the next one arrives. A client that sees no bytes for longer than
its patience treats the stream as dead, reconnects, and every reconnect replays events. The
`: keep-alive` comment this service emits every 15 seconds is exactly the kind of chunk that
gets swallowed, so the tests below assert on the bytes that reached the client while the app
is still blocked mid-stream — not on the decompressed body of a finished response.

`TestClient` cannot see this: it reads the whole response before decoding. The first test
therefore drives the ASGI interface directly.
"""

from __future__ import annotations

import asyncio
import gzip
import zlib
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient
from starlette.datastructures import Headers
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from littlepress_api.api.compression import (
    MIN_JSON_BYTES,
    ResponseCompressionMiddleware,
    accepts_gzip,
)


HEARTBEAT = b": keep-alive\n\n"
EVENT = b'id: 1\nevent: progress\ndata: {"sequence":1}\n\n'


def _request_receiver() -> Receive:
    """Deliver one empty request, then wait without simulating a disconnect."""
    request_sent = False
    disconnected = asyncio.Event()

    async def receive() -> Message:
        nonlocal request_sent
        if not request_sent:
            request_sent = True
            return {"type": "http.request", "body": b"", "more_body": False}
        await disconnected.wait()
        return {"type": "http.disconnect"}

    return receive


# ---------------------------------------------------------------------------
# Negotiation
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    "header, expected, why",
    [
        (["gzip"], True, "plain"),
        (["gzip, deflate, br, zstd"], True, "what a browser sends"),
        (["GZIP"], True, "coding names are case-insensitive"),
        (["gzip;q=1.0, deflate;q=0.5"], True, "explicit top quality"),
        (["gzip;q=0.5"], False, "identity is still acceptable at q=1, so gzip is second"),
        (["gzip;q=0"], False, "refused"),
        (["gzip;q=0.0"], False, "refused"),
        (["gzip;q=2"], False, "a qvalue above 1 is invalid, not a strong yes"),
        (["gzip;q=abc"], False, "unparsable qvalue is a refusal"),
        (["gzip;q=1e0"], False, "no exponent in the grammar"),
        (["gzip;q=+1"], False, "no sign in the grammar"),
        (["gzip;q=.5"], False, "a leading digit is required"),
        (["gzip;q=1.0000"], False, "at most three decimals"),
        (["gzip;q=1.000"], True, "exactly three decimals is still 1"),
        (["gzip;q=0;q=1"], False, "two qualities for one coding is not a yes"),
        (["gzip;q=1;x=y"], True, "other accept-params are extensions, not refusals"),
        (["gzip ; q=0"], False, "whitespace around the parameter"),
        (["gzip;q=0, gzip"], False, "duplicate with conflicting quality: lowest wins"),
        (["identity"], False, "identity only"),
        (["*"], True, "wildcard with nothing more specific"),
        (["*, gzip;q=0"], False, "wildcard loses to an explicit refusal"),
        ([], False, "no header"),
        ([""], False, "empty header"),
    ],
)
def test_accepts_gzip(header: list[str], expected: bool, why: str) -> None:
    assert accepts_gzip(header) is expected, why


# ---------------------------------------------------------------------------
# The flush invariant
# ---------------------------------------------------------------------------

def _sse_app(gate: asyncio.Event) -> ASGIApp:
    async def app(scope: Scope, receive: Receive, send: Send) -> None:
        await send(
            {
                "type": "http.response.start",
                "status": 200,
                "headers": [(b"content-type", b"text/event-stream; charset=utf-8")],
            }
        )
        await send(
            {"type": "http.response.body", "body": HEARTBEAT, "more_body": True}
        )
        await gate.wait()  # the run is still working; nothing else is written yet
        await send({"type": "http.response.body", "body": EVENT, "more_body": False})

    return app


async def _first_body_chunk(middleware_factory: Callable[[ASGIApp], ASGIApp]) -> bytes:
    """Return the first body chunk the client would receive, while the app is blocked."""
    gate = asyncio.Event()
    first: asyncio.Future[bytes] = asyncio.get_running_loop().create_future()

    async def send(message: Message) -> None:
        if message["type"] == "http.response.body" and not first.done():
            first.set_result(message.get("body", b""))

    scope = _http_scope()

    receive = _request_receiver()

    app = middleware_factory(_sse_app(gate))

    async def drive() -> None:
        await app(scope, receive, send)

    task = asyncio.create_task(drive())
    try:
        return await asyncio.wait_for(asyncio.shield(first), timeout=2.0)
    finally:
        gate.set()
        await asyncio.wait_for(task, timeout=5.0)


async def _test_sse_heartbeat_is_readable_while_the_stream_is_still_open() -> None:
    """The first chunk decodes to the heartbeat before the second chunk exists.

    This is the regression. Starlette 0.38.6's `GZipMiddleware` sends only the gzip header
    here (measured: 10 bytes, decoding to `b""`), so the assertion fails under it and passes
    under `ResponseCompressionMiddleware`. Anyone who replaces this middleware with the
    stock one gets a red test instead of a stalled stream in production.
    """
    chunk = await _first_body_chunk(ResponseCompressionMiddleware)

    decoder = zlib.decompressobj(zlib.MAX_WBITS | 16)
    assert decoder.decompress(chunk) == HEARTBEAT


@pytest.mark.parametrize(
    "chunks, expected",
    [
        ((HEARTBEAT, EVENT), HEARTBEAT + EVENT),
        # Starlette and uvicorn end a stream with an empty `more_body=False` chunk. Without
        # `Z_FINISH` the decoder never reaches `eof`, and a truncated gzip member looks like
        # a broken response even though every event arrived.
        ((HEARTBEAT, b""), HEARTBEAT),
    ],
    ids=["two-events", "empty-final-chunk"],
)
def test_sse_stream_round_trips_after_the_last_chunk(
    chunks: tuple[bytes, ...], expected: bytes
) -> None:
    sent: list[bytes] = []
    headers: dict[bytes, bytes] = {}

    async def send(message: Message) -> None:
        if message["type"] == "http.response.start":
            headers.update(message["headers"])
        elif message["type"] == "http.response.body":
            sent.append(message.get("body", b""))

    payloads = list(chunks)

    async def app(scope: Scope, receive: Receive, send: Send) -> None:
        # A route that sets a length would be wrong once the bytes are compressed.
        await send(
            {
                "type": "http.response.start",
                "status": 200,
                "headers": [
                    (b"content-type", b"text/event-stream"),
                    (b"content-length", b"9999"),
                ],
            }
        )
        for index, payload in enumerate(payloads):
            await send(
                {
                    "type": "http.response.body",
                    "body": payload,
                    "more_body": index < len(payloads) - 1,
                }
            )

    async def drive() -> None:
        await ResponseCompressionMiddleware(app)(_http_scope(), _request_receiver(), send)

    asyncio.run(drive())

    decoder = zlib.decompressobj(zlib.MAX_WBITS | 16)
    restored = decoder.decompress(b"".join(sent)) + decoder.flush()
    assert restored == expected
    assert decoder.eof, "the gzip member was never finished"
    assert headers[b"content-encoding"] == b"gzip"
    assert b"content-length" not in headers
    # `Vary` describes the resource, so it appears once even across the compressed stream.
    assert headers[b"vary"].decode().lower().count("accept-encoding") == 1


# ---------------------------------------------------------------------------
# JSON
# ---------------------------------------------------------------------------

def _json_app(
    payload: bytes, status: int = 200, media: bytes = b"application/json"
) -> ASGIApp:
    async def app(scope: Scope, receive: Receive, send: Send) -> None:
        await send(
            {
                "type": "http.response.start",
                "status": status,
                "headers": [(b"content-type", media)],
            }
        )
        await send(
            {"type": "http.response.body", "body": payload, "more_body": False}
        )

    return app


async def _run(app: ASGIApp, *, accept: bytes = b"gzip") -> tuple[bytes, dict[bytes, bytes]]:
    body: list[bytes] = []
    headers: dict[bytes, bytes] = {}

    async def send(message: Message) -> None:
        if message["type"] == "http.response.start":
            headers.update(message["headers"])
        elif message["type"] == "http.response.body":
            body.append(message.get("body", b""))

    scope = _http_scope(accept)

    receive = _request_receiver()

    await ResponseCompressionMiddleware(app)(scope, receive, send)
    return b"".join(body), headers



async def _test_json_without_negotiation_is_untouched() -> None:
    payload = b'{"items":[' + b",".join(b'"row-%d"' % i for i in range(400)) + b"]}"

    body, headers = await _run(_json_app(payload), accept=b"gzip;q=0")

    assert b"content-encoding" not in headers
    assert body == payload
    # Large enough to be compressed for another client, so this identity copy needs `Vary`.
    assert b"accept-encoding" in headers[b"vary"].lower()


async def _test_already_encoded_response_is_not_encoded_twice() -> None:
    """A response that arrives with `Content-Encoding` keeps its own encoding."""
    payload = b'{"items":[' + b",".join(b'"row-%d"' % i for i in range(400)) + b"]}"

    async def app(scope: Scope, receive: Receive, send: Send) -> None:
        await send(
            {
                "type": "http.response.start",
                "status": 200,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"content-encoding", b"br"),
                ],
            }
        )
        await send({"type": "http.response.body", "body": payload, "more_body": False})

    body, headers = await _run(app)

    assert headers[b"content-encoding"] == b"br"
    assert body == payload




async def _test_non_json_media_type_is_not_compressed() -> None:
    payload = b"x" * (MIN_JSON_BYTES * 2)

    body, headers = await _run(_json_app(payload, media=b"text/plain"))

    assert b"content-encoding" not in headers
    assert body == payload




def await_run(app: ASGIApp, *, accept: bytes = b"gzip") -> tuple[bytes, dict[bytes, bytes]]:
    """Sync wrapper for `_run`, so the sync tests below can call it inline."""
    return asyncio.run(_run(app, accept=accept))


# The repository runs async tests through `asyncio.run` rather than pytest-asyncio, so each
# case above is an `async def _test_*` with a sync entry point here.
def test_sse_heartbeat_is_readable_while_the_stream_is_still_open() -> None:
    asyncio.run(_test_sse_heartbeat_is_readable_while_the_stream_is_still_open())


@pytest.mark.parametrize("media", [b"application/json", b"application/problem+json"])
def test_large_json_is_compressed(media: bytes) -> None:
    """A JSON body over the floor is compressed, and its length is rewritten.

    The fixture carries the *uncompressed* `Content-Length` on purpose: advertising that
    number while sending fewer bytes makes the client wait for a body that never arrives.
    """
    payload = b'{"items":[' + b",".join(b'"row-%d"' % i for i in range(400)) + b"]}"
    assert len(payload) >= MIN_JSON_BYTES

    async def app(scope: Scope, receive: Receive, send: Send) -> None:
        await send(
            {
                "type": "http.response.start",
                "status": 200,
                "headers": [
                    (b"content-type", media),
                    (b"content-length", str(len(payload)).encode()),
                ],
            }
        )
        await send({"type": "http.response.body", "body": payload, "more_body": False})

    body, headers = await_run(app)

    assert headers[b"content-encoding"] == b"gzip"
    assert gzip.decompress(body) == payload
    assert len(body) < len(payload)
    assert int(headers[b"content-length"]) == len(body)


def test_json_without_negotiation_is_untouched() -> None:
    asyncio.run(_test_json_without_negotiation_is_untouched())


def test_already_encoded_response_is_not_encoded_twice() -> None:
    asyncio.run(_test_already_encoded_response_is_not_encoded_twice())



def test_non_json_media_type_is_not_compressed() -> None:
    asyncio.run(_test_non_json_media_type_is_not_compressed())



# ---------------------------------------------------------------------------
# Over a real socket
# ---------------------------------------------------------------------------

def test_gzip_sse_reaches_the_client_chunk_by_chunk_over_tcp() -> None:
    """The ASGI tests above prove the middleware flushes; this proves the wire does too.

    A producer waits after every non-terminal event until the client has decoded and
    acknowledged it. Buffering even one event therefore prevents the producer from sending
    the next one. Timeouts only bound a broken test; no assertion compares arrival times.
    """
    import threading
    import time
    from queue import Queue

    import httpx
    from littlepress_generation import installed_catalogs

    from littlepress_api.core.config import Settings
    from littlepress_api.main import create_app
    from littlepress_api.server import build_server

    token = "test-project-token-0001"
    catalog = installed_catalogs()[0]
    catalog_id = catalog.id

    def headers(key: str) -> dict[str, str]:
        """Create asynchronously, then follow the event stream on its own request."""
        return {
            "Authorization": f"Bearer {token}",
            "Idempotency-Key": key,
            "Prefer": "respond-async",
        }

    def request_body(request_id: str) -> dict[str, object]:
        return {
            "contract_version": "1.0",
            "request_id": request_id,
            "question": "Show the ticket status",
            "data": {"title": "Ready"},
            "actions": {"allowed": [], "required": []},
            "locale": "en",
            "footprint": "medium",
            "state": "success",
            "chrome": {
                "frame": "card",
                "section_dividers": "subtle",
                "item_dividers": "inset",
            },
            "render_target": {
                "protocol": catalog.protocol,
                "protocol_version": catalog.protocol_version,
                "catalog": {"id": catalog_id, "version": catalog.version},
                "capabilities": [],
            },
        }

    acknowledgements: Queue[tuple[int, asyncio.AbstractEventLoop, asyncio.Event]] = Queue()
    gates: list[tuple[asyncio.AbstractEventLoop, asyncio.Event]] = []
    stopping = threading.Event()

    class _AcknowledgedGenerator:
        """Pause the public offline generator until each event reaches the client.

        Deliberately not built from the private compiler: this module owns the HTTP layer,
        and reaching below the top level of `littlepress_generation` for a fixture would add a
        cross-module dependency the architecture does not register.
        """

        async def generate(
            self,
            request: Any,
            *,
            run_id: str | None = None,
            cancellation: Any = None,
            stream_sections: bool = False,
        ) -> AsyncIterator[Any]:
            from littlepress_generation import offline_surface_generator

            inner = offline_surface_generator().generate(
                request,
                run_id=run_id,
                cancellation=cancellation,
                stream_sections=stream_sections,
            )
            async for event in inner:
                if stopping.is_set():
                    return
                if event.event != "completed":
                    loop = asyncio.get_running_loop()
                    gate = asyncio.Event()
                    gates.append((loop, gate))
                    acknowledgements.put((event.sequence, loop, gate))
                yield event
                if event.event != "completed":
                    await asyncio.wait_for(gate.wait(), timeout=10)

    settings = Settings(
        token=token
    )
    server = build_server(
        create_app(settings, generator=_AcknowledgedGenerator()),
        host="127.0.0.1",
        port=0,
        log_config=None,
        ws="none",
    )
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    try:
        deadline = time.monotonic() + 10
        while not server.started and thread.is_alive() and time.monotonic() < deadline:
            time.sleep(0.02)
        assert server.started
        base = f"http://127.0.0.1:{server.servers[0].sockets[0].getsockname()[1]}"

        sizes: dict[str, int] = {}
        expected = [b"started", b"progress", b"surface", b"completed"]
        for encoding in ("identity", "gzip"):
            with httpx.Client(timeout=10) as client:
                created = client.post(
                    f"{base}/v1/widget-generations",
                    json=request_body(f"req.paced.{encoding}"),
                    headers=headers(f"paced-{encoding}"),
                )
                assert created.status_code == 202
                event_url = created.json()["event_url"]
                received: list[bytes] = []
                pending = b""
                total = 0
                decoder = zlib.decompressobj(zlib.MAX_WBITS | 16) if encoding == "gzip" else None
                with client.stream(
                    "GET",
                    base + event_url,
                    headers={
                        **headers(f"paced-{encoding}"),
                        "accept": "text/event-stream",
                        "accept-encoding": encoding,
                    },
                ) as response:
                    assert response.status_code == 200
                    assert response.headers.get("content-encoding") == (
                        "gzip" if decoder else None
                    )
                    for chunk in response.iter_raw():
                        total += len(chunk)
                        pending += decoder.decompress(chunk) if decoder else chunk
                        # TCP may split or combine writes; acknowledge complete SSE frames.
                        while b"\n\n" in pending:
                            frame, pending = pending.split(b"\n\n", 1)
                            if frame.startswith(b":"):
                                continue
                            fields = dict(line.split(b": ", 1) for line in frame.splitlines())
                            index = len(received)
                            assert fields[b"event"] == expected[index]
                            assert int(fields[b"id"]) == index
                            received.append(fields[b"event"])
                            if fields[b"event"] != b"completed":
                                sequence, loop, gate = acknowledgements.get(timeout=10)
                                assert sequence == index
                                loop.call_soon_threadsafe(gate.set)
                assert received == expected
                assert not pending
                assert acknowledgements.empty()
                if decoder:
                    assert decoder.eof
                    assert not decoder.unused_data
                sizes[encoding] = total

        assert sizes["gzip"] < sizes["identity"]
    finally:
        # Release any producer left waiting by a failed assertion before stopping uvicorn.
        stopping.set()
        for loop, gate in gates:
            if not loop.is_closed():
                loop.call_soon_threadsafe(gate.set)
        server.should_exit = True
        thread.join(timeout=10)
        assert not thread.is_alive(), "uvicorn did not stop"


# ---------------------------------------------------------------------------
# Where compression sits in the stack
# ---------------------------------------------------------------------------


def test_a_failure_between_start_and_body_still_answers_500() -> None:
    """The behavioural half of the test above, driven through the real stack order."""
    from littlepress_api.api.errors import UnexpectedErrorBoundary

    async def half_started(scope: Scope, receive: Receive, send: Send) -> None:
        from starlette.responses import StreamingResponse

        async def body() -> AsyncIterator[bytes]:
            raise RuntimeError("mid-stream")
            yield b""  # pragma: no cover

        await StreamingResponse(body(), media_type="text/event-stream")(
            scope, receive, send
        )

    # Build the stack in the order `create_app` actually registered, so a regression in
    # `main.py` fails here too rather than only in the ordering assertion above.
    from littlepress_api.core.config import Settings
    from littlepress_api.main import create_app

    app: ASGIApp = half_started
    for entry in reversed(create_app(Settings()).user_middleware):
        app = entry.cls(app)

    async def drive() -> list[str]:
        sent: list[str] = []

        async def send(message: Message) -> None:
            if message["type"] == "http.response.body":
                sent.append(f"body:{len(message.get('body', b''))}")
            else:
                sent.append(f"start:{message['status']}")

        scope = _http_scope()

        receive = _request_receiver()

        await asyncio.wait_for(
            UnexpectedErrorBoundary(ResponseCompressionMiddleware(app))(
                scope, receive, send
            ),
            timeout=5.0,
        )
        return sent

    sent = asyncio.run(drive())
    assert sent, "the client received no response at all"
    assert sent[0] == "start:500"
    # Compression holds `http.response.start` until the first body chunk, so it has to sit
    # *inside* this boundary. Registered the other way round the boundary sees the start as
    # delivered, declines to answer, and compression never forwards what it was holding.
    from littlepress_api.api.errors import UnexpectedErrorBoundary as Boundary
    from littlepress_api.main import create_app as build
    from littlepress_api.core.config import Settings as Cfg

    order: list[object] = [entry.cls for entry in build(Cfg()).user_middleware]
    assert order.index(Boundary) < order.index(ResponseCompressionMiddleware)


# ---------------------------------------------------------------------------
# Header contracts
# ---------------------------------------------------------------------------



def test_vary_merges_with_a_vary_the_route_set() -> None:
    payload = b'{"items":[' + b",".join(b'"row-%d"' % i for i in range(400)) + b"]}"

    async def app(scope: Scope, receive: Receive, send: Send) -> None:
        await send(
            {
                "type": "http.response.start",
                "status": 200,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"vary", b"Origin"),
                ],
            }
        )
        await send({"type": "http.response.body", "body": payload, "more_body": False})

    _body, headers = await_run(app)

    vary = headers[b"vary"].decode().lower()
    assert "origin" in vary
    assert vary.count("accept-encoding") == 1





# ---------------------------------------------------------------------------
# Chunking edge cases
# ---------------------------------------------------------------------------

def _collecting_send(
    sink: list[Message], headers: dict[bytes, bytes]
) -> Callable[[Message], Awaitable[None]]:
    async def send(message: Message) -> None:
        if message["type"] == "http.response.start":
            headers.update(message["headers"])
        else:
            sink.append(message)

    return send


def _http_scope(accept: bytes = b"gzip") -> Scope:
    return {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": "/x",
        "raw_path": b"/x",
        "query_string": b"",
        "root_path": "",
        "headers": [(b"accept-encoding", accept)],
        "server": ("testserver", 80),
        "client": ("testclient", 50000),
    }




def test_multi_chunk_json_is_not_compressed() -> None:
    """Compressing needs the whole body, so a streamed JSON response passes through.

    The route that streams JSON is not one this service has today, but silently buffering
    it would break the flush guarantee the caller asked for by chunking in the first place.
    """
    media = b"application/json"
    first = b'{"items":[' + b",".join(b'"row-%d"' % i for i in range(400))
    second = b"]}"

    async def app(scope: Scope, receive: Receive, send: Send) -> None:
        await send(
            {
                "type": "http.response.start",
                "status": 200,
                "headers": [(b"content-type", media)],
            }
        )
        await send({"type": "http.response.body", "body": first, "more_body": True})
        await send({"type": "http.response.body", "body": second, "more_body": False})

    async def drive() -> tuple[bytes, dict[bytes, bytes]]:
        sink: list[Message] = []
        headers: dict[bytes, bytes] = {}

        await ResponseCompressionMiddleware(app)(
            _http_scope(), _request_receiver(), _collecting_send(sink, headers)
        )
        return b"".join(message.get("body", b"") for message in sink), headers

    payload, headers = asyncio.run(drive())

    assert payload == first + second
    assert b"content-encoding" not in headers


@pytest.mark.parametrize(
    "values, compressed",
    [
        ([b"gzip;q=0.001, identity;q=0"], True),
        ([b"gzip;q=0.5", b"identity;q=0.5"], True),
        ([b"gzip;q=0.5", b"identity;q=0.6"], False),
        ([b"gzip;q=0", b"*;q=1"], False),
        ([b"gzip;q=1", b"gzip;q=0"], False),
        ([b"*", b"gzip;q=0"], False),
    ],
    ids=[
        "identity-refused", "equal-quality", "identity-preferred", "wildcard", "later-refusal",
        "wildcard-then-refusal",
    ],
)
def test_negotiation_reads_all_header_lines(values: list[bytes], compressed: bool) -> None:
    """Drive the middleware so reading only the first header line cannot go unnoticed."""
    payload = b'"' + b"x" * MIN_JSON_BYTES + b'"'

    async def drive() -> None:
        scope = _http_scope()
        scope["headers"] = [(b"accept-encoding", value) for value in values]
        sink: list[Message] = []
        headers: dict[bytes, bytes] = {}
        await ResponseCompressionMiddleware(_json_app(payload))(
            scope, _request_receiver(), _collecting_send(sink, headers)
        )
        body = b"".join(message["body"] for message in sink)
        if compressed:
            assert headers[b"content-encoding"] == b"gzip"
            assert gzip.decompress(body) == payload
        else:
            assert b"content-encoding" not in headers
            assert body == payload

    asyncio.run(drive())


@pytest.mark.parametrize("size", [MIN_JSON_BYTES - 1, MIN_JSON_BYTES, MIN_JSON_BYTES + 1])
def test_json_compression_threshold_counts_utf8_bytes(size: int) -> None:
    """A short Unicode string can reach the byte threshold before 1,024 characters."""
    prefix = ('"' + "报" * ((size - 2) // 3)).encode()
    payload = prefix + b"x" * (size - len(prefix) - 1) + b'"'
    assert len(payload) == size
    assert len(payload.decode()) < MIN_JSON_BYTES

    body, headers = await_run(_json_app(payload))

    assert b"accept-encoding" in headers[b"vary"].lower()
    if size < MIN_JSON_BYTES:
        assert body == payload
        assert b"content-encoding" not in headers
    else:
        assert headers[b"content-encoding"] == b"gzip"
        assert gzip.decompress(body) == payload
        assert int(headers[b"content-length"]) == len(body)


@pytest.mark.parametrize("chunk_size", [1, 32769], ids=["one-byte", "past-history-window"])
def test_sse_arbitrary_chunks_preserve_unicode_and_one_gzip_member(chunk_size: int) -> None:
    """Chunk boundaries and the 32 KiB history window must not change event bytes."""
    repetitions = 4 if chunk_size == 1 else 4000
    event = ('event: progress\ndata: {"text":"' + "报告🙂" * repetitions + '"}\n\n').encode()
    payload = event + HEARTBEAT + event
    pieces = [payload[index:index + chunk_size] for index in range(0, len(payload), chunk_size)]
    pieces = [b"", *pieces, b"", b""]
    decoder = zlib.decompressobj(zlib.MAX_WBITS | 16)
    body_index = 0

    async def send(message: Message) -> None:
        nonlocal body_index
        if message["type"] == "http.response.start":
            assert Headers(raw=message["headers"])["content-encoding"] == "gzip"
            return
        # Check each chunk immediately, rather than only decoding the finished response.
        assert decoder.decompress(message.get("body", b"")) == pieces[body_index]
        body_index += 1
        assert decoder.eof is (body_index == len(pieces))
        assert not decoder.unused_data, "the response contains multiple gzip members"

    async def app(scope: Scope, receive: Receive, send: Send) -> None:
        await send({
            "type": "http.response.start", "status": 200,
            "headers": [(b"content-type", b"text/event-stream")],
        })
        for index, piece in enumerate(pieces):
            await send({
                "type": "http.response.body", "body": piece,
                "more_body": index < len(pieces) - 1,
            })

    async def drive() -> None:
        await ResponseCompressionMiddleware(app)(_http_scope(), _request_receiver(), send)

    asyncio.run(drive())
    assert body_index == len(pieces)
    assert decoder.eof


def test_interleaved_sse_requests_keep_compression_state_separate() -> None:
    """Two gzip streams and one identity stream share one middleware instance."""
    async def drive() -> None:
        release = asyncio.Event()
        waiting = 0
        labels = ("gzip-a", "identity", "gzip-b")

        async def app(scope: Scope, receive: Receive, send: Send) -> None:
            nonlocal waiting
            tag = scope["path"].encode()
            await send({
                "type": "http.response.start", "status": 200,
                "headers": [(b"content-type", b"text/event-stream")],
            })
            await send({"type": "http.response.body", "body": tag + HEARTBEAT, "more_body": True})
            waiting += 1
            if waiting == len(labels):
                release.set()
            await release.wait()
            await send({"type": "http.response.body", "body": tag + EVENT, "more_body": False})

        middleware = ResponseCompressionMiddleware(app)

        async def request(label: str) -> None:
            scope = _http_scope(b"identity" if label == "identity" else b"gzip")
            scope["path"] = "/" + label
            sink: list[Message] = []
            headers: dict[bytes, bytes] = {}
            await middleware(scope, _request_receiver(), _collecting_send(sink, headers))
            tag = scope["path"].encode()
            expected = [tag + HEARTBEAT, tag + EVENT]
            if label == "identity":
                assert b"content-encoding" not in headers
                assert [message["body"] for message in sink] == expected
            else:
                assert headers[b"content-encoding"] == b"gzip"
                decoder = zlib.decompressobj(zlib.MAX_WBITS | 16)
                for message, piece in zip(sink, expected, strict=True):
                    assert decoder.decompress(message["body"]) == piece
                assert decoder.eof
                assert not decoder.unused_data

        await asyncio.wait_for(asyncio.gather(*(request(label) for label in labels)), timeout=5)

    asyncio.run(drive())


@pytest.mark.parametrize("failure", ["exception", "cancellation"])
def test_interrupted_sse_stays_incomplete_and_releases_the_producer(failure: str) -> None:
    """A partial response must never acquire a success trailer or a second HTTP status."""
    from littlepress_api.api.errors import UnexpectedErrorBoundary

    async def drive() -> None:
        ready = asyncio.Event()
        release = asyncio.Event()
        cleaned_up = False
        sent: list[Message] = []

        async def app(scope: Scope, receive: Receive, send: Send) -> None:
            nonlocal cleaned_up
            try:
                await send({
                    "type": "http.response.start", "status": 200,
                    "headers": [(b"content-type", b"text/event-stream")],
                })
                await send({"type": "http.response.body", "body": HEARTBEAT, "more_body": True})
                ready.set()
                await release.wait()
                raise RuntimeError("generation interrupted")
            finally:
                cleaned_up = True

        async def send(message: Message) -> None:
            sent.append(message)

        middleware = UnexpectedErrorBoundary(ResponseCompressionMiddleware(app))
        task = asyncio.create_task(middleware(_http_scope(), _request_receiver(), send))
        try:
            await asyncio.wait_for(ready.wait(), timeout=5)
            decoder = zlib.decompressobj(zlib.MAX_WBITS | 16)
            assert decoder.decompress(sent[1]["body"]) == HEARTBEAT
            if failure == "cancellation":
                task.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await asyncio.wait_for(task, timeout=5)
            else:
                release.set()
                await asyncio.wait_for(task, timeout=5)
            assert cleaned_up
            assert [message["type"] for message in sent] == [
                "http.response.start", "http.response.body",
            ]
            assert sent[0]["status"] == 200
            assert sent[1]["more_body"] is True
            assert not decoder.eof, "an interrupted stream must remain detectably truncated"
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    asyncio.run(drive())


def test_the_standard_500_varies_by_encoding(monkeypatch: pytest.MonkeyPatch) -> None:
    """The 500 is built outside compression, so it has to carry `Vary` itself.

    Compression sits inside this boundary, which is why the boundary can answer at all. The
    cost is that compression never sees the response, so the header a cache needs has to be
    on the shared builder. Both paths are checked: the boundary answering, and the outer
    server-error layer answering when the boundary's own logging path fails.
    """
    from littlepress_api.core.config import Settings
    from littlepress_api.main import create_app

    settings = Settings(
        token="vary-token-0000000001"
    )

    def boom() -> None:
        raise RuntimeError("boom")

    headers = {
        "authorization": "Bearer vary-token-0000000001",
        "accept-encoding": "gzip",
    }

    app = create_app(settings)
    app.add_api_route("/boom", boom, methods=["GET"])
    with TestClient(app, raise_server_exceptions=False) as client:
        direct = client.get("/boom", headers=headers)
    assert direct.status_code == 500
    assert "accept-encoding" in direct.headers["vary"].lower()

    from littlepress_api.api import errors as errors_module

    def explode(*args: Any, **kwargs: Any) -> str:
        raise RuntimeError("the boundary's own logging path failed")

    monkeypatch.setattr(errors_module, "failure_trace", explode)
    outer_app = create_app(settings)
    outer_app.add_api_route("/boom", boom, methods=["GET"])
    with TestClient(outer_app, raise_server_exceptions=False) as client:
        outer = client.get("/boom", headers=headers)
    assert outer.status_code == 500
    assert "accept-encoding" in outer.headers["vary"].lower()
