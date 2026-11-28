"""Studio authorization for direct local browsers and token-authenticated clients."""

from __future__ import annotations

from collections.abc import Mapping
import hmac
import ipaddress
import logging
import os
from pathlib import Path
import re
import secrets

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field
from starlette.requests import HTTPConnection
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Receive, Scope, Send


TOKEN_ENV = "LITTLEPRESS_TOKEN"
DATA_DIR_ENV = "LITTLEPRESS_DATA_DIR"
COOKIE = "lp_studio_token"
UNLOCK_PATH = "/api/studio/unlock"
OPEN_PATHS = frozenset({"/health"})
# A browser keeps the unlocked studio for a month; a new token sends it back to the prompt.
COOKIE_SECONDS = 30 * 24 * 3600
_HEADERS = {"Cache-Control": "no-store"}
logger = logging.getLogger("uvicorn.error")
LOCAL_ORIGIN_ENV = "LITTLEPRESS_LOCAL_STUDIO_ORIGIN"
_LOCAL_ORIGIN = re.compile(r"http://127[.]0[.]0[.]1:([1-9][0-9]{0,4})")


#: Same floor as the API (`littlepress_api.core.token.MIN_TOKEN_LENGTH`).
MIN_TOKEN_LENGTH = 16


class StudioTokenError(RuntimeError):
    """The service cannot have a token it is allowed to use."""


def token_file(environment: Mapping[str, str] | None = None) -> Path:
    values = os.environ if environment is None else environment
    data_dir = values.get(DATA_DIR_ENV, "").strip()
    return (Path(data_dir) if data_dir else Path.home() / ".littlepress") / "token"


def is_loopback(host: str | None) -> bool:
    """True for a loopback address or `localhost`; None (a Unix socket) is local too."""
    if host is None:
        return True
    name = host.strip().strip("[]").lower()
    if name == "localhost":
        return True
    try:
        return ipaddress.ip_address(name).is_loopback
    except ValueError:
        return False


def _read(path: Path) -> str | None:
    try:
        value = path.read_text(encoding="utf-8").strip()
    except OSError:
        return None
    return value or None


def _write_new(path: Path) -> str:
    """Generate a token and write it with mode 0600; another process may win the race."""
    token = secrets.token_urlsafe(32)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        existing = _read(path)
        if existing is None:
            raise
        return existing
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        handle.write(token + "\n")
    return token


class StudioToken:
    """The token, read on first use so importing the app never writes a file."""

    def __init__(self, value: str | None = None, *, environment: Mapping[str, str] | None = None) -> None:
        values = os.environ if environment is None else environment
        given = value if value is not None else values.get(TOKEN_ENV)
        self._value = given.strip() if given and given.strip() else None
        if self._value is not None and len(self._value) < MIN_TOKEN_LENGTH:
            # The API refuses the same: a guessable token is no token, and unlocking has no
            # attempt limit.
            raise StudioTokenError(f"{TOKEN_ENV} must be at least {MIN_TOKEN_LENGTH} characters.")
        suffix = values.get("LITTLEPRESS_STUDIO_COOKIE_SUFFIX", "")
        if suffix and not re.fullmatch(r"[A-Za-z0-9_-]+", suffix):
            raise StudioTokenError("LITTLEPRESS_STUDIO_COOKIE_SUFFIX must be a valid cookie name suffix.")
        self.cookie_name = f"{COOKIE}_{suffix}" if suffix else COOKIE
        #: Set by the operator; only an explicit token may serve other machines.
        self.explicit = self._value is not None
        self._file = token_file(values)

    def value(self) -> str:
        if self._value is None:
            found = _read(self._file)
            try:
                self._value = found or _write_new(self._file)
            except OSError as error:
                raise StudioTokenError(
                    f"{TOKEN_ENV} is not set and {self._file} could not be written. Set {TOKEN_ENV}."
                ) from error
            logger.info(
                "%s is not set; the studio token is in %s (this machine only).", TOKEN_ENV, self._file
            )
        return self._value

    def matches(self, supplied: str | None) -> bool:
        if not supplied:
            return False
        return hmac.compare_digest(supplied.encode("utf-8"), self.value().encode("utf-8"))


def _error(status: int, code: str, message: str) -> JSONResponse:
    headers = dict(_HEADERS)
    if status == 401:
        headers["WWW-Authenticate"] = "Bearer"
    return JSONResponse(
        status_code=status,
        content={"error": {"code": code, "message": message, "retryable": False, "details": []}},
        headers=headers,
    )


def token_required() -> JSONResponse:
    """The refusal the page answers with its "Enter the Playground token" prompt."""
    return _error(401, "token_required", "Enter the Playground token (LITTLEPRESS_TOKEN).")


def _bearer(connection: HTTPConnection) -> str | None:
    scheme, _, value = connection.headers.get("authorization", "").partition(" ")
    if scheme.lower() == "bearer" and value.strip():
        return value.strip()
    return None


def _open(scope: Scope) -> bool:
    path: str = scope["path"]
    method: str = scope["method"]
    if path in OPEN_PATHS:
        return True
    if method == "OPTIONS":
        # A CORS preflight carries no credentials; CORSMiddleware answers it outside this one.
        return any(name == b"access-control-request-method" for name, _ in scope["headers"])
    return method == "POST" and path == UNLOCK_PATH


class StudioTokenMiddleware:
    """ASGI middleware, so streamed responses pass through untouched once allowed."""

    def __init__(self, app: ASGIApp, *, token: StudioToken, local_origin: str | None = None) -> None:
        self.app = app
        self.token = token
        if local_origin is not None:
            match = _LOCAL_ORIGIN.fullmatch(local_origin)
            if match is None or int(match[1]) > 65535:
                raise ValueError(f"{LOCAL_ORIGIN_ENV} must be an HTTP origin on 127.0.0.1 with a port.")
        self.local_origin = local_origin

    def _local_browser(self, scope: Scope, connection: HTTPConnection) -> bool:
        assert self.local_origin is not None
        if connection.headers.getlist("host") != [self.local_origin.removeprefix("http://")]:
            return False
        origins = connection.headers.getlist("origin")
        if origins:
            return origins == [self.local_origin]
        # Same-origin fetch GET and EventSource can omit Origin. Writes always need it.
        return scope["method"] in {"GET", "HEAD"} and connection.headers.getlist(
            "sec-fetch-site"
        ) == ["same-origin"]

    def _direct_loopback(self, scope: Scope) -> bool:
        server = scope.get("server")
        return self.local_origin is not None and server is not None and is_loopback(server[0])

    def _token_matches(self, connection: HTTPConnection) -> bool:
        return self.token.matches(_bearer(connection) or connection.cookies.get(self.token.cookie_name))

    def _from_this_machine_or_explicit(self, scope: Scope) -> bool:
        server = scope.get("server")
        return self.token.explicit or is_loopback(server[0] if server else None)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "lifespan" or (scope["type"] == "http" and _open(scope)):
            await self.app(scope, receive, send)
            return
        if scope["type"] != "http":
            # Native voice WebSockets still need the Studio token and the route's call ticket.
            if (
                scope["type"] == "websocket"
                and self._from_this_machine_or_explicit(scope)
                and self._token_matches(HTTPConnection(scope))
            ):
                await self.app(scope, receive, send)
            elif scope["type"] == "websocket":
                await send({"type": "websocket.close", "code": 1008})
            return
        if not self._from_this_machine_or_explicit(scope):
            response = _error(
                403,
                "token_not_configured",
                f"Set {TOKEN_ENV} on the studio to use it from another device.",
            )
        else:
            connection = HTTPConnection(scope)
            if self._direct_loopback(scope):
                if self.token.matches(_bearer(connection)) or self._local_browser(scope, connection):
                    await self.app(scope, receive, send)
                    return
                response = _error(403, "studio_origin_required", "Use this Studio's local page or send a Bearer token.")
            elif self._token_matches(connection):
                await self.app(scope, receive, send)
                return
            else:
                response = token_required()
        await response(scope, receive, send)


class UnlockBody(BaseModel):
    token: str = Field(min_length=1, max_length=512)


def create_unlock_router(token: StudioToken) -> APIRouter:
    router = APIRouter()

    @router.post(UNLOCK_PATH, status_code=204)
    async def unlock(body: UnlockBody, request: Request) -> Response:
        """Check the token once and keep it in an HttpOnly cookie for the page and its streams."""
        server = request.scope.get("server")
        if not token.explicit and not is_loopback(server[0] if server else None):
            return _error(
                403,
                "token_not_configured",
                f"Set {TOKEN_ENV} on the studio to use it from another device.",
            )
        if not token.matches(body.token.strip()):
            return _error(401, "token_invalid", "This is not the studio token.")
        response = Response(status_code=204, headers=_HEADERS)
        response.set_cookie(
            token.cookie_name,
            body.token.strip(),
            max_age=COOKIE_SECONDS,
            path="/",
            httponly=True,
            samesite="strict",
            secure=request.url.scheme == "https",
        )
        return response

    return router


__all__ = [
    "COOKIE",
    "StudioToken",
    "StudioTokenError",
    "StudioTokenMiddleware",
    "TOKEN_ENV",
    "UNLOCK_PATH",
    "create_unlock_router",
    "is_loopback",
    "token_file",
    "token_required",
]
