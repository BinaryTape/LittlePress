"""The reads a partner needs before their first generation, and what is no longer served."""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.testclient import TestClient

from littlepress_api.core.config import Settings
from littlepress_api.main import create_app
from littlepress_generation import CommercialSurfaceGenerator, offline_surface_generator


TOKEN = "lp_test_platform_token_0001"


def _live_stand_in() -> CommercialSurfaceGenerator:
    """A live engine for tests about live runs, without a model: the offline workflow."""
    return offline_surface_generator()


def _client(*, generator: CommercialSurfaceGenerator | None = None) -> TestClient:
    return TestClient(create_app(Settings(token=TOKEN), generator=generator))


def _auth() -> dict[str, str]:
    return {"Authorization": f"Bearer {TOKEN}"}


def test_every_platform_read_requires_a_credential() -> None:
    with _client() as client:
        for path in ("/v1/catalogs", "/v1/themes", "/v1/models"):
            assert client.get(path).status_code == 401, path


def test_the_account_usage_and_legacy_surface_routes_are_gone() -> None:
    """Removed with accounts and billing (2026-11-22): each answers 404 now, signed or not."""
    with _client() as client:
        for method, path in (
            ("GET", "/v1/projects/me"),
            ("GET", "/v1/usage"),
            ("POST", "/v1/surfaces/drafts"),
            ("POST", "/v1/surfaces/s-1/publish"),
            ("POST", "/v1/surfaces/s-1/rollback"),
            ("GET", "/console/v1/me"),
            ("POST", "/console/v1/auth/login"),
            ("POST", "/v1/demo-requests"),
        ):
            for headers in ({}, _auth()):
                assert client.request(method, path, json={}, headers=headers).status_code == 404, path


def test_catalogs_answer_the_id_a_request_has_to_name() -> None:
    with _client() as client:
        body = client.get("/v1/catalogs", headers=_auth()).json()
        assert body["catalogs"], "a deployment with no catalog cannot serve anyone"
        catalog = body["catalogs"][0]
        assert catalog["id"].startswith("https://")
        assert catalog["protocol"] == "a2ui"
        assert catalog["component_count"] == len(catalog["components"])
        assert catalog["component_count"] > 0


def test_themes_name_a_default() -> None:
    with _client() as client:
        body = client.get("/v1/themes", headers=_auth()).json()
        assert body["default_theme"]
        defaults = [theme for theme in body["themes"] if theme["is_default"]]
        assert len(defaults) == 1
        assert defaults[0]["id"] == body["default_theme"]


def test_offline_engine_produces_a_real_surface_at_no_cost() -> None:
    """`engine=offline` is what a partner points their own CI at."""
    from test_partner_api_doc_example import _documented_request

    documented = _documented_request()
    with _client() as client:
        response = client.post(
            "/v1/widget-generations?engine=offline",
            json=documented,
            headers={**_auth(), "Idempotency-Key": "offline-1"},
        )
        assert response.status_code == 200
        body = response.json()
        assert body["status"] == "completed"
        assert body["artifact"]["messages"], "offline must still compile a real surface"
        assert body["usage"]["input_tokens"] == 0
        assert body["usage"]["output_tokens"] == 0
        assert body["usage"]["estimated_cost_usd"] == 0


def test_the_engine_is_part_of_idempotency() -> None:
    """Replaying a key with a different engine would hand back the wrong kind of result."""
    from test_partner_api_doc_example import _documented_request

    documented = _documented_request()
    with _client(generator=_live_stand_in()) as client:
        first = client.post(
            "/v1/widget-generations?engine=offline",
            json=documented,
            headers={**_auth(), "Idempotency-Key": "engine-switch"},
        )
        assert first.status_code == 200
        conflicting = client.post(
            "/v1/widget-generations",
            json=documented,
            headers={**_auth(), "Idempotency-Key": "engine-switch"},
        )
        assert conflicting.status_code == 409

        rejected = client.post(
            "/v1/widget-generations?engine=sandbox",
            json=documented,
            headers={**_auth(), "Idempotency-Key": "engine-bad"},
        )
        assert rejected.status_code == 422


def test_health_needs_no_credential_and_reports_no_storage() -> None:
    """Runs live in the process, so there is no storage to be unreachable."""
    with _client() as client:
        response = client.get("/health")
        assert response.status_code == 200
        body = response.json()
        assert body["status"] == "ok"
        assert "database" not in body


def test_fastapi_built_in_pages_and_runtime_openapi_are_off() -> None:
    """The partner contract is the committed contracts/openapi.json, not a live page."""
    with _client() as client:
        for path in ("/docs", "/docs/oauth2-redirect", "/redoc", "/openapi.json"):
            assert client.get(path).status_code == 404, path
    assert isinstance(client.app, FastAPI)
    assert client.app.openapi()["paths"], "the exporter still builds the document in process"
