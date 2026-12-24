"""FastAPI entry point for the local LittlePress Playground service."""

from __future__ import annotations

from importlib.metadata import version
import os

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from starlette.responses import FileResponse

from littlepress_integrations import HttpTransport
from littlepress_playground.answer_demo import create_answer_demo_router
from littlepress_playground.aegis_live.program_service import ProgramService
from littlepress_playground.aegis_live.router import create_aegis_live_router
from littlepress_playground.local_keys import SelectedKeys, create_local_keys_router
from littlepress_playground.cloud_generation import (
    CloudRelayConfig,
    create_cloud_generation_router,
)
from littlepress_playground.diagnostics import (
    InternalDiagnosticsConfig,
    create_internal_diagnostics_router,
)
from littlepress_playground.preview.compose import create_compose_preview_router
from littlepress_playground.preview.fonts import preview_cjk_font_path
from littlepress_playground.preview.native import PREVIEW_HEADERS
from littlepress_playground.preview.swiftui import create_swiftui_preview_router
from littlepress_playground.studio_token import (
    LOCAL_ORIGIN_ENV,
    StudioToken,
    StudioTokenMiddleware,
    create_unlock_router,
)
from littlepress_playground.widget_actions import WidgetActionRegistry


PLAYGROUND_VERSION = version("littlepress-playground")
# The dev server ports this repo starts on. A page served from anywhere else is a deliberate
# choice (`LITTLEPRESS_PLAYGROUND_ORIGINS`, comma-separated) because the browser reports a
# rejected cross-origin request as a bare `Failed to fetch`, which nobody can act on.
PLAYGROUND_DEV_ORIGINS = tuple(
    f"http://{host}:{port}"
    for port in ("5173", "5174", "5175")
    for host in ("localhost", "127.0.0.1")
)


def playground_origins() -> list[str]:
    """Allow the dev servers above plus any origin the operator names.

    A preview started on another port (a second checkout, a screenshot run) needs this: the
    preview and catalog endpoints are fetched cross-origin, so without its origin the page
    shows an error instead of the picture.
    """
    extra = [
        origin.strip().rstrip("/")
        for origin in os.environ.get("LITTLEPRESS_PLAYGROUND_ORIGINS", "").split(",")
        if origin.strip()
    ]
    return [*PLAYGROUND_DEV_ORIGINS, *extra]


def create_app(
    *,
    cloud_relay_config: CloudRelayConfig | None = None,
    cloud_relay_transport: HttpTransport | None = None,
    cloud_action_registry: WidgetActionRegistry | None = None,
    diagnostics_config: InternalDiagnosticsConfig | None = None,
    diagnostics_transport: httpx.AsyncBaseTransport | None = None,
    studio_token: StudioToken | None = None,
    local_keys_transport: httpx.AsyncBaseTransport | None = None,
    aegis_programs_transport: httpx.AsyncBaseTransport | None = None,
) -> FastAPI:
    """Build the Playground service without initializing a generation engine.

    `studio_token` defaults to `LITTLEPRESS_TOKEN` (see studio_token.py); the relays to the API
    send the same token.
    """

    # No built-in /docs, /redoc or /openapi.json: this is an internal service with no public API.
    app = FastAPI(
        title="LittlePress Playground",
        version=PLAYGROUND_VERSION,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    token = studio_token or StudioToken()
    # Read (or generate) the token at startup, so its log line comes first and a token file
    # that cannot be written stops the service instead of failing every request.
    app.router.add_event_handler("startup", token.value)
    app.include_router(create_unlock_router(token))
    app.include_router(create_compose_preview_router())
    app.include_router(create_swiftui_preview_router())
    app.include_router(
        create_internal_diagnostics_router(
            diagnostics_config, transport=diagnostics_transport, token=token.value
        )
    )
    app.include_router(
        create_cloud_generation_router(
            cloud_relay_config,
            transport=cloud_relay_transport,
            action_registry=cloud_action_registry,
            token=token.value,
        )
    )
    app.include_router(
        create_local_keys_router(token=token.value, transport=local_keys_transport)
    )
    app.include_router(
        create_aegis_live_router(
            keys=SelectedKeys(token=token.value, transport=local_keys_transport),
            programs=ProgramService(token=token.value, transport=aegis_programs_transport),
        )
    )
    app.include_router(
        create_answer_demo_router(
            cloud_relay_config, transport=cloud_relay_transport, token=token.value
        )
    )
    # Added before CORS so CORS stays outermost: preflights never reach the token check, and
    # its 401 answers still carry the CORS headers.
    app.add_middleware(
        StudioTokenMiddleware, token=token, local_origin=os.environ.get(LOCAL_ORIGIN_ENV) or None
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=playground_origins(),
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=PREVIEW_HEADERS,
    )

    @app.get("/api/preview/fonts/cjk")
    async def preview_cjk_font() -> FileResponse:
        """Serve the CJK font shared by the local previews."""

        path = preview_cjk_font_path()
        if path is None:
            raise HTTPException(
                status_code=404,
                detail="No preview CJK font. Run playground/scripts/fetch-preview-fonts.sh.",
            )
        return FileResponse(path, media_type="font/otf", headers={"Cache-Control": "max-age=86400"})

    @app.get("/health")
    async def health() -> dict[str, str]:
        return {
            "status": "ok",
            "service": "playground",
            "version": PLAYGROUND_VERSION,
        }

    return app


app = create_app()
