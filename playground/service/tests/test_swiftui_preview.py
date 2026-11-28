import json
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from littlepress_playground.preview import swiftui as swiftui_preview
from test_compose_preview import artifact as _artifact, mock_worker, png

artifact = _artifact


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setattr("littlepress_playground.preview.swiftui.sys.platform", "darwin")
    monkeypatch.setenv("LITTLEPRESS_PLAYGROUND_ENV", "local-debug")
    monkeypatch.setenv("LITTLEPRESS_LOCAL_NATIVE_PREVIEW", "1")
    app = FastAPI()
    app.include_router(swiftui_preview.create_swiftui_preview_router())
    return TestClient(app)


@pytest.mark.parametrize("platform,environment,opt_in", [
    ("linux", "local-debug", "1"), ("win32", "local-debug", "1"),
    ("darwin", "production", "1"), ("darwin", "", "1"),
    ("darwin", "local-debug", "0"), ("darwin", "local-debug", ""),
])
def test_mac_local_debug_opt_in_is_required(
    client: TestClient, monkeypatch: pytest.MonkeyPatch,
    platform: str, environment: str, opt_in: str,
) -> None:
    monkeypatch.setattr("littlepress_playground.preview.swiftui.sys.platform", platform)
    monkeypatch.setenv("LITTLEPRESS_PLAYGROUND_ENV", environment)
    monkeypatch.setenv("LITTLEPRESS_LOCAL_NATIVE_PREVIEW", opt_in)
    assert client.get("/api/preview/capabilities").json() == {"swiftui": False}
    assert client.get("/api/preview/swiftui/health").status_code == 403
    assert client.post("/api/preview/swiftui/render", json={}).status_code == 403


@pytest.mark.parametrize("viewport,width,height,scale", [
    ({"device_profile": "iphone-17-pro"}, 1206, 2622, 3),
    ({}, 1206, 2622, 3),
    ({"width_pt": 320, "height_pt": 200, "scale": 1}, 320, 200, 1),
    ({"width_pt": 800, "height_pt": 1600, "scale": 3}, 2400, 4800, 3),
])
def test_catalyst_png_and_dimensions(
    client: TestClient, artifact: dict[str, Any], monkeypatch: pytest.MonkeyPatch,
    viewport: dict[str, Any], width: int, height: int, scale: int,
) -> None:
    def worker(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "http://127.0.0.1:8211/render"
        body = json.loads(request.content)
        assert body["surface"] == artifact
        assert "authorization" not in request.headers
        if viewport.get("device_profile"):
            assert body == {"surface": artifact, **viewport}
        return httpx.Response(200, content=png(width, height), headers={
            "Content-Type": "image/png", "X-LittlePress-Preview-Density": str(scale),
            "X-LittlePress-Preview-Diagnostics": '["Catalyst iPad idiom; read-only"]',
        })
    mock_worker(monkeypatch, worker)
    assert client.get("/api/preview/capabilities").json() == {"swiftui": True}
    result = client.post("/api/preview/swiftui/render", json={"surface": artifact, **viewport})
    assert result.status_code == 200, result.text
    assert result.headers["X-LittlePress-Preview-Width"] == str(width)
    assert result.headers["X-LittlePress-Preview-Height"] == str(height)
    assert result.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize("viewport", [
    {"device_profile": "iphone-17-pro", "width_pt": 402}, {"device_profile": "pixel-11-pro"},
    {"width_pt": 319}, {"height_pt": 1601}, {"scale": 4}, {"scale": True}, {"width_dp": 440},
])
def test_invalid_viewports_never_reach_worker(
    client: TestClient, artifact: dict[str, Any], viewport: dict[str, Any],
) -> None:
    assert client.post("/api/preview/swiftui/render", json={"surface": artifact, **viewport}).status_code == 422


@pytest.mark.parametrize("width,height,scale", [(1205, 2622, 3), (1206, 2621, 3), (1206, 2622, 2)])
def test_fixed_canvas_rejects_incorrect_png(
    client: TestClient, artifact: dict[str, Any], monkeypatch: pytest.MonkeyPatch,
    width: int, height: int, scale: int,
) -> None:
    mock_worker(monkeypatch, lambda _: httpx.Response(200, content=png(width, height), headers={
        "Content-Type": "image/png", "X-LittlePress-Preview-Density": str(scale),
    }))
    assert client.post("/api/preview/swiftui/render", json={
        "surface": artifact, "device_profile": "iphone-17-pro",
    }).status_code == 502


def test_catalyst_health_and_timeout(
    client: TestClient, artifact: dict[str, Any], monkeypatch: pytest.MonkeyPatch,
) -> None:
    mock_worker(monkeypatch, lambda _: httpx.Response(200, json={"renderer": "compose-desktop", "status": "ok"}))
    assert client.get("/api/preview/swiftui/health").status_code == 502
    mock_worker(monkeypatch, lambda _: httpx.Response(200, json={"renderer": "swiftui-catalyst", "status": "ok"}))
    assert client.get("/api/preview/swiftui/health").json() == {"status": "ok", "renderer": "swiftui-catalyst"}
    mock_worker(monkeypatch, lambda _: httpx.Response(504, json={"error": "deadline"}))
    assert client.post("/api/preview/swiftui/render", json={"surface": artifact}).status_code == 504


def test_swiftui_preserves_pin_and_manifest_validation(client: TestClient, artifact: dict[str, Any]) -> None:
    artifact["protocol"]["schema_commit"] = "latest"
    assert client.post("/api/preview/swiftui/render", json={"surface": artifact}).status_code == 422
    assert client.post("/api/preview/swiftui/render", json={"surface": {"a2ui": {"messages": []}}}).status_code == 422


def test_full_page_is_2x_and_forwards_the_content_height(
    client: TestClient, artifact: dict[str, Any], monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: list[dict[str, Any]] = []

    def worker(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(200, content=png(804, 6000), headers={
            "Content-Type": "image/png", "X-LittlePress-Preview-Density": "2",
            "X-LittlePress-Preview-Content-Height": "2999.67",
        })
    mock_worker(monkeypatch, worker)
    result = client.post("/api/preview/swiftui/render", json={
        "surface": artifact, "width_pt": 402, "fit_content": True,
    })
    assert result.status_code == 200, result.text
    assert seen == [{
        "surface": artifact, "width_pt": 402, "height_pt": 4000, "scale": 2, "fit_content": True,
    }]
    assert result.headers["X-LittlePress-Preview-Height"] == "6000"
    assert result.headers["X-LittlePress-Preview-Content-Height"] == "2999.67"


@pytest.mark.parametrize("viewport", [
    {"device_profile": "iphone-17-pro"}, {"scale": 3}, {"height_pt": 4001},
])
def test_invalid_full_page_never_reaches_worker(
    client: TestClient, artifact: dict[str, Any], viewport: dict[str, Any],
) -> None:
    assert client.post("/api/preview/swiftui/render", json={
        "surface": artifact, "fit_content": True, **viewport,
    }).status_code == 422


def test_full_page_rejects_a_png_that_is_not_2x(
    client: TestClient, artifact: dict[str, Any], monkeypatch: pytest.MonkeyPatch,
) -> None:
    mock_worker(monkeypatch, lambda _: httpx.Response(200, content=png(1206, 6000), headers={
        "Content-Type": "image/png", "X-LittlePress-Preview-Density": "3",
        "X-LittlePress-Preview-Content-Height": "2000",
    }))
    assert client.post("/api/preview/swiftui/render", json={
        "surface": artifact, "fit_content": True,
    }).status_code == 502
