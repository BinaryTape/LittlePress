"""Small helpers shared by the API tests."""

from __future__ import annotations

from typing import Any, cast

from fastapi import FastAPI
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator


def stored_runs(app_or_client: Any) -> int:
    """How many runs the app's in-memory repository holds.

    A refusal must create no run, so tests compare this before and after a request. Takes the
    app itself or a `TestClient` wrapping it.
    """
    app = cast(FastAPI, getattr(app_or_client, "app", app_or_client))
    return len(app.state.generation_repository)

def event_validator(
    client: TestClient, product: str, method: str
) -> Draft202012Validator:
    document = cast(FastAPI, client.app).openapi()
    path = f"/v1/{product}-generations"
    if method == "get":
        path += "/{run_id}/events"
    content = document["paths"][path][method]["responses"]["200"]["content"]
    payload = content["text/event-stream"]["x-sse-data-schema"]
    return Draft202012Validator({**payload, "components": document["components"]})


def assert_event_payloads(
    client: TestClient, product: str, method: str, events: list[dict[str, Any]]
) -> None:
    validator = event_validator(client, product, method)
    assert events
    for event in events:
        validator.validate(event)
