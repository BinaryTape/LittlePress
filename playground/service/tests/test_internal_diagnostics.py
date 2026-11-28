from collections.abc import Callable

from fastapi import FastAPI
from fastapi.testclient import TestClient
import httpx
import pytest

from littlepress_playground.diagnostics import (
    InternalDiagnosticsConfig,
    create_internal_diagnostics_router,
)


PATH = "/api/internal/diagnostics/runs/run.test"
STUDIO_TOKEN = "test-studio-token"


def client_for(
    handler: Callable[[httpx.Request], httpx.Response], *, enabled: bool = True
) -> TestClient:
    app = FastAPI()
    app.include_router(
        create_internal_diagnostics_router(
            InternalDiagnosticsConfig(enabled, "https://api.example.test"),
            transport=httpx.MockTransport(handler),
            token=lambda: STUDIO_TOKEN,
        )
    )
    return TestClient(app)


def _openapi_paths(client: TestClient) -> dict[str, object]:
    assert isinstance(client.app, FastAPI)
    paths: dict[str, object] = client.app.openapi()["paths"]
    return paths


def test_default_disabled_does_not_register_or_forward_reads() -> None:
    calls: list[httpx.Request] = []

    def upstream(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(500)

    with client_for(upstream, enabled=False) as client:
        assert client.get("/api/internal/diagnostics/capabilities").json() == {"enabled": False}
        assert client.get(PATH).status_code == 404
        assert calls == []
        assert not any("diagnostics" in path for path in _openapi_paths(client))


def test_enabled_relay_sends_the_studio_token_and_nothing_of_the_browser() -> None:
    calls: list[httpx.Request] = []

    def upstream(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(200, json={"schema_version": 1, "run_id": "run.test", "stages": []})

    with client_for(upstream) as client:
        response = client.get(
            PATH, headers={"Authorization": "Bearer from-the-browser", "Cookie": "lp_studio_token=x"}
        )
        assert response.status_code == 200
        assert response.headers["Cache-Control"] == "no-store"
        assert len(calls) == 1
        assert calls[0].url == "https://api.example.test/internal/diagnostics/runs/run.test"
        assert calls[0].headers["Authorization"] == f"Bearer {STUDIO_TOKEN}"
        assert "from-the-browser" not in str(calls[0].headers)
        assert "cookie" not in calls[0].headers
        assert not any("diagnostics" in path for path in _openapi_paths(client))
        assert client.get("/api/internal/diagnostics/runs/bad%20id").status_code == 404
        assert len(calls) == 1


@pytest.mark.parametrize("status", [401, 403, 404])
def test_upstream_permission_and_missing_failures_have_same_404(status: int) -> None:
    with client_for(lambda _: httpx.Response(status, json={"token": STUDIO_TOKEN})) as client:
        response = client.get(PATH)
        assert response.status_code == 404
        assert response.json() == {"detail": "Not Found"}
        assert STUDIO_TOKEN not in response.text
        assert response.headers["Cache-Control"] == "no-store"


@pytest.mark.parametrize(
    "outcome",
    [
        httpx.Response(302, headers={"Location": "https://elsewhere.example.test/"}),
        httpx.Response(500, text=STUDIO_TOKEN),
        httpx.Response(200, json={"schema_version": 1, "run_id": "run.other"}),
        httpx.Response(200, json={"schema_version": 2, "run_id": "run.test"}),
        httpx.Response(200, content=b"x" * (2 * 1024 * 1024 + 64 * 1024 + 1)),
    ],
)
def test_bad_upstream_response_is_bounded_and_does_not_forward_errors(outcome: httpx.Response) -> None:
    calls: list[httpx.Request] = []

    def upstream(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return outcome

    with client_for(upstream) as client:
        response = client.get(PATH)
        assert response.status_code == 502
        assert response.json() == {"detail": "Internal diagnostics are unavailable."}
        assert STUDIO_TOKEN not in response.text
        assert len(calls) == 1
        assert response.headers["Cache-Control"] == "no-store"


def test_network_error_does_not_return_private_exception_text() -> None:
    def upstream(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"private {STUDIO_TOKEN}", request=request)

    with client_for(upstream) as client:
        response = client.get(PATH)
        assert response.status_code == 502
        assert STUDIO_TOKEN not in response.text


def test_internal_configuration_has_no_implicit_enable_or_credential() -> None:
    assert InternalDiagnosticsConfig.from_environment({}) == InternalDiagnosticsConfig()
    configured = InternalDiagnosticsConfig.from_environment(
        {
            "LITTLEPRESS_PLAYGROUND_INTERNAL_DIAGNOSTICS_ENABLED": "true",
            "LITTLEPRESS_PLAYGROUND_API_BASE_URL": "https://api.example.test/",
        }
    )
    assert configured.enabled
    assert configured.origin() == "https://api.example.test"
    with pytest.raises(ValueError, match="must be true or false"):
        InternalDiagnosticsConfig.from_environment(
            {"LITTLEPRESS_PLAYGROUND_INTERNAL_DIAGNOSTICS_ENABLED": "maybe"}
        )
    with pytest.raises(ValueError, match="without credentials"):
        InternalDiagnosticsConfig(True, "https://name:private@example.test/path").origin()
