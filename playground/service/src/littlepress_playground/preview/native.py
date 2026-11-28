"""Playground-only, bounded proxy to the local read-only native renderers."""

import asyncio
import base64
import json
import os
import re
import struct
from dataclasses import dataclass
from pathlib import Path
from threading import BoundedSemaphore
from typing import Any, Literal

import httpx
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator
from starlette.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool

from littlepress_foundation.contracts import SurfaceArtifact

MAX_REQUEST_BYTES = 2 * 1024 * 1024
MAX_REQUEST_READ_SECONDS = 10.0
MAX_IMAGE_BYTES = 24 * 1024 * 1024
PREVIEW_HEADERS = [
    "X-LittlePress-Preview-Width",
    "X-LittlePress-Preview-Height",
    "X-LittlePress-Preview-Diagnostics",
    "X-LittlePress-Preview-Density",
    "X-LittlePress-Preview-Content-Height",
]
# A full page (`fit_content`) is as tall as its content, up to this many dp / pt, always at 2x.
FULL_PAGE_MAX_HEIGHT = 4000
FULL_PAGE_SCALE = 2
# The tallest canvas without `fit_content`; unchanged since before full pages existed.
FIXED_MAX_HEIGHT = 1600
# The widest Compose canvas: the unfolded Pixel 11 Pro Fold's full page, 852 dp less two
# 16 dp margins.
COMPOSE_MAX_WIDTH = 820

# Pixel width, height and density of each fixed canvas; the JVM worker keeps the same table and
# this one checks what it returns. The densities are the ones Android Studio's device list gives
# (platform/tools/adt/idea commit ae3a1b85): xxhdpi (3x) for Pixel 10 Pro and 390 dpi (2.4375x)
# for Pixel 11 Pro Fold.
COMPOSE_DEVICE_PROFILES = {
    "pixel-10-pro": (1280, 2856, 3.0),
    "pixel-11-pro-fold-folded": (1080, 2342, 2.4375),
    "pixel-11-pro-fold-unfolded": (2076, 2152, 2.4375),
}


def _full_page_viewport(
    fit_content: bool, device_profile: str | None, fields_set: set[str],
    height_field: str, scale_field: str, scale: int, height: int,
) -> None:
    if fit_content:
        if device_profile:
            raise ValueError("A full page cannot use a fixed device profile.")
        if scale_field in fields_set and scale != FULL_PAGE_SCALE:
            raise ValueError("A full page is always rendered at 2x.")
    elif height > FIXED_MAX_HEIGHT:
        raise ValueError(f"{height_field} above {FIXED_MAX_HEIGHT} needs fit_content.")


class ComposePreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    surface: dict[str, Any]
    width_dp: int = Field(default=440, ge=320, le=COMPOSE_MAX_WIDTH)
    # Without fit_content at most FIXED_MAX_HEIGHT; with it, the cap on the page's height.
    height_dp: int = Field(default=1000, ge=200, le=FULL_PAGE_MAX_HEIGHT)
    density: int = Field(default=2, ge=1, le=2)
    device_profile: Literal[
        "pixel-10-pro",
        "pixel-11-pro-fold-folded",
        "pixel-11-pro-fold-unfolded",
    ] | None = None
    fit_content: bool = False

    @model_validator(mode="after")
    def exclusive_viewport(self) -> "ComposePreviewRequest":
        if self.device_profile and self.model_fields_set & {"width_dp", "height_dp", "density"}:
            raise ValueError("A fixed device profile cannot override its viewport.")
        _full_page_viewport(
            self.fit_content, self.device_profile, self.model_fields_set,
            "height_dp", "density", self.density, self.height_dp,
        )
        if self.fit_content:
            if "height_dp" not in self.model_fields_set:
                self.height_dp = FULL_PAGE_MAX_HEIGHT
            self.density = FULL_PAGE_SCALE
        return self


class SwiftUIPreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    surface: dict[str, Any]
    width_pt: int = Field(default=402, ge=320, le=800)
    # Without fit_content at most FIXED_MAX_HEIGHT; with it, the cap on the page's height.
    height_pt: int = Field(default=874, ge=200, le=FULL_PAGE_MAX_HEIGHT)
    scale: int = Field(default=3, ge=1, le=3)
    device_profile: Literal["iphone-17-pro"] | None = None
    fit_content: bool = False

    @model_validator(mode="after")
    def exclusive_viewport(self) -> "SwiftUIPreviewRequest":
        if self.device_profile and self.model_fields_set & {"width_pt", "height_pt", "scale"}:
            raise ValueError("A fixed device profile cannot override its viewport.")
        _full_page_viewport(
            self.fit_content, self.device_profile, self.model_fields_set,
            "height_pt", "scale", self.scale, self.height_pt,
        )
        if self.fit_content:
            if "height_pt" not in self.model_fields_set:
                self.height_pt = FULL_PAGE_MAX_HEIGHT
            self.scale = FULL_PAGE_SCALE
        return self


@dataclass(frozen=True)
class NativePreviewWorker:
    name: str
    route: str
    renderer: str
    port: int
    port_env: str
    request_type: type[ComposePreviewRequest] | type[SwiftUIPreviewRequest]
    viewport_fields: frozenset[str]
    start_hint: str


COMPOSE = NativePreviewWorker(
    "Compose", "compose", "compose-desktop", 8210, "LITTLEPRESS_COMPOSE_PREVIEW_PORT",
    ComposePreviewRequest, frozenset({"width_dp", "height_dp", "density"}),
    "Start the JVM preview worker.",
)
SWIFTUI = NativePreviewWorker(
    "SwiftUI", "swiftui", "swiftui-catalyst", 8211, "LITTLEPRESS_SWIFTUI_PREVIEW_PORT",
    SwiftUIPreviewRequest, frozenset({"width_pt", "height_pt", "scale"}),
    "Start the Mac Catalyst preview worker on this Mac.",
)


#: Why the development launcher did not start a worker (`LITTLEPRESS_<ROUTE>_PREVIEW_OFF`), as the
#: page is told it. The code is the `error_type` the page reads to say it in the reader's language.
OFF_REASONS = {
    "android_sdk_missing": (
        "No Android SDK was found on this computer, so the Compose preview did not start. Install"
        " Android Studio, or set ANDROID_HOME, then run ./scripts/dev.sh again."
    ),
}


def _off(worker: NativePreviewWorker) -> JSONResponse | None:
    reason = os.environ.get(f"LITTLEPRESS_{worker.route.upper()}_PREVIEW_OFF", "").strip()
    if not reason:
        return None
    known = reason in OFF_REASONS
    return JSONResponse(
        status_code=503,
        content={
            "detail": OFF_REASONS[reason] if known else f"{worker.name} preview did not start.",
            "error_type": reason if known else "preview_off",
        },
    )


def _client() -> httpx.AsyncClient:
    # Never inherit a proxy or credentials from the caller's environment.
    return httpx.AsyncClient(
        timeout=httpx.Timeout(20.0, connect=1.0), follow_redirects=False, trust_env=False
    )


def _worker_url(path: str, worker: NativePreviewWorker) -> str:
    try:
        port = int(os.environ.get(worker.port_env, str(worker.port)))
        if not 1024 <= port <= 65535:
            raise ValueError
    except ValueError as exc:
        raise HTTPException(503, f"Invalid {worker.name} preview port configuration.") from exc
    host = "127.0.0.1"
    if worker is COMPOSE:
        host = os.environ.get("LITTLEPRESS_COMPOSE_PREVIEW_HOST", host)
        # An operator selects only the fixed hosted service or local development.
        # Request payloads can never choose a destination or send credentials.
        if host not in {"127.0.0.1", "compose-preview"}:
            raise HTTPException(503, "Invalid Compose preview host configuration.")
    return f"http://{host}:{port}{path}"


# Sample photos (the image presets). Their data names each photo by its published address; the
# Playground keeps its own copy (`playground/web/public/samples/images`; a deployed service is given
# that folder in LITTLEPRESS_PLAYGROUND_SAMPLE_IMAGES) and Web shows it at /samples/images/. The
# native workers never fetch an image: like an app using the SDK, this service hands over the copy
# for either address. Any other address is drawn as missing.
SAMPLE_IMAGE_PREFIX = "https://littlepress.ai/samples/images/"
PLAYGROUND_SAMPLE_IMAGES = "/samples/images/"
_SAMPLE_IMAGE_NAME = re.compile(r"[a-z0-9][a-z0-9-]{0,80}\.(?:webp|png|jpe?g)")
MAX_SAMPLE_IMAGES = 16
MAX_SAMPLE_IMAGE_BYTES = 1024 * 1024
# The workers refuse a request over 2 MiB. Photos are added only while the whole request stays
# under it, so a large card still renders, with placeholders, instead of failing.
MAX_WORKER_REQUEST_BYTES = 2 * 1024 * 1024 - 16 * 1024


def _sample_image_folder() -> Path:
    configured = os.environ.get("LITTLEPRESS_PLAYGROUND_SAMPLE_IMAGES")
    if configured:
        return Path(configured)
    return Path(__file__).resolve().parents[4] / "web" / "public" / "samples" / "images"


def sample_images(surface: dict[str, Any], room: int = MAX_WORKER_REQUEST_BYTES) -> dict[str, str]:
    """The sample photos a surface names, as base64, for the worker's ``images`` field.

    ``room`` is how many bytes the request may still grow by; a photo that does not fit is
    left out and drawn as a placeholder.

    The Compose preset build (``playground/web/scripts/build-compose-preset-previews.mjs``) attaches
    photos to the saved presets with the same limits; keep the two in step. Today no preset reaches
    a limit; if one does, the two may leave out different photos, so its baked image could differ
    from a live render.
    """
    folder = _sample_image_folder()
    found: dict[str, str] = {}
    total = 0
    pending: list[Any] = [surface]
    while pending:
        value = pending.pop()
        if isinstance(value, dict):
            pending.extend(value.values())
        elif isinstance(value, list):
            pending.extend(value)
        elif isinstance(value, str) and value not in found and value.startswith(
            (SAMPLE_IMAGE_PREFIX, PLAYGROUND_SAMPLE_IMAGES)
        ):
            name = value.removeprefix(SAMPLE_IMAGE_PREFIX).removeprefix(PLAYGROUND_SAMPLE_IMAGES)
            path = folder / name
            if not _SAMPLE_IMAGE_NAME.fullmatch(name) or not path.is_file():
                continue
            data = path.read_bytes()
            encoded = base64.b64encode(data).decode("ascii")
            # The entry as it appears in the JSON request: the quoted key and value and the
            # punctuation around them.
            grows = len(json.dumps(value)) + len(encoded) + 4
            if (
                len(found) >= MAX_SAMPLE_IMAGES
                or total + len(data) > MAX_SAMPLE_IMAGE_BYTES
                or grows > room
            ):
                continue
            total += len(data)
            room -= grows
            found[value] = encoded
    return found


def _validate_surface(surface: dict[str, Any]) -> None:
    try:
        SurfaceArtifact.model_validate(surface)
    except (ValidationError, ValueError, RecursionError) as exc:
        raise HTTPException(422, "A complete, pinned SurfaceArtifact is required.") from exc


# The SDK decoders' JSON nesting limit (StaticSurfaceDecoder.MAX_JSON_DEPTH on Android, the same
# 48 on iOS); the workers refuse deeper input before parsing it.
MAX_JSON_DEPTH = 48


def _check_nesting(surface: dict[str, Any]) -> None:
    """Refuse JSON nested deeper than the SDK decoders read, before the expensive validation.

    Nothing else is counted: the SDK decoders read a surface of any length, as the Web renderer
    does, so a long Report is not refused for its components, messages, array items or text.
    """
    pending: list[tuple[Any, int]] = [(surface, 0)]
    while pending:
        value, depth = pending.pop()
        if depth > MAX_JSON_DEPTH:
            raise HTTPException(
                413, f"Native preview input nests deeper than {MAX_JSON_DEPTH} levels."
            )
        if isinstance(value, dict):
            pending.extend((item, depth + 1) for item in value.values())
        elif isinstance(value, list):
            pending.extend((item, depth + 1) for item in value)


async def _read_request(
    request: Request, worker: NativePreviewWorker
) -> ComposePreviewRequest | SwiftUIPreviewRequest:
    if request.headers.get("content-type", "").split(";", 1)[0] != "application/json":
        raise HTTPException(415, f"{worker.name} preview requires application/json.")
    body = bytearray()
    try:
        async with asyncio.timeout(MAX_REQUEST_READ_SECONDS):
            async for chunk in request.stream():
                if len(body) + len(chunk) > MAX_REQUEST_BYTES:
                    raise HTTPException(413, f"{worker.name} preview input exceeds 2 MiB.")
                body.extend(chunk)
    except TimeoutError as exc:
        raise HTTPException(408, f"{worker.name} preview upload timed out.") from exc
    try:
        return worker.request_type.model_validate_json(bytes(body))
    except (ValidationError, ValueError, RecursionError) as exc:
        raise HTTPException(422, f"Invalid {worker.name} preview input or dimensions.") from exc


def _diagnostics(header: str | None) -> str:
    if not header:
        return "[]"
    if len(header) > 16_384:
        raise HTTPException(502, "Native worker returned oversized diagnostics.")
    try:
        values = json.loads(header)
    except ValueError as exc:
        raise HTTPException(502, "Native worker returned invalid diagnostics.") from exc
    if not isinstance(values, list) or any(not isinstance(value, str) for value in values):
        raise HTTPException(502, "Native worker returned invalid diagnostics.")
    return json.dumps([value[:500] for value in values[:20]], ensure_ascii=True)


def _content_height(header: str | None) -> str:
    """The full page's measured content height, forwarded as the worker sent it."""
    try:
        value = float(header or "")
    except ValueError as exc:
        raise HTTPException(502, "Native worker returned an invalid content height.") from exc
    if not 0 < value <= 1_000_000 or len(header or "") > 32:
        raise HTTPException(502, "Native worker returned an invalid content height.")
    return header or ""


def create_native_preview_router(worker: NativePreviewWorker) -> APIRouter:
    router = APIRouter(prefix=f"/api/preview/{worker.route}", tags=[f"{worker.route}-preview"])
    admission = BoundedSemaphore(2)

    @router.get("/health", response_model=None)
    async def health() -> dict[str, str] | Response:
        if (off := _off(worker)) is not None:
            return off
        try:
            async with _client() as client:
                result = await client.get(_worker_url("/health", worker), timeout=2.0)
                if result.status_code != 200:
                    raise HTTPException(503, f"{worker.name} preview worker is not ready.")
                payload = result.json()
                if payload.get("renderer") != worker.renderer or payload.get("status") != "ok":
                    raise HTTPException(502, "The configured worker is not a native renderers.")
                return {"status": "ok", "renderer": worker.renderer}
        except httpx.HTTPError as exc:
            raise HTTPException(503, f"{worker.name} preview worker is offline.") from exc
        except (ValueError, AttributeError) as exc:
            raise HTTPException(502, f"{worker.name} returned an invalid health response.") from exc

    async def render_admitted(request: Request) -> Response:
        payload = await _read_request(request, worker)
        _check_nesting(payload.surface)
        await run_in_threadpool(_validate_surface, payload.surface)
        # Without fit_content the worker gets exactly the fields it got before full pages.
        worker_payload = payload.model_dump(
            exclude=(
                set(worker.viewport_fields) | {"fit_content"}
                if payload.device_profile
                else {"device_profile"}
                if payload.fit_content
                else {"device_profile", "fit_content"}
            )
        )
        room = MAX_WORKER_REQUEST_BYTES - len(json.dumps(worker_payload)) - len(',"images":{}')
        images = await run_in_threadpool(sample_images, payload.surface, room)
        if images:
            worker_payload["images"] = images
        try:
            async with _client() as client:
                async with client.stream(
                    "POST", _worker_url("/render", worker), json=worker_payload
                ) as result:
                    if result.status_code != 200:
                        if result.status_code == 503:
                            dev_state = (
                                result.headers.get("x-littlepress-dev-service-state", "")
                                .strip()
                                .lower()
                            )
                            if dev_state == "building":
                                return JSONResponse(
                                    status_code=503,
                                    content={
                                        "detail": (
                                            f"{worker.name} preview is still building; wait or "
                                            "check the launch terminal."
                                        ),
                                        "error_type": "preview_building",
                                    },
                                )
                            if dev_state == "starting":
                                return JSONResponse(
                                    status_code=503,
                                    content={
                                        "detail": (
                                            f"{worker.name} preview service is starting; "
                                            "retry shortly."
                                        ),
                                        "error_type": "preview_starting",
                                    },
                                )
                            if dev_state == "failed":
                                return JSONResponse(
                                    status_code=503,
                                    content={
                                        "detail": (
                                            f"{worker.name} preview service did not start; "
                                            "check the launch terminal for the reason."
                                        ),
                                        "error_type": "preview_not_started",
                                    },
                                )
                            raise HTTPException(
                                503,
                                f"{worker.name} preview is busy; retry after the current previews.",
                            )
                        status = (
                            result.status_code
                            if result.status_code in {400, 413, 422, 504}
                            else 502
                        )
                        raise HTTPException(status, f"{worker.name} could not render this surface.")
                    if result.headers.get("content-type", "").split(";", 1)[0] != "image/png":
                        raise HTTPException(502, f"{worker.name} did not return a PNG image.")
                    image = bytearray()
                    async for chunk in result.aiter_bytes():
                        if len(image) + len(chunk) > MAX_IMAGE_BYTES:
                            raise HTTPException(
                                502, f"{worker.name} image exceeds the preview size limit."
                            )
                        image.extend(chunk)
                    if (
                        len(image) < 24
                        or image[:8] != b"\x89PNG\r\n\x1a\n"
                        or image[12:16] != b"IHDR"
                    ):
                        raise HTTPException(502, f"{worker.name} returned an invalid PNG image.")
                    width, height = struct.unpack(">II", image[16:24])
                    content_height = (
                        _content_height(result.headers.get(PREVIEW_HEADERS[4]))
                        if payload.fit_content
                        else None
                    )
                    if isinstance(payload, SwiftUIPreviewRequest) and payload.fit_content:
                        try:
                            density = float(result.headers.get(PREVIEW_HEADERS[3], ""))
                        except ValueError as exc:
                            raise HTTPException(502, "SwiftUI returned invalid scale.") from exc
                        valid_dimensions = (
                            width == payload.width_pt * FULL_PAGE_SCALE
                            and 0 < height <= payload.height_pt * FULL_PAGE_SCALE
                            and density == FULL_PAGE_SCALE
                        )
                    elif isinstance(payload, SwiftUIPreviewRequest):
                        scale = 3 if payload.device_profile else payload.scale
                        expected_width = 402 if payload.device_profile else payload.width_pt
                        expected_height = 874 if payload.device_profile else payload.height_pt
                        try:
                            density = float(result.headers.get(PREVIEW_HEADERS[3], ""))
                        except ValueError as exc:
                            raise HTTPException(502, "SwiftUI returned invalid scale.") from exc
                        valid_dimensions = (
                            width == expected_width * scale
                            and height == expected_height * scale
                            and density == scale
                        )
                    elif payload.device_profile:
                        expected_width, expected_height, expected_density = (
                            COMPOSE_DEVICE_PROFILES[payload.device_profile]
                        )
                        try:
                            density = float(result.headers.get(PREVIEW_HEADERS[3], ""))
                        except ValueError as exc:
                            raise HTTPException(502, f"{worker.name} returned invalid density.") from exc
                        valid_dimensions = (
                            width == expected_width
                            and height == expected_height
                            and density == expected_density
                        )
                    else:
                        density = float(payload.density)
                        valid_dimensions = (
                            width == payload.width_dp * payload.density
                            and 0 < height <= payload.height_dp * payload.density
                        )
                    if not valid_dimensions:
                        raise HTTPException(502, f"{worker.name} returned unexpected image dimensions.")
                    headers = {
                        "Cache-Control": "no-store",
                        PREVIEW_HEADERS[0]: str(width),
                        PREVIEW_HEADERS[1]: str(height),
                        PREVIEW_HEADERS[3]: str(density),
                        PREVIEW_HEADERS[2]: _diagnostics(result.headers.get(PREVIEW_HEADERS[2])),
                    }
                    if content_height is not None:
                        headers[PREVIEW_HEADERS[4]] = content_height
                    return Response(bytes(image), media_type="image/png", headers=headers)
        except httpx.TimeoutException as exc:
            raise HTTPException(
                504, f"{worker.name} preview timed out; retry after the current render."
            ) from exc
        except httpx.HTTPError as exc:
            raise HTTPException(
                503, f"{worker.name} preview worker is offline. {worker.start_hint}"
            ) from exc

    @router.post("/render")
    async def render(request: Request) -> Response:
        if (off := _off(worker)) is not None:
            return off
        if not admission.acquire(blocking=False):
            raise HTTPException(503, f"{worker.name} preview is busy; retry after the current previews.")
        try:
            return await render_admitted(request)
        finally:
            admission.release()

    return router
