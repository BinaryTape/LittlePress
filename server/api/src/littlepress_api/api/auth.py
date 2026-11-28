"""One place where a request becomes a `Principal`: the shared token.

The service runs on a developer's machine or wherever a customer deploys it, and neither form
guards the routes for us, so an unguarded route is an open route. The guard is a router-level
dependency, and `PUBLIC_ROUTES` is the explicit list of routes, each a method and an exact path,
allowed to skip it. Forgetting is a failing test rather than an open endpoint; see
`tests/test_auth_spine.py`.

There is one secret (`LITTLEPRESS_TOKEN`, `littlepress_api.core.token`) and one caller: every
request that carries it acts as `STUDIO_PRINCIPAL`. The comparison is constant-time.

The dependency keeps `authorization` as a declared `Header` parameter on purpose. FastAPI
carries a dependency's own parameters into the exported OpenAPI document, so moving the
parse out of the handlers leaves the published contract unchanged.
"""

from __future__ import annotations

import hashlib
import hmac

from fastapi import Depends, Header, Request, status

from littlepress_api.api.errors import refusal
from littlepress_api.core.token import is_loopback
from littlepress_api.runs.store import Principal


# Paths that answer without the token, each for a stated reason. Anything not listed here
# must go through `require_principal`.
# Exact method and path pairs: a public route does not open another method on the same path,
# nor any path below it.
PUBLIC_ROUTES: frozenset[tuple[str, str]] = frozenset(
    {
        # Probed by container health checks and uptime monitoring, which cannot carry a
        # credential. It reveals no run, key or address.
        ("GET", "/health"),
    }
)

#: The caller behind the token. Runs, idempotency keys and diagnostics are all stored under it.
STUDIO_PRINCIPAL = Principal(tenant_id="littlepress", project_id="studio", environment="live")


def token_digest(token: str) -> bytes:
    """What `app.state.token_digest` holds: compared at a fixed size, whatever was sent."""
    return hashlib.sha256(token.encode("utf-8")).digest()


def require_principal(
    request: Request, authorization: str | None = Header(default=None)
) -> Principal:
    """Check the bearer token, or refuse the request.

    A missing or malformed header and a wrong token get different messages, which tells a
    caller whether they forgot the header or mistyped the token. Every wrong token gets the
    same one, so the endpoint is no oracle.
    """
    # A token this machine generated for itself serves this machine only, however the server was
    # started (`uvicorn --factory … --host 0.0.0.0` skips the start-up refusal in `server.py`).
    server = request.scope.get("server")
    if not getattr(request.app.state, "token_is_explicit", True) and not (
        server and is_loopback(str(server[0]))
    ):
        raise refusal(
            status.HTTP_403_FORBIDDEN,
            "token_not_configured",
            "Set LITTLEPRESS_TOKEN on the server to use it from another machine.",
        )
    if not authorization or not authorization.startswith("Bearer "):
        raise refusal(
            status.HTTP_401_UNAUTHORIZED,
            "invalid_credential",
            "Bearer token required.",
            path="/header/Authorization",
        )
    expected: bytes = request.app.state.token_digest
    supplied = token_digest(authorization.removeprefix("Bearer "))
    if not hmac.compare_digest(supplied, expected):
        raise refusal(
            status.HTTP_401_UNAUTHORIZED,
            "invalid_credential",
            "Unknown token.",
            path="/header/Authorization",
        )
    return STUDIO_PRINCIPAL


#: Use on a router whose handlers need the identity: `principal: Principal = CallerPrincipal`.
CallerPrincipal = Depends(require_principal)

#: Use on a router whose handlers only need the request refused when unauthenticated.
AUTHENTICATED = [Depends(require_principal)]


__all__ = [
    "AUTHENTICATED",
    "PUBLIC_ROUTES",
    "STUDIO_PRINCIPAL",
    "CallerPrincipal",
    "require_principal",
    "token_digest",
]
