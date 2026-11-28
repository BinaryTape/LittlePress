"""Compress responses that a partner's HTTP client can decompress.

Two shapes are compressed, for different reasons and with different mechanics:

- **Ordinary JSON** (`application/json`, `application/*+json`) is buffered by Starlette
  anyway, so one `gzip.compress` is enough. Anything under `MIN_JSON_BYTES`, and anything
  that arrives in more than one chunk, is left alone.
- **SSE** (`text/event-stream`) carries the largest and most repetitive payload this
  service produces: a Report sends its partial documents one after another, and every
  event after the first repeats most of the one before it. One compressor for the whole
  response keeps the 32 KiB history window, so later events cost almost nothing — on the
  `marketing-profit-conflict` preset, one stream costs roughly a quarter of what one gzip
  member per event costs, because each member has to relearn the document.

The flush discipline in the SSE path is the reason this is not Starlette's
`GZipMiddleware`. In Starlette 0.38.6 the streaming branch writes into a `GzipFile` and
sends whatever `getvalue()` returns, with no flush, so a small chunk can sit inside the
compressor indefinitely. The 15-second `: keep-alive` comment this service emits would
never reach the client, the client would judge the stream stalled and reconnect, and every
reconnect replays the stream. Here every non-final ASGI body chunk ends with
`Z_SYNC_FLUSH`, which costs a few bytes and makes the chunk readable immediately; the final
chunk ends with `Z_FINISH`, which writes the gzip trailer a decoder needs to reach `eof`. `tests/test_response_compression.py`
holds that invariant with a test that failed under Starlette 0.38.6's `GZipMiddleware`.
Starlette 1.x's `GZipMiddleware` now ends each streaming chunk with `Z_SYNC_FLUSH`, so this
reason no longer holds there; whether to switch is a separate decision (ADR 0008 §3).

Encoders never rewrite what is compressed: a response that already carries
`Content-Encoding` is passed through untouched, and a client that does not ask for gzip
gets the bytes the route produced.
"""

from __future__ import annotations

from collections.abc import Sequence
import gzip
import re
import zlib
from typing import Any

from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

# Chosen from what this service actually returns, not from a rule about gzip. The accepted
# 202 is about 200 bytes and the smallest useful 200 answer a little over 500; compressing
# those saves a few hundred bytes at most and costs a CPU pass, so they are left alone.
# A 200-byte body of very repetitive JSON would still shrink, which is why this is a
# threshold and not a claim that gzip always loses below some size.
MIN_JSON_BYTES = 1024
COMPRESS_LEVEL = 6

SSE_MEDIA_TYPE = "text/event-stream"


_QVALUE = re.compile(r"^(?:0(?:\.[0-9]{0,3})?|1(?:\.0{0,3})?)$")


def _parse_qvalue(raw: str) -> float | None:
    """An RFC 9110 qvalue, or None when it is not one.

    The grammar is strict on purpose: `0` to `1`, at most three decimals, no sign, no
    exponent. `float()` would also accept `1e0`, `+1`, `.5` and `1.0000`, none of which a
    client is allowed to send; reading them as a strong yes would compress for a client
    whose intent is not actually defined. An unreadable qvalue is treated as a refusal.
    """
    text = raw.strip()
    if not _QVALUE.fullmatch(text):
        return None
    return float(text)


def _codings(header_values: Sequence[str]) -> dict[str, float]:
    """Merge every `Accept-Encoding` field line into coding -> quality.

    Two field lines are the same as one comma-separated list (RFC 9110 5.3), so
    `Headers.get()` alone would miss a second line such as `gzip;q=0`.
    A coding listed twice with different qualities is ambiguous; the lowest wins, because
    refusing to compress is always safe and compressing against `q=0` is not.
    """
    merged: dict[str, float] = {}
    for value in header_values:
        for item in value.split(","):
            token, _, params = item.partition(";")
            coding = token.strip().lower()
            if not coding:
                continue
            quality = 1.0
            seen_q = 0
            for param in params.split(";"):
                name, _, raw = param.partition("=")
                if name.strip().lower() != "q":
                    # Other accept-params are extensions and do not affect the choice.
                    continue
                seen_q += 1
                parsed = _parse_qvalue(raw)
                quality = 0.0 if parsed is None else parsed
            if seen_q > 1:
                # Two qualities for one coding is not something a client can mean; the
                # honest reading is "no usable answer", so do not compress.
                quality = 0.0
            if coding in merged:
                merged[coding] = min(merged[coding], quality)
            else:
                merged[coding] = quality
    return merged


def _quality(codings: dict[str, float], name: str) -> float:
    """How much this client wants `name`; identity is acceptable unless refused."""
    if name in codings:
        return codings[name]
    if "*" in codings:
        return codings["*"]
    return 1.0 if name == "identity" else 0.0


def accepts_gzip(header_values: Sequence[str] | str | None) -> bool:
    """Whether this service should compress for the given `Accept-Encoding` values.

    False when the client did not ask, refused with `q=0`, or ranked identity *higher*.
    An equal ranking compresses, which is what `Accept-Encoding: gzip` means: identity is
    acceptable by default, so a bare `gzip` would otherwise never be honoured.

    Ranking identity higher is a service choice, not a protocol requirement — a server may
    send any acceptable coding. Compressing for a client that put gzip second buys little
    and ignores what it asked for.
    """
    if header_values is None:
        return False
    if isinstance(header_values, str):
        header_values = [header_values]
    codings = _codings(header_values)
    if not codings:
        return False
    gzip_quality = _quality(codings, "gzip")
    return gzip_quality > 0 and gzip_quality >= _quality(codings, "identity")


def _is_json(headers: Headers) -> bool:
    media = (headers.get("content-type") or "").split(";", 1)[0].strip().lower()
    return media == "application/json" or media.endswith("+json")


def _already_encoded(headers: Headers) -> bool:
    return "content-encoding" in headers


def _body_forbidden(status: int) -> bool:
    return status < 200 or status in (204, 206, 304)


class ResponseCompressionMiddleware:
    """gzip JSON bodies and chunk-flushed SSE streams for clients that accept gzip.

    `Accept-Ranges` and `Range` are not handled: this service has no ranged responses, and
    compressing one would change the byte offsets the header promises.
    """

    def __init__(self, app: ASGIApp, minimum_json_bytes: int = MIN_JSON_BYTES) -> None:
        self.app = app
        self.minimum_json_bytes = minimum_json_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = Headers(scope=scope)
        # The decision depends on `Accept-Encoding`, so every HTTP answer varies by it even
        # when this one is left alone. An identity response without `Vary` would let a cache
        # store it and serve it to a client that asked for gzip, or the reverse.
        encoder = _Encoder(
            self.minimum_json_bytes,
            send,
            compress=accepts_gzip(headers.getlist("accept-encoding")),
            head_only=scope["method"] == "HEAD",
        )
        await self.app(scope, receive, encoder.send)


class _Encoder:
    """Decide per response, then either pass bytes through or compress them."""

    def __init__(
        self,
        minimum_json_bytes: int,
        send: Send,
        *,
        compress: bool,
        head_only: bool = False,
    ) -> None:
        self._minimum = minimum_json_bytes
        self._send = send
        self._compress = compress
        self._head_only = head_only
        self._start: Message | None = None
        self._start_sent = False
        self._mode: str | None = None  # "sse" | "json" | "pass"
        self._compressor: Any | None = None
        self._status = 200

    async def send(self, message: Message) -> None:
        kind = message["type"]
        if kind == "http.response.start":
            # `Vary` goes on every response, compressed or not. A cache that saw the gzip
            # copy and ignored the header would hand it to a client that never asked, and
            # the reverse loses the saving for everyone else. The header describes the
            # resource, not this particular answer.
            start = dict(message)
            MutableHeaders(raw=start["headers"]).add_vary_header("accept-encoding")
            self._start = start
            self._status = message["status"]
            headers = Headers(raw=message["headers"])
            if (
                not self._compress
                or self._head_only
                or _already_encoded(headers)
                or _body_forbidden(self._status)
            ):
                self._mode = "pass"
            elif (headers.get("content-type") or "").startswith(SSE_MEDIA_TYPE):
                # Known before the body exists, so the header can go out immediately.
                self._mode = "sse"
                self._compressor = zlib.compressobj(
                    COMPRESS_LEVEL, zlib.DEFLATED, zlib.MAX_WBITS | 16
                )
            return

        if kind != "http.response.body":
            await self._send(message)
            return

        if self._mode is None:
            body = message.get("body", b"")
            streaming = message.get("more_body", False)
            headers = Headers(raw=self._require_start()["headers"])
            if (
                not streaming
                and len(body) >= self._minimum
                and _is_json(headers)
            ):
                self._mode = "json"
            else:
                self._mode = "pass"

        if self._mode == "sse":
            await self._send_sse(message)
        elif self._mode == "json":
            await self._send_json(message)
        else:
            await self._send_start()
            await self._send(message)

    def _require_start(self) -> Message:
        """The first body chunk is only reachable after `http.response.start`."""
        start = self._start
        assert start is not None, "body sent before http.response.start"
        return start

    async def _send_start(self) -> None:
        if self._start is not None and not self._start_sent:
            self._start_sent = True
            await self._send(self._start)

    async def _send_sse(self, message: Message) -> None:
        if not self._start_sent:
            self._start_sent = True
            start = dict(self._require_start())
            headers = MutableHeaders(raw=start["headers"])
            headers["content-encoding"] = "gzip"
            # A stream has no known length; the route does not set one, but a length that
            # survived to here would be wrong once the bytes are compressed.
            if "content-length" in headers:
                del headers["content-length"]
            await self._send(start)

        body = message.get("body", b"")
        more = message.get("more_body", False)
        assert self._compressor is not None
        out = self._compressor.compress(body)
        # The whole point: whatever arrived leaves now, not when the next chunk fills the
        # compressor's window. A heartbeat must be readable while the run is still working.
        out += self._compressor.flush(zlib.Z_SYNC_FLUSH if more else zlib.Z_FINISH)
        await self._send(
            {"type": "http.response.body", "body": out, "more_body": more}
        )

    async def _send_json(self, message: Message) -> None:
        body = message.get("body", b"")
        assert not message.get("more_body", False), (
            "json compression only applies to a single body chunk"
        )
        compressed = gzip.compress(body, compresslevel=COMPRESS_LEVEL)

        start = dict(self._require_start())
        headers = MutableHeaders(raw=start["headers"])
        headers["content-encoding"] = "gzip"
        # The route set `Content-Length` for the body it produced. Advertising the old
        # number while sending fewer bytes makes the client wait for a body that will never
        # arrive, and uvicorn closes the connection instead.
        headers["content-length"] = str(len(compressed))
        if not self._start_sent:
            self._start_sent = True
        await self._send(start)
        await self._send(
            {"type": "http.response.body", "body": compressed, "more_body": False}
        )
