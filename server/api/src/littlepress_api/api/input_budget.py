"""Bound complete request JSON before FastAPI or Pydantic parse the request.

FastAPI reads and parses a JSON body before any dependency runs, so the credential
dependency alone would let an unauthenticated caller make the process hold a body of any
size. These route classes check the credential first, then count bytes while reading.
"""

from __future__ import annotations

from collections.abc import Callable, Coroutine
import json
import math
from typing import Any, ClassVar

from fastapi import Request
from fastapi.routing import APIRoute
from starlette.responses import Response
from starlette.requests import ClientDisconnect

from littlepress_api.api.auth import require_principal

from littlepress_api.api.errors import refusal

MAX_WIDGET_INPUT_BYTES = 1024 * 1024
# A Report is written from the tool results behind a long report; the largest real request
# so far is 138 KB. Parsing a body of tiny objects takes about fifty times its size in
# memory (measured 2026-10-14), so 4 MiB stays near 200 MiB on one 1 GiB instance.
MAX_REPORT_INPUT_BYTES = 4 * 1024 * 1024
MAX_INPUT_DEPTH = 200


def _token(value: str) -> str:
    return value.replace("~", "~0").replace("/", "~1")


def _check_json(value: Any) -> None:
    # Keep one iterator per open container. Wide arrays never duplicate their
    # ancestor's full path; build a JSON Pointer only if an input is refused.
    path: list[str | int] = []
    frames: list[Any] = []
    item = value
    while True:
        depth = len(frames) + 1
        def reject(message: str, code: str = "invalid_value") -> None:
            pointer = "".join("/" + _token(str(token)) for token in path)
            raise refusal(422, code, message, path=pointer)
        if isinstance(item, (dict, list)) and depth > MAX_INPUT_DEPTH:
            reject("Request JSON exceeds 200 container levels.", "data_too_deep")
        if isinstance(item, str):
            if "\x00" in item:
                reject("This text holds a NUL character (\\u0000), which cannot be stored. Remove it.")
            try:
                item.encode("utf-8")
            except UnicodeEncodeError:
                reject("This text is not valid Unicode (a lone surrogate escape).")
        elif isinstance(item, float) and not math.isfinite(item):
            reject("JSON numbers must be finite.")
        if isinstance(item, dict):
            frames.append(iter(item.items()))
        elif isinstance(item, list):
            frames.append(iter(enumerate(item)))
        else:
            item = None
        while frames:
            try:
                token, child = next(frames[-1])
            except StopIteration:
                frames.pop()
                if path:
                    path.pop()
                continue
            del path[len(frames) - 1:]
            if isinstance(token, str):
                if "\x00" in token:
                    reject("A key in this object holds a NUL character (\\u0000), which cannot be stored. Remove it.")
                try:
                    token.encode("utf-8")
                except UnicodeEncodeError:
                    reject("An object key is not valid Unicode.")
            # A sibling replaces the previous segment at this container depth.
            path.append(token)
            item = child
            break
        else:
            return


class InputBudgetRoute(APIRoute):
    """Refuse a POST without a valid credential, then read at most `max_input_bytes`."""

    max_input_bytes: ClassVar[int]

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        original = super().get_route_handler()

        async def bounded(request: Request) -> Response:
            if request.method == "POST" and not request.url.path.endswith("/cancel"):
                require_principal(request, authorization=request.headers.get("Authorization"))
                request._body = await self._read_body(request)
                self.check_body(request)
            return await original(request)

        return bounded

    async def _read_body(self, request: Request) -> bytes:
        limit = self.max_input_bytes
        chunks: list[bytes] = []
        size = 0
        try:
            async for chunk in request.stream():
                size += len(chunk)
                if size > limit:
                    raise refusal(
                        422,
                        "invalid_value",
                        f"The complete request JSON exceeds {limit // (1024 * 1024)} MiB ({limit:,} bytes).",
                    )
                chunks.append(chunk)
        except ClientDisconnect as exc:
            raise refusal(400, "invalid_body", "The request upload ended before a complete JSON body arrived.") from exc
        return b"".join(chunks)

    def check_body(self, request: Request) -> None:
        """Checks on the bounded body before FastAPI parses it; none by default."""


class WidgetInputBudgetRoute(InputBudgetRoute):
    max_input_bytes = MAX_WIDGET_INPUT_BYTES

    def check_body(self, request: Request) -> None:
        try:
            value = json.loads(request._body)
        except RecursionError as exc:
            raise refusal(422, "data_too_deep", "Request JSON exceeds 200 container levels.") from exc
        except (ValueError, UnicodeDecodeError) as exc:
            raise refusal(
                422,
                "invalid_value",
                "The request body must contain valid JSON within 200 container levels.",
            ) from exc
        _check_json(value)
        request._json = value


class ReportInputBudgetRoute(InputBudgetRoute):
    """Only the byte budget. FastAPI parses the body next, and Report keeps its own checks:
    `data` at most 200 levels deep (Generation Core) and no text that storage cannot keep
    (`report/routes.py`)."""

    max_input_bytes = MAX_REPORT_INPUT_BYTES
