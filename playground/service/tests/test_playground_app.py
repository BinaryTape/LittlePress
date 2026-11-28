from __future__ import annotations

import subprocess
import sys
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from littlepress_playground.cloud_generation import CloudRelayConfig
from littlepress_playground.diagnostics import InternalDiagnosticsConfig
from littlepress_playground.__main__ import main as serve
from littlepress_playground.main import PLAYGROUND_VERSION, create_app
from littlepress_playground.preview.native import PREVIEW_HEADERS
from littlepress_playground.studio_token import StudioToken


TOKEN = "test-studio-token"


@pytest.fixture(autouse=True)
def _private_studio_token(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """Keep the developer's own token and its file out of these tests."""
    monkeypatch.delenv("LITTLEPRESS_TOKEN", raising=False)
    monkeypatch.delenv("LITTLEPRESS_HOST", raising=False)
    monkeypatch.setenv("LITTLEPRESS_DATA_DIR", str(tmp_path / "littlepress-data"))


@pytest.fixture
def client() -> TestClient:
    return TestClient(
        create_app(
            cloud_relay_config=CloudRelayConfig(None, None),
            diagnostics_config=InternalDiagnosticsConfig(enabled=False),
            studio_token=StudioToken(TOKEN),
        ),
        headers={"Authorization": f"Bearer {TOKEN}"},
    )


def test_a_dev_server_port_is_allowed_to_render_previews(monkeypatch: pytest.MonkeyPatch) -> None:
    """A page on a dev port fetches the preview cross-origin; a refused preflight shows no image."""
    monkeypatch.delenv("LITTLEPRESS_PLAYGROUND_ORIGINS", raising=False)
    response = TestClient(
        create_app(cloud_relay_config=CloudRelayConfig(None, None), studio_token=StudioToken(TOKEN))
    ).options(
        "/api/preview/compose/render",
        headers={
            "Origin": "http://127.0.0.1:5175",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "http://127.0.0.1:5175"


def test_an_operator_named_origin_is_allowed(monkeypatch: pytest.MonkeyPatch) -> None:
    """A second checkout serves the page from another port; naming it is the only step needed."""
    monkeypatch.setenv("LITTLEPRESS_PLAYGROUND_ORIGINS", "http://127.0.0.1:5196/, http://localhost:6000")
    client = TestClient(create_app(cloud_relay_config=CloudRelayConfig(None, None), studio_token=StudioToken(TOKEN)))
    for origin in ("http://127.0.0.1:5196", "http://localhost:6000"):
        response = client.options(
            "/api/preview/compose/render",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
            },
        )
        assert response.status_code == 200, origin
        assert response.headers["access-control-allow-origin"] == origin


def test_an_unnamed_origin_is_still_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("LITTLEPRESS_PLAYGROUND_ORIGINS", raising=False)
    response = TestClient(
        create_app(cloud_relay_config=CloudRelayConfig(None, None), studio_token=StudioToken(TOKEN))
    ).options(
        "/api/preview/compose/render",
        headers={
            "Origin": "https://example.test",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )
    assert response.status_code == 400


def test_health_reports_only_the_playground_service(client: TestClient) -> None:
    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "service": "playground",
        "version": PLAYGROUND_VERSION,
    }


def test_fastapi_built_in_pages_and_runtime_openapi_are_off(client: TestClient) -> None:
    for path in ("/docs", "/docs/oauth2-redirect", "/redoc", "/openapi.json"):
        assert client.get(path).status_code == 404, path


def test_app_exposes_formal_generation_and_preview_routes_only(client: TestClient) -> None:
    assert isinstance(client.app, FastAPI)
    paths = client.app.openapi()["paths"]

    assert {
        "/api/service/widget-generations/stream",
        "/api/service/report-generations/stream",
        "/api/preview/compose/render",
        "/api/preview/swiftui/render",
        "/api/preview/fonts/cjk",
    } <= paths.keys()
    removed_debug_routes = {
        "/v0.1/providers",
        "/v0.1/fixed-layout",
        "/api/widgets/scenarios",
        "/api/widgets/simulate-tool",
        "/api/widgets/present",
        "/api/widgets/compile",
        "/api/widgets/present-stream",
        "/api/reports/models",
        "/api/reports/stream",
        "/api/reports/simulate",
    }
    assert removed_debug_routes.isdisjoint(paths)


def test_browser_cors_keeps_preview_response_headers_visible(client: TestClient) -> None:
    response = client.get("/health", headers={"Origin": "http://localhost:5175"})

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "http://localhost:5175"
    exposed = {
        value.strip()
        for value in response.headers["access-control-expose-headers"].split(",")
    }
    assert exposed == set(PREVIEW_HEADERS)


def test_preview_cjk_font_is_served_when_downloaded(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    font = tmp_path / "NotoSansCJKsc-CJK.otf"
    font.write_bytes(b"OTTO-fake-font")
    monkeypatch.setattr("littlepress_playground.main.preview_cjk_font_path", lambda: font)

    response = client.get("/api/preview/fonts/cjk")

    assert response.status_code == 200
    assert response.headers["content-type"] == "font/otf"
    assert response.content == b"OTTO-fake-font"


def test_preview_cjk_font_explains_the_missing_download(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("littlepress_playground.main.preview_cjk_font_path", lambda: None)

    response = client.get("/api/preview/fonts/cjk")

    assert response.status_code == 404
    assert "fetch-preview-fonts.sh" in response.json()["detail"]


def test_main_import_does_not_load_generation_core() -> None:
    program = """
import importlib.abc
import sys

class BlockCore(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname == 'littlepress_generation' or fullname.startswith('littlepress_generation.'):
            raise RuntimeError(f'forbidden import: {fullname}')
        return None

sys.meta_path.insert(0, BlockCore())
import littlepress_playground.main
assert not any(
    name == 'littlepress_generation'
    or name.startswith('littlepress_generation.')
    for name in sys.modules
)
"""
    completed = subprocess.run(
        [sys.executable, "-c", program],
        check=False,
        capture_output=True,
        text=True,
    )
    assert completed.returncode == 0, completed.stderr


def test_serving_beyond_this_machine_needs_a_set_token(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    started: list[dict[str, object]] = []
    monkeypatch.setattr("littlepress_playground.__main__.uvicorn.run", lambda *a, **k: started.append(k))
    assert serve(["--host", "0.0.0.0"]) == 2
    assert "LITTLEPRESS_TOKEN" in capsys.readouterr().err
    assert started == []
    assert serve([]) == 0
    assert started[-1]["host"] == "127.0.0.1" and started[-1]["port"] == 8200
    monkeypatch.setenv("LITTLEPRESS_TOKEN", "set-by-the-operator")
    assert serve(["--host", "0.0.0.0", "--port", "8300"]) == 0
    assert started[-1]["host"] == "0.0.0.0" and started[-1]["port"] == 8300


def test_the_listening_address_can_come_from_littlepress_host(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """The generation service reads the same variable, so one export opens both or neither."""
    started: list[dict[str, object]] = []
    monkeypatch.setattr("littlepress_playground.__main__.uvicorn.run", lambda *a, **k: started.append(k))
    monkeypatch.setenv("LITTLEPRESS_HOST", "0.0.0.0")
    assert serve([]) == 2
    assert "LITTLEPRESS_TOKEN" in capsys.readouterr().err
    assert started == []
    monkeypatch.setenv("LITTLEPRESS_TOKEN", "set-by-the-operator")
    assert serve([]) == 0
    assert started[-1]["host"] == "0.0.0.0"
    assert serve(["--host", "127.0.0.1"]) == 0
    assert started[-1]["host"] == "127.0.0.1"
