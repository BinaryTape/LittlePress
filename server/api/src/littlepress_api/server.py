"""Server entrypoint that orders shutdown correctly.

Uvicorn drains open connections *before* it runs the lifespan shutdown. That ordering
deadlocks this service on its own: an open SSE stream waits for its run to reach a
terminal event, the run waits to be cancelled, and the cancellation only arrives at
lifespan shutdown, which is waiting for the stream to close.

The fix is to begin draining when the process is asked to stop, not when the connections
are already gone. `handle_exit` is the hook Uvicorn calls from its signal handler, so
wrapping it lets the app cancel in-flight generations first; those runs then emit terminal
events, the SSE streams close on their own, and Uvicorn's ordinary drain proceeds. The
lifespan shutdown still runs afterwards as a final sweep. Other hosts must trigger
`begin_draining` before waiting for SSE connections, or they can reproduce the deadlock.

Run it with `python -m littlepress_api.server` or `littlepress_api.server:run`. It listens on
`LITTLEPRESS_HOST` (default 127.0.0.1) and `PORT` (default 8080). Any address other than
loopback needs `LITTLEPRESS_TOKEN` set explicitly; a token this machine generated for itself is
only good for loopback (`littlepress_api.core.token`), so the server refuses to start instead.
For `--reload` during development, use Uvicorn's factory mode:
`uvicorn --factory littlepress_api.main:create_app`.
"""

from __future__ import annotations

import logging
import os
from typing import Any

import uvicorn
from fastapi import FastAPI

from littlepress_api.core.config import Settings
from littlepress_api.core.token import is_loopback
from littlepress_api.main import create_app


def build_server(app: FastAPI | None = None, **config: Any) -> uvicorn.Server:
    """Return a Uvicorn server that tells the app to drain before connections are closed."""
    instance = app if app is not None else create_app()
    server = uvicorn.Server(uvicorn.Config(instance, **config))
    inherited_handle_exit = server.handle_exit

    def handle_exit(sig: int, frame: Any) -> None:
        begin_draining = getattr(instance.state, "begin_draining", None)
        if begin_draining is not None:
            begin_draining()
        inherited_handle_exit(sig, frame)

    server.handle_exit = handle_exit  # type: ignore[method-assign]
    return server


def run(app: FastAPI | None = None, **config: Any) -> None:
    # Enable our operational events without enabling third-party HTTP client logs,
    # which may include URLs and provider credentials. Configure only the entrypoint.
    app_logger = logging.getLogger("littlepress_api")
    app_logger.setLevel(logging.INFO)
    if not app_logger.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s"))
        app_logger.addHandler(handler)
    config.setdefault("host", os.environ.get("LITTLEPRESS_HOST", "").strip() or "127.0.0.1")
    config.setdefault("port", int(os.environ.get("PORT", "8080")))
    if app is None:
        settings = Settings()
        refuse_an_open_address_without_a_token(str(config["host"]), settings)
        app = create_app(settings)
    elif not is_loopback(str(config["host"])) and not getattr(app.state, "token_is_explicit", True):
        raise SystemExit(_OPEN_ADDRESS_REFUSAL.format(host=config["host"]))
    build_server(app, **config).run()


_OPEN_ADDRESS_REFUSAL = (
    "Refusing to listen on {host}: other machines could reach it, and LITTLEPRESS_TOKEN is not "
    "set. Set LITTLEPRESS_TOKEN to a long random value (for example the output of "
    "`python -c 'import secrets; print(secrets.token_urlsafe(32))'`), or listen on 127.0.0.1."
)


def refuse_an_open_address_without_a_token(host: str, settings: Settings) -> None:
    """A non-loopback address needs a token someone chose and handed out on purpose."""
    if not is_loopback(host) and settings.token is None:
        raise SystemExit(_OPEN_ADDRESS_REFUSAL.format(host=host))


if __name__ == "__main__":
    run()
