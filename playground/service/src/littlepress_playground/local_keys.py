"""Relay for the studio's chat endpoint settings, and the selected endpoint for Aegis.

The generation service owns the endpoints (`/internal/local-keys`, on only under
`./scripts/dev.sh`, see `server/README.md`). The page lists, adds, selects, tests and removes
them through `/api/settings/keys`; listings carry only each key's last four characters. Started any other
way the generation service has no such routes, and `GET /api/settings/keys` answers
`{"available": false}`.

`SelectedKeys` reads `/internal/local-keys/selected`, which does carry the endpoint's key, for
the Aegis assistant in this process. It is never relayed to a browser.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
import json
import logging
import os
import time
from typing import Any
from urllib.parse import quote, urlsplit

from fastapi import APIRouter, Request
import httpx
from starlette.responses import JSONResponse

logger = logging.getLogger(__name__)

_PATH = "/api/settings/keys"
_UPSTREAM = "/internal/local-keys"
_HEADERS = {"Cache-Control": "no-store"}
_MAX_BODY_BYTES = 16 * 1024
_MAX_RESPONSE_BYTES = 256 * 1024
_SEGMENT_SAFE = frozenset("abcdefghijklmnopqrstuvwxyz0123456789-_")
#: Longer than the generation service's own key probe (6 s), the slowest thing relayed here.
_PROBE_TIMEOUT_SECONDS = 15.0


def api_origin(environment: Mapping[str, str] | None = None) -> str | None:
    """The generation service's address, or None when it is not set or not an origin."""
    values = os.environ if environment is None else environment
    value = (values.get("LITTLEPRESS_PLAYGROUND_API_BASE_URL") or "").strip().rstrip("/")
    parsed = urlsplit(value)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc or parsed.path not in {"", "/"}:
        return None
    return value


def _segment(value: str) -> str | None:
    lowered = value.lower()
    return value if value and len(value) <= 64 and set(lowered) <= _SEGMENT_SAFE else None


def _unavailable(status: int = 502) -> JSONResponse:
    return JSONResponse(
        {"detail": "The generation service did not answer."}, status_code=status, headers=_HEADERS
    )


def create_local_keys_router(
    *,
    token: Callable[[], str] | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
    environment: Mapping[str, str] | None = None,
) -> APIRouter:
    router = APIRouter()
    origin = api_origin(environment)

    async def relay(
        method: str, path: str, body: bytes | None = None, timeout: float = 10.0
    ) -> JSONResponse:
        if origin is None:
            return JSONResponse({"available": False}, headers=_HEADERS) if method == "GET" else _unavailable(404)
        studio_token = token() if token is not None else ""
        headers = {"Authorization": f"Bearer {studio_token}", "Accept": "application/json"}
        if body is not None:
            headers["Content-Type"] = "application/json"
        try:
            async with httpx.AsyncClient(
                transport=transport, timeout=httpx.Timeout(timeout), follow_redirects=False, trust_env=False
            ) as client:
                response = await client.request(method, f"{origin}{path}", headers=headers, content=body)
            if len(response.content) > _MAX_RESPONSE_BYTES:
                raise ValueError("Key listing exceeds its limit.")
            value: Any = response.json()
        except (httpx.HTTPError, ValueError, UnicodeError):
            return _unavailable()
        if response.status_code == 404 and method == "GET":
            # Local key management is off on the generation service.
            return JSONResponse({"available": False}, headers=_HEADERS)
        if response.status_code in {200, 201}:
            if not isinstance(value, dict):
                return _unavailable()
            return JSONResponse({"available": True, **value}, status_code=response.status_code, headers=_HEADERS)
        if response.status_code in {404, 409, 422}:
            detail = value.get("detail") if isinstance(value, dict) else None
            message = detail if isinstance(detail, str) else (
                value.get("error", {}).get("message") if isinstance(value, dict) and isinstance(value.get("error"), dict) else None
            )
            return JSONResponse(
                {"detail": message or "The key was refused."}, status_code=response.status_code, headers=_HEADERS
            )
        return _unavailable()

    async def read_body(request: Request) -> bytes | None:
        body = await request.body()
        if len(body) > _MAX_BODY_BYTES:
            return None
        try:
            json.loads(body)
        except ValueError:
            return None
        return body

    @router.get(_PATH, include_in_schema=False)
    async def list_keys() -> JSONResponse:
        return await relay("GET", _UPSTREAM)

    @router.post(_PATH, include_in_schema=False)
    async def add_key(request: Request) -> JSONResponse:
        body = await read_body(request)
        if body is None:
            return JSONResponse({"detail": "Send a JSON body."}, status_code=422, headers=_HEADERS)
        return await relay("POST", _UPSTREAM, body)

    @router.put(f"{_PATH}/{{provider}}/selected", include_in_schema=False)
    async def select_key(provider: str, request: Request) -> JSONResponse:
        body = await read_body(request)
        if body is None or _segment(provider) is None:
            return JSONResponse({"detail": "Send a JSON body."}, status_code=422, headers=_HEADERS)
        return await relay("PUT", f"{_UPSTREAM}/{quote(provider, safe='')}/selected", body)

    @router.post(f"{_PATH}/test", include_in_schema=False)
    async def test_key(request: Request) -> JSONResponse:
        body = await read_body(request)
        if body is None:
            return JSONResponse({"detail": "Send a JSON body."}, status_code=422, headers=_HEADERS)
        # Asking a provider takes longer than reading the settings, and the generation service has
        # already bounded its own call: give that answer time to arrive rather than reporting that
        # the generation service did not answer.
        return await relay("POST", f"{_UPSTREAM}/test", body, timeout=_PROBE_TIMEOUT_SECONDS)

    @router.delete(f"{_PATH}/{{key_id}}", include_in_schema=False)
    async def remove_key(key_id: str) -> JSONResponse:
        if _segment(key_id) is None:
            return JSONResponse({"detail": "No saved key with this id."}, status_code=404, headers=_HEADERS)
        return await relay("DELETE", f"{_UPSTREAM}/{quote(key_id, safe='')}")

    return router


@dataclass(frozen=True)
class SelectedState:
    """What `/internal/local-keys/selected` answered: the chat endpoint in use (address, model,
    reasoning effort and its key), None when there is none."""

    revision: int
    endpoint: dict[str, Any] | None


@dataclass
class SelectedKeys:
    """The endpoint the generation service has selected, read at most once per `ttl` seconds.

    `read()` returns None when the generation service has no local key management or does not
    answer; the caller then keeps the endpoint it started with.
    """

    token: Callable[[], str] | None = None
    transport: httpx.AsyncBaseTransport | None = None
    environment: Mapping[str, str] | None = None
    ttl: float = 1.0
    _checked: float = float("-inf")
    _last: SelectedState | None = None
    _off: bool = False

    async def read(self) -> SelectedState | None:
        if self._off:
            return None
        now = time.monotonic()
        if now - self._checked < self.ttl:
            return self._last
        self._checked = now
        origin = api_origin(self.environment)
        if origin is None:
            self._off = True
            return None
        studio_token = self.token() if self.token is not None else ""
        try:
            async with httpx.AsyncClient(
                transport=self.transport, timeout=httpx.Timeout(3.0), follow_redirects=False, trust_env=False
            ) as client:
                response = await client.get(
                    f"{origin}{_UPSTREAM}/selected",
                    headers={"Authorization": f"Bearer {studio_token}", "Accept": "application/json"},
                )
        except httpx.HTTPError:
            return self._last
        if response.status_code == 404:
            self._off = True
            return None
        try:
            value = response.json() if response.status_code == 200 else None
        except ValueError:
            value = None
        if (
            not isinstance(value, dict)
            or not isinstance(value.get("revision"), int)
        ):
            return self._last
        endpoint = value.get("endpoint")
        if endpoint is not None and not (
            isinstance(endpoint, dict)
            and isinstance(endpoint.get("base_url"), str)
            and isinstance(endpoint.get("model"), str)
            and isinstance(endpoint.get("api_key"), str)
        ):
            return self._last
        self._last = SelectedState(value["revision"], endpoint)
        return self._last


__all__ = ["SelectedKeys", "SelectedState", "create_local_keys_router"]
