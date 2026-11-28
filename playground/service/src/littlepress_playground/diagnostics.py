"""Opt-in relay for private diagnostics of an existing API run.

The request has already passed the studio token check; the relay sends the same token to the
API, so there is no separate diagnostic credential.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
import json
import os
import re
from urllib.parse import quote, urlsplit

from fastapi import APIRouter
import httpx
from starlette.responses import JSONResponse

_PATH = "/api/internal/diagnostics"
_MAX_RESPONSE_BYTES = 2 * 1024 * 1024 + 64 * 1024
_HEADERS = {"Cache-Control": "no-store"}
_RUN_ID = re.compile(r"[A-Za-z0-9._-]{1,160}\Z")


@dataclass(frozen=True, slots=True)
class InternalDiagnosticsConfig:
    enabled: bool = False
    base_url: str | None = None

    @classmethod
    def from_environment(
        cls, environment: Mapping[str, str] | None = None
    ) -> InternalDiagnosticsConfig:
        values = os.environ if environment is None else environment
        flag = values.get("LITTLEPRESS_PLAYGROUND_INTERNAL_DIAGNOSTICS_ENABLED", "false")
        if flag.strip().lower() not in {"true", "false"}:
            raise ValueError(
                "LITTLEPRESS_PLAYGROUND_INTERNAL_DIAGNOSTICS_ENABLED must be true or false."
            )
        return cls(
            enabled=flag.strip().lower() == "true",
            base_url=values.get("LITTLEPRESS_PLAYGROUND_API_BASE_URL"),
        )

    def origin(self) -> str:
        value = (self.base_url or "").strip().rstrip("/")
        parsed = urlsplit(value)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.netloc
            or parsed.path not in {"", "/"}
            or parsed.query
            or parsed.fragment
            or parsed.username is not None
            or parsed.password is not None
        ):
            raise ValueError(
                "Internal diagnostics require LITTLEPRESS_PLAYGROUND_API_BASE_URL "
                "to be an HTTP(S) origin without credentials, path, query, or fragment."
            )
        return value


def _not_found() -> JSONResponse:
    return JSONResponse({"detail": "Not Found"}, status_code=404, headers=_HEADERS)


def create_internal_diagnostics_router(
    config: InternalDiagnosticsConfig | None = None,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
    token: Callable[[], str] | None = None,
) -> APIRouter:
    active = config or InternalDiagnosticsConfig.from_environment()
    router = APIRouter()

    @router.get(f"{_PATH}/capabilities", include_in_schema=False)
    async def capabilities() -> JSONResponse:
        return JSONResponse({"enabled": active.enabled}, headers=_HEADERS)

    if not active.enabled:
        return router
    origin = active.origin()

    @router.get(f"{_PATH}/runs/{{run_id}}", include_in_schema=False)
    async def read_diagnostics(run_id: str) -> JSONResponse:
        studio_token = token() if token is not None else ""
        if not studio_token or not _RUN_ID.fullmatch(run_id):
            return _not_found()
        # No browser header or cookie, proxy environment, or redirect takes part in this request.
        try:
            async with httpx.AsyncClient(
                transport=transport,
                timeout=httpx.Timeout(10.0),
                follow_redirects=False,
                trust_env=False,
            ) as client:
                async with client.stream(
                    "GET",
                    f"{origin}/internal/diagnostics/runs/{quote(run_id, safe='')}",
                    headers={"Authorization": f"Bearer {studio_token}", "Accept": "application/json"},
                ) as response:
                    if response.status_code in {401, 403, 404}:
                        return _not_found()
                    if response.status_code != 200:
                        return JSONResponse(
                            {"detail": "Internal diagnostics are unavailable."},
                            status_code=502,
                            headers=_HEADERS,
                        )
                    raw = bytearray()
                    async for chunk in response.aiter_bytes():
                        if len(raw) + len(chunk) > _MAX_RESPONSE_BYTES:
                            raise ValueError("Diagnostic response exceeds its limit.")
                        raw.extend(chunk)
            value = json.loads(raw)
            if (
                not isinstance(value, dict)
                or value.get("schema_version") != 1
                or value.get("run_id") != run_id
            ):
                raise ValueError("Invalid private diagnostic response.")
            return JSONResponse(value, headers=_HEADERS)
        except (httpx.HTTPError, ValueError, UnicodeError):
            # Do not return upstream errors, URLs, credentials, or provider exception text.
            return JSONResponse(
                {"detail": "Internal diagnostics are unavailable."},
                status_code=502,
                headers=_HEADERS,
            )

    return router
