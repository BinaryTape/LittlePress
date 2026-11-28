"""The API key settings relay and the Aegis assistant following the selected keys."""

from __future__ import annotations

import asyncio
from collections.abc import Callable
import json
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from littlepress_playground.aegis_live.config import Settings
from littlepress_playground.aegis_live.router import create_standalone_app
from littlepress_playground.aegis_live.config import load_settings
from littlepress_playground.local_keys import SelectedKeys, create_local_keys_router

ORIGIN = {"LITTLEPRESS_PLAYGROUND_API_BASE_URL": "http://api.test"}
LISTING = {
    "revision": 2,
    "providers": [{"provider": "deepseek", "keys": [{"id": "env-deepseek", "origin": "env_file", "location": "~/.env",
                                                    "label": None, "hint": "1234", "created_at": None, "selected": True}]}],
    "endpoint": {"model_count": 1, "source": "environment"},
    "error": None,
}


def _relay(handler: Callable[[httpx.Request], httpx.Response]) -> TestClient:
    app = FastAPI()
    app.include_router(
        create_local_keys_router(token=lambda: "studio-token", transport=httpx.MockTransport(handler), environment=ORIGIN)
    )
    return TestClient(app)


def test_listing_is_relayed_with_the_studio_token() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=LISTING)

    response = _relay(handler).get("/api/settings/keys")

    assert response.status_code == 200
    assert response.json() == {"available": True, **LISTING}
    assert response.headers["cache-control"] == "no-store"
    assert seen[0].url == "http://api.test/internal/local-keys"
    assert seen[0].headers["authorization"] == "Bearer studio-token"


def test_add_select_and_remove_go_to_their_upstream_routes() -> None:
    seen: list[tuple[str, str, bytes]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.method, request.url.path, request.content))
        return httpx.Response(201 if request.method == "POST" else 200, json=LISTING)

    client = _relay(handler)
    assert client.post("/api/settings/keys", json={"provider": "gemini", "value": "abcdefgh1234"}).status_code == 201
    assert client.put("/api/settings/keys/deepseek/selected", json={"id": "env-deepseek"}).status_code == 200
    assert client.delete("/api/settings/keys/key-0a1b2c").status_code == 200

    assert [(method, path) for method, path, _ in seen] == [
        ("POST", "/internal/local-keys"),
        ("PUT", "/internal/local-keys/deepseek/selected"),
        ("DELETE", "/internal/local-keys/key-0a1b2c"),
    ]
    assert json.loads(seen[0][2]) == {"provider": "gemini", "value": "abcdefgh1234"}


def test_a_key_is_tested_through_its_own_route() -> None:
    seen: list[tuple[str, str, bytes]] = []
    probe = {
        "probe": {"status": "ok", "model_count": 42, "message": None, "checked_at": "2026-10-08T00:00:00+00:00"},
        "listing": LISTING,
    }

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.method, request.url.path, request.content))
        return httpx.Response(200, json=probe)

    response = _relay(handler).post("/api/settings/keys/test", json={"provider": "deepseek", "id": "env-deepseek"})

    assert response.status_code == 200
    assert response.json() == {"available": True, **probe}
    assert [(method, path) for method, path, _ in seen] == [("POST", "/internal/local-keys/test")]
    assert json.loads(seen[0][2]) == {"provider": "deepseek", "id": "env-deepseek"}


def test_testing_without_a_json_body_is_refused_before_the_relay() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("nothing should reach the generation service")

    assert _relay(handler).post("/api/settings/keys/test", content=b"not json").status_code == 422


def test_refusals_keep_their_status_and_message() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(422, json={"detail": "A key is 8 to 512 printable characters with no spaces."})

    response = _relay(handler).post("/api/settings/keys", json={"provider": "gemini", "value": "x"})

    assert response.status_code == 422
    assert response.json() == {"detail": "A key is 8 to 512 printable characters with no spaces."}


def test_without_local_key_management_the_page_hears_unavailable() -> None:
    assert _relay(lambda request: httpx.Response(404, json={"detail": "Not Found"})).get(
        "/api/settings/keys"
    ).json() == {"available": False}
    app = FastAPI()
    app.include_router(create_local_keys_router(environment={}))
    assert TestClient(app).get("/api/settings/keys").json() == {"available": False}


def test_an_unreachable_service_is_a_502() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    assert _relay(handler).get("/api/settings/keys").status_code == 502


NO_KEYS = Settings(primary=None, fallback=None, openai_api_key=None, gemini_api_key=None,
                   openai_realtime_model="gpt-realtime", gemini_live_model="gemini-live",
                   voice_name_openai="marin", voice_name_gemini="Kore")


ENDPOINT = {
    "base_url": "https://gateway.test/v1", "model": "gateway-model",
    "api_key": "endpoint-key", "reasoning_effort": None,
}


def test_the_assistant_switches_to_a_newly_selected_endpoint(monkeypatch: pytest.MonkeyPatch) -> None:
    # DeepSeek voice replies through the one chat endpoint, which must be configured; its own
    # key comes from the environment, as every voice and search key does.
    monkeypatch.setenv("DEEPSEEK_API_KEY", "deepseek-env-key")
    state: dict[str, Any] = {"revision": 1, "endpoint": None}

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/internal/local-keys/selected"
        return httpx.Response(200, json=state)

    keys = SelectedKeys(transport=httpx.MockTransport(handler), environment=ORIGIN, ttl=0)
    client = TestClient(create_standalone_app(settings=NO_KEYS, keys=keys))
    session = client.post("/api/session").json()["session"]

    refused = client.post("/api/voice-token", json={"session": session, "provider": "deepseek"})
    state.update(revision=2, endpoint=ENDPOINT)
    accepted = client.post("/api/voice-token", json={"session": session, "provider": "deepseek"})

    assert refused.status_code == 502
    assert accepted.status_code == 200
    assert accepted.json()["provider"] == "deepseek"


def test_selected_keys_switch_off_when_the_service_has_no_key_management() -> None:
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(404, json={"detail": "Not Found"})

    keys = SelectedKeys(transport=httpx.MockTransport(handler), environment=ORIGIN, ttl=0)
    assert asyncio.run(keys.read()) is None
    assert asyncio.run(keys.read()) is None
    assert len(calls) == 1


def test_the_chat_endpoint_comes_whole_from_the_service_never_from_launch_variables(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # What the launcher handed over at start: provider A.
    monkeypatch.setenv("LITTLEPRESS_MODEL_BASE_URL", "https://provider-a.test/v1")
    monkeypatch.setenv("LITTLEPRESS_MODEL", "model-a")

    switched = load_settings(
        {"base_url": "https://provider-b.test/v1", "model": "model-b",
         "api_key": "key-b", "reasoning_effort": "high"},
        managed=True,
    )
    assert switched.primary is not None
    assert (switched.primary.base_url, switched.primary.model, switched.primary.api_key) == (
        "https://provider-b.test/v1", "model-b", "key-b"
    )
    assert switched.primary.extra_body == {"reasoning_effort": "high"}
    # No endpoint at the service: none here either, whatever the launch variables say.
    assert load_settings(None, managed=True).primary is None


def test_a_malformed_endpoint_keeps_the_last_answer() -> None:
    answers = iter([
        {"revision": 1, "endpoint": ENDPOINT},
        {"revision": 2, "endpoint": {"base_url": 3}},
    ])

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=next(answers))

    keys = SelectedKeys(transport=httpx.MockTransport(handler), environment=ORIGIN, ttl=0)
    first = asyncio.run(keys.read())
    second = asyncio.run(keys.read())
    assert first is not None and first.endpoint == ENDPOINT
    assert second == first


def test_a_key_file_that_cannot_be_read_keeps_its_reason() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(409, json={"error": {"code": "conflict", "message": "provider-keys.json is not a valid key file."}})

    response = _relay(handler).post("/api/settings/keys", json={"provider": "gemini", "value": "gemini-key-123456"})

    assert response.status_code == 409
    assert response.json() == {"detail": "provider-keys.json is not a valid key file."}
