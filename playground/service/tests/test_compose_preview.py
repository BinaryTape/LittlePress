import asyncio
import json
import struct
import zlib
from collections.abc import AsyncIterator
from dataclasses import asdict
from typing import Any, Callable, cast
from threading import Event, Lock

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from littlepress_foundation.contracts import pinned_protocol_descriptor
from littlepress_playground.preview import native as preview
from littlepress_playground.preview.compose import create_compose_preview_router


@pytest.fixture
def client() -> TestClient:
    app = FastAPI()
    app.include_router(create_compose_preview_router())
    return TestClient(app)


@pytest.fixture
def artifact() -> dict[str, Any]:
    catalog_id = "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json"
    return {
        "contract_version": "1.0",
        "artifact_id": "artifact_preview",
        "request_id": "request_preview",
        "run_id": "run_preview",
        "surface_id": "surface_preview",
        "revision": 0,
        "protocol": asdict(pinned_protocol_descriptor()),
        "catalog": {"id": catalog_id, "version": "1.0.0"},
        "source": {"id": "test", "version": "1"},
        "messages": [
            {
                "version": "v1.0",
                "createSurface": {
                    "surfaceId": "surface_preview",
                    "catalogId": catalog_id,
                    "components": [
                        {"id": "root", "component": "LPText_Default", "text": "Preview"}
                    ],
                },
            }
        ],
    }


def png(width: int = 880, height: int = 2) -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
        )

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress((b"\0" + b"\xff" * width * 3) * height))
        + chunk(b"IEND", b"")
    )


def mock_worker(
    monkeypatch: pytest.MonkeyPatch,
    handler: Callable[[httpx.Request], httpx.Response],
) -> None:
    monkeypatch.setattr(
        preview,
        "_client",
        lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler), trust_env=False),
    )


def test_pinned_artifact_becomes_png(
    client: TestClient, artifact: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[dict[str, Any]] = []

    def worker(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "http://127.0.0.1:8210/render"
        assert "authorization" not in request.headers
        seen.append(json.loads(request.content))
        return httpx.Response(
            200,
            content=png(),
            headers={
                "Content-Type": "image/png",
                preview.PREVIEW_HEADERS[2]: '["Read-only PNG"]',
            },
        )

    mock_worker(monkeypatch, worker)
    response = client.post("/api/preview/compose/render", json={"surface": artifact})
    assert response.status_code == 200, response.text
    assert response.content == png()
    assert response.headers["Cache-Control"] == "no-store"
    assert response.headers[preview.PREVIEW_HEADERS[0]] == "880"
    assert json.loads(response.headers[preview.PREVIEW_HEADERS[2]]) == ["Read-only PNG"]
    assert seen == [{"surface": artifact, "width_dp": 440, "height_dp": 1000, "density": 2}]
    assert preview.PREVIEW_HEADERS[4] not in response.headers


# 820 dp is the unfolded Pixel 11 Pro Fold's page: 852 dp less two 16 dp margins.
@pytest.mark.parametrize("width", [412, 820])
def test_full_page_forwards_2x_and_the_content_height(
    client: TestClient, artifact: dict[str, Any], monkeypatch: pytest.MonkeyPatch, width: int
) -> None:
    seen: list[dict[str, Any]] = []

    def worker(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(
            200,
            content=png(width * 2, 6281),
            headers={"Content-Type": "image/png", preview.PREVIEW_HEADERS[4]: "3140.5"},
        )

    mock_worker(monkeypatch, worker)
    response = client.post(
        "/api/preview/compose/render",
        json={"surface": artifact, "width_dp": width, "fit_content": True},
    )
    assert response.status_code == 200, response.text
    assert seen == [{
        "surface": artifact, "width_dp": width, "height_dp": 4000, "density": 2,
        "fit_content": True,
    }]
    assert response.headers[preview.PREVIEW_HEADERS[1]] == "6281"
    assert response.headers[preview.PREVIEW_HEADERS[3]] == "2.0"
    assert response.headers[preview.PREVIEW_HEADERS[4]] == "3140.5"


@pytest.mark.parametrize(
    "overrides",
    [
        {"device_profile": "pixel-10-pro"},
        {"density": 1},
        {"height_dp": 4001},
        {"fit_content": "true"},
    ],
)
def test_invalid_full_page_never_reaches_worker(
    client: TestClient, artifact: dict[str, Any], overrides: dict[str, Any]
) -> None:
    response = client.post(
        "/api/preview/compose/render",
        json={"surface": artifact, "width_dp": 412, "fit_content": True, **overrides},
    )
    assert response.status_code == 422


@pytest.mark.parametrize("content_height", [None, "", "tall", "0", "-3", "nan"])
def test_full_page_needs_a_valid_content_height(
    client: TestClient, artifact: dict[str, Any], monkeypatch: pytest.MonkeyPatch,
    content_height: str | None,
) -> None:
    headers = {"Content-Type": "image/png"}
    if content_height is not None:
        headers[preview.PREVIEW_HEADERS[4]] = content_height
    mock_worker(monkeypatch, lambda _: httpx.Response(200, content=png(824, 2), headers=headers))
    response = client.post(
        "/api/preview/compose/render",
        json={"surface": artifact, "width_dp": 412, "fit_content": True},
    )
    assert response.status_code == 502


def test_full_page_image_cannot_exceed_the_cap(
    client: TestClient, artifact: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    mock_worker(monkeypatch, lambda _: httpx.Response(200, content=png(824, 8001), headers={
        "Content-Type": "image/png", preview.PREVIEW_HEADERS[4]: "5000",
    }))
    response = client.post(
        "/api/preview/compose/render",
        json={"surface": artifact, "width_dp": 412, "fit_content": True},
    )
    assert response.status_code == 502


def test_debug_bundles_are_refused_before_the_worker(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def worker(_: httpx.Request) -> httpx.Response:
        pytest.fail("only a complete SurfaceArtifact may reach the native worker")

    mock_worker(monkeypatch, worker)
    surface = {
        "a2ui": {"messages": [], "release_manifest": {}},
        "trace": {"private": "do-not-forward"},
        "request": {"data": "raw"},
    }
    response = client.post("/api/preview/compose/render", json={"surface": surface})
    assert response.status_code == 422
    assert response.json()["detail"] == "A complete, pinned SurfaceArtifact is required."


@pytest.mark.parametrize(
    "overrides",
    [
        {"width_dp": 319},
        {"width_dp": 821},
        {"height_dp": 1601},
        {"height_dp": 199},
        {"density": 3},
        {"density": True},
        {"density": 1.5},
        {"width_dp": "440"},
        {"session": "x"},
    ],
)
def test_invalid_dimensions_never_reach_worker(
    client: TestClient, artifact: dict[str, Any], overrides: dict[str, Any]
) -> None:
    response = client.post("/api/preview/compose/render", json={"surface": artifact, **overrides})
    assert response.status_code == 422


def test_invalid_pin_and_cross_surface_messages_are_rejected(
    client: TestClient, artifact: dict[str, Any]
) -> None:
    artifact["protocol"]["schema_commit"] = "latest"
    assert (
        client.post("/api/preview/compose/render", json={"surface": artifact}).status_code == 422
    )
    artifact["protocol"] = asdict(pinned_protocol_descriptor())
    artifact["messages"].append(
        {
            "version": "v1.0",
            "updateDataModel": {
                "surfaceId": "another_surface",
                "path": "/data",
                "value": {},
            },
        }
    )
    assert (
        client.post("/api/preview/compose/render", json={"surface": artifact}).status_code == 422
    )


def test_size_and_content_type_limits(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(preview, "MAX_REQUEST_BYTES", 64)
    assert client.post("/api/preview/compose/render", content="{}").status_code == 415
    response = client.post(
        "/api/preview/compose/render",
        content=b"x" * 65,
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 413


@pytest.mark.parametrize(
    "kind,status",
    [
        ("offline", 503),
        ("timeout", 504),
        ("busy", 503),
        ("invalid", 422),
        ("redirect", 502),
        ("bad-png", 502),
        ("wrong-size", 502),
        ("oversize", 502),
        ("wrong-type", 502),
        ("bad-diagnostics", 502),
    ],
)
def test_worker_failures_are_explicit(
    client: TestClient,
    artifact: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    status: int,
) -> None:
    def worker(request: httpx.Request) -> httpx.Response:
        if kind == "offline":
            raise httpx.ConnectError("offline", request=request)
        if kind == "timeout":
            raise httpx.ReadTimeout("timeout", request=request)
        if kind in {"busy", "invalid", "redirect"}:
            return httpx.Response({"busy": 503, "invalid": 422, "redirect": 302}[kind])
        headers = {"Content-Type": "text/html" if kind == "wrong-type" else "image/png"}
        if kind == "bad-diagnostics":
            headers[preview.PREVIEW_HEADERS[2]] = '{"error":"no"}'
        content = b"not-png" if kind == "bad-png" else png(400 if kind == "wrong-size" else 880)
        return httpx.Response(200, content=content, headers=headers)

    if kind == "oversize":
        monkeypatch.setattr(preview, "MAX_IMAGE_BYTES", 32)
    mock_worker(monkeypatch, worker)
    assert (
        client.post("/api/preview/compose/render", json={"surface": artifact}).status_code
        == status
    )


def test_health_is_local_and_typed(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    mock_worker(
        monkeypatch,
        lambda _: httpx.Response(200, json={"status": "ok", "renderer": "compose-desktop"}),
    )
    assert client.get("/api/preview/compose/health").status_code == 200
    mock_worker(
        monkeypatch, lambda _: httpx.Response(200, json={"status": "ok", "renderer": "web"})
    )
    assert client.get("/api/preview/compose/health").status_code == 502
    monkeypatch.setenv("LITTLEPRESS_COMPOSE_PREVIEW_PORT", "https://example.invalid")
    assert client.get("/api/preview/compose/health").status_code == 503


def test_a_preview_the_launcher_did_not_start_says_why_without_calling_the_worker(
    client: TestClient, artifact: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    def worker(_: httpx.Request) -> httpx.Response:
        raise AssertionError("the worker is not running")

    mock_worker(monkeypatch, worker)
    monkeypatch.setenv("LITTLEPRESS_COMPOSE_PREVIEW_OFF", "android_sdk_missing")
    for response in (
        client.get("/api/preview/compose/health"),
        client.post("/api/preview/compose/render", json={"surface": artifact}),
    ):
        assert response.status_code == 503
        assert response.json()["error_type"] == "android_sdk_missing"
        assert "ANDROID_HOME" in response.json()["detail"]
    monkeypatch.setenv("LITTLEPRESS_COMPOSE_PREVIEW_OFF", "something-else")
    response = client.get("/api/preview/compose/health")
    assert response.status_code == 503
    assert response.json() == {
        "detail": "Compose preview did not start.",
        "error_type": "preview_off",
    }


def test_dev_placeholder_503_explains_startup_failure_instead_of_render_failure(
    client: TestClient, artifact: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    mock_worker(
        monkeypatch,
        lambda _: httpx.Response(503, headers={"X-LittlePress-Dev-Service-State": "failed"}),
    )
    failed = client.post("/api/preview/compose/render", json={"surface": artifact})
    assert failed.status_code == 503
    assert failed.json()["error_type"] == "preview_not_started"
    assert "did not start" in failed.json()["detail"]
    assert "could not render" not in failed.json()["detail"]

    mock_worker(
        monkeypatch,
        lambda _: httpx.Response(503, headers={"X-LittlePress-Dev-Service-State": "building"}),
    )
    building = client.post("/api/preview/compose/render", json={"surface": artifact})
    assert building.status_code == 503
    assert building.json()["error_type"] == "preview_building"

    mock_worker(
        monkeypatch,
        lambda _: httpx.Response(503, headers={"X-LittlePress-Dev-Service-State": "starting"}),
    )
    starting = client.post("/api/preview/compose/render", json={"surface": artifact})
    assert starting.status_code == 503
    assert starting.json()["error_type"] == "preview_starting"
    assert "retry" in starting.json()["detail"].lower()
    assert "did not start" not in starting.json()["detail"]

    mock_worker(monkeypatch, lambda _: httpx.Response(503))
    plain = client.post("/api/preview/compose/render", json={"surface": artifact})
    assert plain.status_code == 503
    assert "busy" in plain.json()["detail"] and "retry" in plain.json()["detail"]
    assert "terminal" not in plain.json()["detail"]
    assert "could not render" not in plain.json()["detail"]


def test_deep_nesting_is_rejected_before_semantic_validation(
    client: TestClient, artifact: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    def must_not_validate(*_: Any) -> None:
        pytest.fail("expensive validation must not run")

    monkeypatch.setattr(preview, "_validate_surface", must_not_validate)
    nested: Any = "deep"
    for _ in range(preview.MAX_JSON_DEPTH):
        nested = {"next": nested}
    artifact["messages"][0]["createSurface"]["components"][0]["note"] = nested
    response = client.post("/api/preview/compose/render", json={"surface": artifact})
    assert response.status_code == 413
    assert "nests deeper than 48 levels" in response.text


def test_a_surface_of_any_length_reaches_the_worker_whole(
    client: TestClient, artifact: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Past every limit the preview once set, as the SDK decoders read any length.

    4,000 texts: more than 512 component definitions, more than 2,048 items in one array and
    more than 20,000 JSON values; 200 data updates: more than 128 messages.
    """
    ids = [f"text_{index}" for index in range(4_000)]
    create = artifact["messages"][0]["createSurface"]
    create["components"] = [
        {"id": "root", "component": "LPStack_Default", "axis": "vertical", "children": ids},
        *(
            {
                "id": item,
                "component": "LPText_Default",
                "role": "body",
                "text": {"path": f"/data/lines/{index}"},
                "fallback": {"strategy": "replace_with_text", "text": "Content unavailable."},
            }
            for index, item in enumerate(ids)
        ),
    ]
    create["dataModel"] = {"data": {"lines": [f"Line {index}" for index in range(4_000)]}}
    artifact["messages"] += [
        {
            "version": "v1.0",
            "updateDataModel": {
                "surfaceId": "surface_preview",
                "path": f"/data/lines/{index}",
                "value": f"Updated line {index}",
            },
        }
        for index in range(200)
    ]
    seen: list[dict[str, Any]] = []

    def worker(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(200, content=png(824, 8000), headers={
            "Content-Type": "image/png", preview.PREVIEW_HEADERS[4]: "160000",
        })

    mock_worker(monkeypatch, worker)
    response = client.post(
        "/api/preview/compose/render",
        json={"surface": artifact, "width_dp": 412, "fit_content": True},
    )
    assert response.status_code == 200, response.text
    assert seen[0]["surface"] == artifact
    assert response.headers[preview.PREVIEW_HEADERS[4]] == "160000"


@pytest.mark.parametrize(
    "profile,width,height,density,width_dp",
    [
        ("pixel-10-pro", 1280, 2856, "3", 427),
        # Android Studio's 390 dpi for the Fold.
        ("pixel-11-pro-fold-folded", 1080, 2342, "2.4375", 443),
        ("pixel-11-pro-fold-unfolded", 2076, 2152, "2.4375", 852),
    ],
)
def test_fixed_device_profile_forwards_without_custom_dimensions(
    client: TestClient,
    artifact: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    profile: str,
    width: int,
    height: int,
    density: str,
    width_dp: int,
) -> None:
    def worker(request: httpx.Request) -> httpx.Response:
        assert json.loads(request.content) == {
            "surface": artifact,
            "device_profile": profile,
        }
        return httpx.Response(
            200,
            content=png(width, height),
            headers={
                "Content-Type": "image/png",
                "X-LittlePress-Preview-Density": density,
            },
        )

    mock_worker(monkeypatch, worker)
    payload = {"surface": artifact, "device_profile": profile}
    response = client.post("/api/preview/compose/render", json=payload)
    assert response.status_code == 200
    assert response.headers["X-LittlePress-Preview-Width"] == str(width)
    assert response.headers["X-LittlePress-Preview-Height"] == str(height)
    returned_density = float(response.headers["X-LittlePress-Preview-Density"])
    assert returned_density == float(density)
    assert round(width / returned_density) == width_dp
    assert (
        client.post("/api/preview/compose/render", json={**payload, "width_dp": 440}).status_code
        == 422
    )
    assert (
        client.post(
            "/api/preview/compose/render", json={**payload, "device_profile": "unregistered"}
        ).status_code
        == 422
    )


@pytest.mark.parametrize(
    "profile,width,height,density",
    [
        ("pixel-10-pro", 1080, 2342, "3"),
        ("pixel-11-pro-fold-folded", 1280, 2856, "2.4375"),
        ("pixel-11-pro-fold-unfolded", 1080, 2342, "2.4375"),
        # The right pixels at the wrong density, e.g. rounded to a whole number.
        ("pixel-11-pro-fold-folded", 1080, 2342, "3"),
        ("pixel-11-pro-fold-unfolded", 2076, 2152, "2"),
    ],
)
def test_fixed_device_profile_rejects_another_profiles_dimensions(
    client: TestClient,
    artifact: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    profile: str,
    width: int,
    height: int,
    density: str,
) -> None:
    mock_worker(
        monkeypatch,
        lambda _: httpx.Response(
            200,
            content=png(width, height),
            headers={
                "Content-Type": "image/png",
                "X-LittlePress-Preview-Density": density,
            },
        ),
    )

    response = client.post(
        "/api/preview/compose/render",
        json={"surface": artifact, "device_profile": profile},
    )

    assert response.status_code == 502


def test_heavy_validation_is_bounded_and_does_not_block_health(
    client: TestClient, artifact: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    entered = 0
    lock = Lock()
    release = Event()

    def delayed_validation(*_: Any) -> None:
        nonlocal entered
        with lock:
            entered += 1
        assert release.wait(3), "validation workers were not released"

    def worker(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/health":
            return httpx.Response(200, json={"status": "ok", "renderer": "compose-desktop"})
        return httpx.Response(200, content=png(), headers={"Content-Type": "image/png"})

    monkeypatch.setattr(preview, "_validate_surface", delayed_validation)
    mock_worker(monkeypatch, worker)

    async def exercise() -> None:
        # HTTPX 0.27 and Starlette use different ASGI callback type aliases.
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=cast(Any, client.app)), base_url="http://test"
        ) as http:
            pending = [
                asyncio.create_task(
                    http.post("/api/preview/compose/render", json={"surface": artifact})
                )
                for _ in range(2)
            ]
            try:
                for _ in range(100):
                    if entered == 2:
                        break
                    await asyncio.sleep(0.01)
                assert entered == 2
                health = await asyncio.wait_for(http.get("/api/preview/compose/health"), 0.5)
                assert health.status_code == 200
                busy = await http.post("/api/preview/compose/render", json={"surface": artifact})
                assert busy.status_code == 503
                assert entered == 2
            finally:
                release.set()
                responses = await asyncio.gather(*pending)
            assert all(response.status_code == 200 for response in responses)

    asyncio.run(exercise())


def test_slow_uploads_expire_and_release_all_admission_slots(
    client: TestClient, artifact: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(preview, "MAX_REQUEST_READ_SECONDS", 0.05)
    mock_worker(
        monkeypatch,
        lambda _: httpx.Response(200, content=png(), headers={"Content-Type": "image/png"}),
    )

    async def unfinished_body() -> AsyncIterator[bytes]:
        yield b"{"
        await asyncio.Event().wait()

    async def exercise() -> None:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=cast(Any, client.app)), base_url="http://test"
        ) as http:
            responses = await asyncio.wait_for(
                asyncio.gather(*(
                    http.post(
                        "/api/preview/compose/render", content=unfinished_body(),
                        headers={"Content-Type": "application/json"},
                    ) for _ in range(2)
                )),
                1.0,
            )
            assert [response.status_code for response in responses] == [408, 408]
            resumed = await http.post("/api/preview/compose/render", json={"surface": artifact})
            assert resumed.status_code == 200

    asyncio.run(exercise())


def test_hosted_compose_destination_is_operator_selected(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LITTLEPRESS_COMPOSE_PREVIEW_HOST", "compose-preview")
    seen: list[str] = []

    def worker(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        return httpx.Response(200, json={"status": "ok", "renderer": "compose-desktop", "version": "0.1.0"})

    mock_worker(monkeypatch, worker)
    assert client.get("/api/preview/compose/health").status_code == 200
    assert seen == ["http://compose-preview:8210/health"]
    # SwiftUI stays local even when hosted Compose is enabled.
    assert preview._worker_url("/health", preview.SWIFTUI) == "http://127.0.0.1:8211/health"


@pytest.mark.parametrize("host", ["example.com", "169.254.169.254", "compose-preview/path", "user@compose-preview", "http://compose-preview", ""])
def test_compose_refuses_arbitrary_destinations(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, host: str
) -> None:
    monkeypatch.setenv("LITTLEPRESS_COMPOSE_PREVIEW_HOST", host)
    assert client.get("/api/preview/compose/health").status_code == 503


def test_sample_photos_go_to_the_worker_and_nothing_else_does(
    client: TestClient,
    artifact: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Any,
) -> None:
    # The worker never fetches an image: the service hands over the sample photos it has,
    # read from the files the website publishes, and only those.
    (tmp_path / "hotel-1.webp").write_bytes(b"RIFF-hotel")
    (tmp_path / "secret.txt").write_bytes(b"not an image")
    monkeypatch.setenv("LITTLEPRESS_PLAYGROUND_SAMPLE_IMAGES", str(tmp_path))
    prefix = preview.SAMPLE_IMAGE_PREFIX
    artifact["messages"][0]["createSurface"]["dataModel"] = {"data": {"rows": [
        {"image": prefix + "hotel-1.webp"},
        {"image": prefix + "hotel-1.webp"},
        {"image": prefix + "missing.webp"},
        {"image": prefix + "../secret.txt"},
        {"image": prefix + "secret.txt"},
        {"image": "https://example.test/hotel-1.webp"},
        # What the Playground's Web shows after mapping the address to its own copy.
        {"image": "/samples/images/hotel-1.webp"},
    ]}}
    seen: list[dict[str, Any]] = []

    def worker(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(200, content=png(), headers={"Content-Type": "image/png"})

    mock_worker(monkeypatch, worker)
    response = client.post("/api/preview/compose/render", json={"surface": artifact})
    assert response.status_code == 200, response.text
    assert seen[0]["images"] == {
        prefix + "hotel-1.webp": "UklGRi1ob3RlbA==",
        "/samples/images/hotel-1.webp": "UklGRi1ob3RlbA==",
    }


def test_a_surface_without_sample_photos_sends_no_images(
    client: TestClient, artifact: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[dict[str, Any]] = []

    def worker(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(200, content=png(), headers={"Content-Type": "image/png"})

    mock_worker(monkeypatch, worker)
    assert client.post("/api/preview/compose/render", json={"surface": artifact}).status_code == 200
    assert "images" not in seen[0]


def test_sample_photos_stay_within_the_worker_request_limit(
    artifact: dict[str, Any], monkeypatch: pytest.MonkeyPatch, tmp_path: Any
) -> None:
    for index in range(20):
        (tmp_path / f"photo-{index}.webp").write_bytes(b"x" * 100_000)
    monkeypatch.setenv("LITTLEPRESS_PLAYGROUND_SAMPLE_IMAGES", str(tmp_path))
    rows = [{"image": f"{preview.SAMPLE_IMAGE_PREFIX}photo-{index}.webp"} for index in range(20)]
    artifact["messages"][0]["createSurface"]["dataModel"] = {"data": {"rows": rows}}
    images = preview.sample_images(artifact)
    assert len(images) == 10  # 1 MiB of raw image data, well under the 2 MiB request cap
    assert len(images) <= preview.MAX_SAMPLE_IMAGES


def test_the_playground_copy_of_the_sample_photos_is_found() -> None:
    from pathlib import Path

    folder = Path(__file__).resolve().parents[2] / "web" / "public" / "samples" / "images"
    names = sorted(path.name for path in folder.glob("*.webp"))
    assert names, folder
    surface = {"data": [preview.SAMPLE_IMAGE_PREFIX + name for name in names[:3]]}
    assert set(preview.sample_images(surface)) == {preview.SAMPLE_IMAGE_PREFIX + name for name in names[:3]}


def test_photos_never_push_the_request_over_the_worker_limit(
    artifact: dict[str, Any], monkeypatch: pytest.MonkeyPatch, tmp_path: Any
) -> None:
    (tmp_path / "a.webp").write_bytes(b"x" * 3000)
    (tmp_path / "b.webp").write_bytes(b"y" * 3000)
    monkeypatch.setenv("LITTLEPRESS_PLAYGROUND_SAMPLE_IMAGES", str(tmp_path))
    prefix = preview.SAMPLE_IMAGE_PREFIX
    surface = {"data": [prefix + "a.webp", prefix + "b.webp"]}
    # Room for one photo only: the second is left out and drawn as a placeholder.
    assert len(preview.sample_images(surface, room=4200)) == 1
    assert preview.sample_images(surface, room=100) == {}
