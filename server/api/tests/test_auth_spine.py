"""Every route except `GET /health` requires the shared token, as a property of the app.

The service runs on a developer's machine or wherever a customer deploys it, and nothing in
front of it is assumed to check anything. Before the guard became router-level, the bearer
parse was copy-pasted into each route module and a newly added router was open by default.
These tests make that mistake fail the gate, walk every registered route (the internal
diagnostics included) and check what a wrong or missing token gets.
"""

from __future__ import annotations

from typing import Any

import pytest
from fastapi import APIRouter, FastAPI
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from littlepress_api.api.auth import PUBLIC_ROUTES, STUDIO_PRINCIPAL, require_principal
from littlepress_api.core.config import Settings
from littlepress_api.main import create_app


TOKEN = "lp_live_spine_00000001"


def _settings(**overrides: Any) -> Settings:
    return Settings(token=TOKEN, **overrides)


def _full_app() -> FastAPI:
    """Every optional router switched on, so the walk below sees all of them."""
    return create_app(
        _settings(env="local", internal_diagnostics_enabled=True)
    )


def _guards(route: APIRoute) -> set[object]:
    """Every dependency call reachable from this route, router-level ones included."""
    return {node.call for node in route.dependant.dependencies} | {
        dependency.call
        for node in route.dependant.dependencies
        for dependency in node.dependencies
    }


def _unguarded(app: FastAPI) -> list[str]:
    """Routes that neither require the token nor are listed, method and path, as public."""
    return [
        f"{sorted(route.methods)} {route.path}"
        for route in app.routes
        if isinstance(route, APIRoute)
        and not all((method, route.path) in PUBLIC_ROUTES for method in route.methods)
        and require_principal not in _guards(route)
    ]


def _concrete(path: str) -> str:
    return path.replace("{run_id}", "run-1")


def test_only_get_health_is_public() -> None:
    assert PUBLIC_ROUTES == frozenset({("GET", "/health")})


def test_every_route_is_guarded_or_listed_as_public() -> None:
    app = _full_app()
    # FastAPI 0.137+ stops copying included routes into `app.routes`, which would turn this
    # check into a silent pass. Fail loudly instead, so an upgrade has to adapt the walk.
    paths = {r.path for r in app.routes if isinstance(r, APIRoute)}
    assert len([path for path in paths if path.startswith("/v1/")]) > 10
    assert any(path.startswith("/internal/diagnostics") for path in paths)
    unguarded = _unguarded(app)
    assert unguarded == [], (
        "These routes neither require the token nor appear in PUBLIC_ROUTES. Add "
        "`dependencies=AUTHENTICATED` (or a `Principal = CallerPrincipal` parameter) to the "
        f"router, or add the method and path to PUBLIC_ROUTES with a reason: {unguarded}"
    )


def test_every_registered_route_refuses_a_request_without_the_token() -> None:
    """Over HTTP, not just by inspection: each route answers 401 before doing anything."""
    app = _full_app()
    checked = 0
    # No lifespan: the refusal happens in the dependency, before anything the app starts.
    client = TestClient(app)
    for route in app.routes:
        if not isinstance(route, APIRoute):
            continue
        for method in sorted(route.methods):
            if (method, route.path) in PUBLIC_ROUTES:
                continue
            path = _concrete(route.path)
            for headers in ({}, {"Authorization": "Bearer not-the-token-at-all"}):
                response = client.request(method, path, json={}, headers=headers)
                assert response.status_code == 401, (method, path, headers)
                assert response.json()["error"]["details"][0]["code"] == "invalid_credential"
            checked += 1
    # 14 under /v1 and the internal diagnostics route. A lower count means the walk lost routes.
    assert checked >= 15


def test_a_router_added_without_the_guard_fails_this_test() -> None:
    """The test above is only worth its runtime if it actually catches the mistake."""
    app = create_app(_settings())
    forgetful = APIRouter(prefix="/v1/oops")

    @forgetful.get("/leak")
    async def leak() -> dict[str, str]:  # pragma: no cover - never called
        return {"secret": "exposed"}

    app.include_router(forgetful)
    assert _unguarded(app) == ["['GET'] /v1/oops/leak"]


def test_a_public_route_does_not_open_other_methods_or_paths_below_it() -> None:
    """A route added later beside or below `GET /health`, without the guard, is caught."""
    app = create_app(_settings())
    later = APIRouter()

    @later.post("/health")
    async def poke() -> dict[str, str]:  # pragma: no cover - never called
        return {}

    @later.get("/health/details")
    async def details() -> dict[str, str]:  # pragma: no cover - never called
        return {}

    app.include_router(later)
    assert _unguarded(app) == ["['POST'] /health", "['GET'] /health/details"]


@pytest.mark.parametrize("header", ["", "Token abc", "bearer lowercase", "Bearer ", TOKEN])
def test_a_malformed_authorization_header_is_refused(header: str) -> None:
    with TestClient(create_app(_settings())) as client:
        response = client.get("/v1/catalogs", headers={"Authorization": header})
        assert response.status_code == 401


def test_the_token_is_accepted_and_acts_as_the_one_studio_principal() -> None:
    with TestClient(create_app(_settings())) as client:
        assert client.get("/v1/catalogs", headers={"Authorization": f"Bearer {TOKEN}"}).status_code == 200
    assert (STUDIO_PRINCIPAL.tenant_id, STUDIO_PRINCIPAL.project_id) == ("littlepress", "studio")


def test_a_wrong_token_never_reveals_how_close_it_was() -> None:
    """A missing header and a wrong token may differ; one wrong token and another may not."""
    with TestClient(create_app(_settings())) as client:
        messages = {
            client.get(
                "/v1/catalogs", headers={"Authorization": f"Bearer {token}"}
            ).json()["error"]["message"]
            for token in (
                "lp_live_never_issued_01",
                TOKEN[:-1] + "9",
                TOKEN + "0",
                TOKEN[:8],
                "not-even-shaped-like-a-key",
            )
        }
        assert messages == {"Unknown token."}


def test_the_comparison_is_constant_time() -> None:
    """The guard compares fixed-size digests with `hmac.compare_digest`."""
    import inspect

    source = inspect.getsource(require_principal)
    assert "hmac.compare_digest" in source
    assert "==" not in source.replace("!=", "")


def test_health_stays_public_because_a_probe_cannot_carry_a_credential() -> None:
    with TestClient(create_app(_settings())) as client:
        assert client.get("/health").status_code == 200


def test_a_token_shorter_than_sixteen_characters_is_refused_at_startup() -> None:
    with pytest.raises(ValueError):
        Settings(token="too-short")


# The exact set of paths a partner is promised. The exporter has no path filter: a route is
# absent from the contract only because its router sets `include_in_schema=False`. So a new
# internal router added without that flag walks straight into the published contract.
# Pinning the set makes that a failing test.
PARTNER_CONTRACT_PATHS = {
    "/health",
    "/v1/catalogs",
    "/v1/models",
    "/v1/themes",
    # `/v1/projects/me` and `/v1/usage` left with accounts and billing on 2026-11-22, a
    # deliberate contract change recorded with that removal.
    "/v1/widget-generations",
    "/v1/widget-generations/{run_id}",
    "/v1/widget-generations/{run_id}/events",
    "/v1/widget-generations/{run_id}/cancel",
    "/v1/widget-generations/{run_id}/data-updates",
    # Whole answers, phase 1 (2026-11-02): compile the Markdown answer written so far.
    "/v1/answers/compile",
    # Whole answers, LP-MDX (2026-11-26): the authoring guide for the Host's model.
    "/v1/answers/authoring-guide",
    # Partner API v1 section 5.5, designed 2026-09-26 and served since 2026-10-12.
    "/v1/report-generations",
    "/v1/report-generations/{run_id}",
    "/v1/report-generations/{run_id}/events",
    "/v1/report-generations/{run_id}/cancel",
}


def test_the_exported_contract_holds_exactly_the_promised_paths() -> None:
    exported = set(_full_app().openapi()["paths"])
    added = sorted(exported - PARTNER_CONTRACT_PATHS)
    removed = sorted(PARTNER_CONTRACT_PATHS - exported)
    assert not added, (
        "These paths entered the partner contract. v1 promises the contract only grows by "
        "fields and enum values, so an internal router needs include_in_schema=False; if "
        f"this really is a new partner endpoint, add it here deliberately: {added}"
    )
    assert not removed, f"These paths left the partner contract, which v1 forbids: {removed}"
