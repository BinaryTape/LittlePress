"""Every refusal the HTTP layer sends has one body: `{"error": GenerationError}`.

A partner already reads `error` from a failed run's terminal event. The HTTP layer answers
with the same object, so one parser covers both and FastAPI's default `{"detail": ...}`
never reaches a caller. The second half of this file guards what the body may contain:
never a credential, an internal environment variable name, or the caller's own values.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
import pytest

from littlepress_foundation.contracts import GenerateRequest, GenerationEvent
from littlepress_generation import CancellationSignal

from littlepress_api.api.errors import install_error_handlers, json_pointer
from littlepress_api.core.config import Settings
from littlepress_api.main import create_app

from test_partner_api_doc_example import _documented_request

TOKEN = "error-body-project-token"

# Strings that must never appear in a body a partner receives: our own configuration
# names, a credential field, and an authorization header value.
SECRET_SIGNATURES = ("LITTLEPRESS_", "api_key", "Bearer")
SECRET_TEXT = "Bearer sk-live-0001 api_key LITTLEPRESS_MODEL_API_KEY"


def _settings() -> Settings:
    _documented_request()["render_target"]["catalog"]["id"]
    return Settings(
        token=TOKEN
    )


def _headers(key: str = "errors-1") -> dict[str, str]:
    return {
        "Authorization": f"Bearer {TOKEN}",
        "Idempotency-Key": key,
        "Prefer": "respond-async",
    }


def _assert_error_shape(body: dict[str, Any]) -> dict[str, Any]:
    assert set(body) == {"error"}, body
    error: dict[str, Any] = body["error"]
    assert set(error) == {"code", "message", "retryable", "retry_after_ms", "details"}, error
    assert isinstance(error["details"], list)
    return error


def test_a_route_refusal_is_a_generation_error_and_nothing_else() -> None:
    with TestClient(create_app(_settings())) as client:
        response = client.post(
            "/v1/widget-generations",
            json=_documented_request(),
            headers={"Authorization": f"Bearer {TOKEN}"},
        )
    assert response.status_code == 400
    assert response.json() == {
        "error": {
            "code": "validation",
            "message": "A bounded Idempotency-Key is required.",
            "retryable": False,
            "retry_after_ms": None,
            "details": [
                {
                    "code": "missing_header",
                    "path": "/header/Idempotency-Key",
                    "message": "A bounded Idempotency-Key is required.",
                }
            ],
        }
    }


def _post(client: TestClient, *, headers: dict[str, str], body: Any = None, query: str = "") -> Any:
    # The offline engine: these tests need a run, and no model is configured here.
    query = f"{query}&engine=offline" if query else "?engine=offline"
    return client.post(
        f"/v1/widget-generations{query}",
        json=body if body is not None else _documented_request(),
        headers=headers,
    )


def _conflict(client: TestClient) -> Any:
    assert _post(client, headers=_headers("conflict")).status_code == 202
    changed = _documented_request()
    changed["question"] = "a different intent"
    return _post(client, headers=_headers("conflict"), body=changed)


def _while_draining(client: TestClient) -> Any:
    client.app.state.begin_draining()  # type: ignore[attr-defined]
    return _post(client, headers=_headers("draining"))


def _bad_last_event_id(client: TestClient) -> Any:
    run_id = _post(client, headers=_headers("events")).json()["run_id"]
    return client.get(
        f"/v1/widget-generations/{run_id}/events",
        headers={"Authorization": f"Bearer {TOKEN}", "Last-Event-ID": "soon"},
    )


# Each refusal a partner can meet on the generation endpoints, with the stable
# `details[].code` and the `path` into what the caller sent.
REFUSALS: dict[str, tuple[Callable[[TestClient], Any], int, str, str]] = {
    "missing key": (
        lambda client: _post(client, headers={"Authorization": f"Bearer {TOKEN}"}),
        400,
        "missing_header",
        "/header/Idempotency-Key",
    ),
    "long key": (
        lambda client: _post(client, headers=_headers("k" * 161)),
        400,
        "invalid_header",
        "/header/Idempotency-Key",
    ),
    "bad wait": (
        lambda client: _post(client, headers={**_headers(), "Prefer": "wait=soon"}),
        400,
        "invalid_header",
        "/header/Prefer",
    ),
    "partial without stream": (
        lambda client: _post(
            client,
            headers={"Authorization": f"Bearer {TOKEN}", "Idempotency-Key": "sync"},
            query="?partial_ui=true",
        ),
        400,
        "invalid_value",
        "/query/partial_ui",
    ),
    "no credential": (
        lambda client: _post(client, headers={"Idempotency-Key": "anonymous"}),
        401,
        "invalid_credential",
        "/header/Authorization",
    ),
    "unknown credential": (
        lambda client: _post(
            client, headers={**_headers(), "Authorization": "Bearer not-a-project-token"}
        ),
        401,
        "invalid_credential",
        "/header/Authorization",
    ),
    "unknown run": (
        lambda client: client.get(
            "/v1/widget-generations/run.missing", headers={"Authorization": f"Bearer {TOKEN}"}
        ),
        404,
        "run_not_found",
        "/path/run_id",
    ),
    "key reused": (_conflict, 409, "idempotency_conflict", "/header/Idempotency-Key"),
    "draining": (_while_draining, 503, "draining", ""),
    "bad Last-Event-ID": (_bad_last_event_id, 400, "invalid_header", "/header/Last-Event-ID"),
}


@pytest.mark.parametrize("case", sorted(REFUSALS))
def test_each_refusal_names_a_stable_detail_code(case: str) -> None:
    send, status_code, detail_code, path = REFUSALS[case]
    with TestClient(create_app(_settings())) as client:
        response = send(client)
    assert response.status_code == status_code, response.text
    error = _assert_error_shape(response.json())
    assert [(detail["code"], detail["path"]) for detail in error["details"]] == [
        (detail_code, path)
    ]
    if error["retryable"]:
        assert error["retry_after_ms"] == int(response.headers["Retry-After"]) * 1000


def _mapping_app() -> FastAPI:
    """A bare app whose routes raise one status each, so the mapping is tested alone."""
    app = FastAPI()
    install_error_handlers(app)

    @app.get("/{status_code}")
    async def refuse(status_code: int, retry_after: str | None = None) -> None:
        headers = {"Retry-After": retry_after} if retry_after is not None else None
        raise HTTPException(status_code, f"Refused with {status_code}.", headers=headers)

    @app.get("/crash/now")
    async def crash() -> None:
        raise RuntimeError(SECRET_TEXT)

    return app


@pytest.mark.parametrize(
    ("status_code", "code", "retryable"),
    [
        (400, "validation", False),
        (401, "auth", False),
        (403, "auth", False),
        (404, "validation", False),
        (409, "validation", False),
        (422, "validation", False),
        (429, "quota", True),
        (501, "unsupported", False),
        (503, "internal", True),
        (500, "internal", True),
    ],
)
def test_each_status_maps_to_one_stable_code(status_code: int, code: str, retryable: bool) -> None:
    client = TestClient(_mapping_app())
    response = client.get(f"/{status_code}")
    assert response.status_code == status_code
    error = _assert_error_shape(response.json())
    assert error["code"] == code
    assert error["message"] == f"Refused with {status_code}."
    assert error["retryable"] is retryable
    if retryable:
        # A retryable answer always says when; the header and the body agree.
        assert response.headers["Retry-After"] == "1"
        assert error["retry_after_ms"] == 1000
    else:
        assert error["retry_after_ms"] is None
        assert "Retry-After" not in response.headers


def test_a_route_that_names_its_own_retry_after_is_believed() -> None:
    response = TestClient(_mapping_app()).get("/429", params={"retry_after": "42"})
    assert response.headers["Retry-After"] == "42"
    assert response.json()["error"]["retry_after_ms"] == 42_000


def test_an_unhandled_exception_answers_a_fixed_sentence() -> None:
    client = TestClient(_mapping_app(), raise_server_exceptions=False)
    response = client.get("/crash/now")
    assert response.status_code == 500
    error = _assert_error_shape(response.json())
    assert error["code"] == "internal"
    assert error["retryable"] is True
    assert error["retry_after_ms"] == 1000
    for signature in SECRET_SIGNATURES:
        assert signature not in response.text, signature


def test_request_validation_points_at_each_problem_with_a_json_pointer() -> None:
    body = _documented_request()
    del body["request_id"]
    body["footprint"] = 12
    body["surprise"] = True
    body["render_target"]["catalog"]["id"] = 7
    with TestClient(create_app(_settings())) as client:
        response = client.post("/v1/widget-generations", json=body, headers=_headers())
    assert response.status_code == 422
    error = _assert_error_shape(response.json())
    assert error["code"] == "validation"
    assert error["retryable"] is False
    by_path = {detail["path"]: detail for detail in error["details"]}
    assert by_path["/request_id"]["code"] == "missing_field"
    assert by_path["/footprint"]["code"] == "invalid_value"
    assert by_path["/surprise"]["code"] == "unknown_field"
    assert by_path["/render_target/catalog/id"]["code"] == "invalid_value"
    for detail in error["details"]:
        assert set(detail) == {"code", "path", "message"}
        assert detail["message"]


def test_a_body_that_is_not_json_has_no_path_to_point_at() -> None:
    with TestClient(create_app(_settings())) as client:
        response = client.post(
            "/v1/widget-generations",
            content=b"{not json",
            headers={**_headers(), "Content-Type": "application/json"},
        )
    assert response.status_code == 422
    details = response.json()["error"]["details"]
    assert details and all(detail["path"] == "" for detail in details)


def test_json_pointer_skips_names_that_are_not_in_the_document() -> None:
    body = {"input": {"kind": "tool_result", "calls": [{"name": "x"}]}, "a/b": {"~": 1}}
    # A discriminated union adds its tag to the location; the tag is not a key.
    assert json_pointer(("body", "input", "tool_result", "calls", 0, "name"), body) == (
        "/input/calls/0/name"
    )
    assert json_pointer(("body", "input", "tool_result", "calls", 0, "missing"), body) == (
        "/input/calls/0/missing"
    )
    assert json_pointer(("body", "a/b", "~"), body) == "/a~1b/~0"
    assert json_pointer(("query", "engine"), body) == "/query/engine"
    assert json_pointer((), body) == ""


def test_a_validation_refusal_never_echoes_the_callers_values() -> None:
    body = _documented_request()
    body["request_id"] = SECRET_TEXT
    body["question"] = 4242424242
    body["surprise"] = SECRET_TEXT
    with TestClient(create_app(_settings())) as client:
        response = client.post("/v1/widget-generations", json=body, headers=_headers())
    assert response.status_code == 422, response.text
    paths = {detail["path"] for detail in response.json()["error"]["details"]}
    assert {"/request_id", "/question", "/surprise"} <= paths
    for signature in SECRET_SIGNATURES:
        assert signature not in response.text, signature
    assert "4242424242" not in response.text


@pytest.mark.parametrize("old_field", ["input", "intent", "user_message"])
def test_removed_request_fields_are_rejected_without_echoing_values(old_field: str) -> None:
    body = _documented_request()
    body[old_field] = SECRET_TEXT
    with TestClient(create_app(_settings())) as client:
        response = client.post("/v1/widget-generations", json=body, headers=_headers())
    assert response.status_code == 422
    assert response.json()["error"]["details"][0]["code"] == "unknown_field"
    assert response.json()["error"]["details"][0]["path"] == f"/{old_field}"
    assert SECRET_TEXT not in response.text


def test_validation_messages_still_say_what_to_fix() -> None:
    body = _documented_request()
    body["actions"]["allowed"][0]["payload_schema"].pop("additionalProperties")
    with TestClient(create_app(_settings())) as client:
        response = client.post("/v1/widget-generations", json=body, headers=_headers())
    assert response.status_code == 422
    messages = [detail["message"] for detail in response.json()["error"]["details"]]
    assert "action payload_schema must set additionalProperties to false" in messages


class _UnfinishedGenerator:
    """A generator that starts and then waits until it is asked to stop."""

    async def generate(
        self,
        request: GenerateRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
    ) -> AsyncIterator[GenerationEvent]:
        assert run_id is not None and cancellation is not None
        yield GenerationEvent(
            contract_version="1.0",
            event="started",
            request_id=request.request_id,
            run_id=run_id,
            sequence=0,
            stage="accepted",
        )
        while not cancellation.cancelled:
            await asyncio.sleep(0.01)
        yield GenerationEvent(
            contract_version="1.0",
            event="cancelled",
            request_id=request.request_id,
            run_id=run_id,
            sequence=1,
            stage="cancelled",
        )


def test_a_data_update_before_the_run_finishes_is_named() -> None:
    # `_post` asks for the offline engine, so that is the one that must never finish; as the live
    # generator it went unused and a fast offline run could finish before the update (422).
    app = create_app(_settings(), offline_generator=_UnfinishedGenerator())
    with TestClient(app) as client:
        run_id = _post(client, headers=_headers()).json()["run_id"]
        response = client.post(
            f"/v1/widget-generations/{run_id}/data-updates",
            json={"data": {}},
            headers={"Authorization": f"Bearer {TOKEN}"},
        )
    assert response.status_code == 409
    error = _assert_error_shape(response.json())
    assert [(detail["code"], detail["path"]) for detail in error["details"]] == [
        ("run_not_finished", "/path/run_id")
    ]


class _LeakyGenerator:
    """A generator whose crash message carries everything a partner must never see."""

    async def generate(
        self,
        request: GenerateRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
    ) -> AsyncIterator[GenerationEvent]:
        assert run_id is not None
        yield GenerationEvent(
            contract_version="1.0",
            event="started",
            request_id=request.request_id,
            run_id=run_id,
            sequence=0,
            stage="accepted",
        )
        raise RuntimeError(SECRET_TEXT)


def test_a_provider_failure_never_echoes_secrets_in_any_response() -> None:
    with TestClient(create_app(_settings(), generator=_LeakyGenerator())) as client:
        created = client.post(
            "/v1/widget-generations", json=_documented_request(), headers=_headers()
        )
        assert created.status_code == 202, created.text
        run_id = created.json()["run_id"]
        events = client.get(
            f"/v1/widget-generations/{run_id}/events",
            headers={"Authorization": f"Bearer {TOKEN}"},
        )
        status = client.get(
            f"/v1/widget-generations/{run_id}", headers={"Authorization": f"Bearer {TOKEN}"}
        )
    assert "event: failed" in events.text
    assert status.json()["status"] == "failed"
    assert status.json()["error"]["code"] == "internal"
    for signature in SECRET_SIGNATURES:
        assert signature not in events.text, signature
        assert signature not in status.text, signature


def test_the_exported_contract_documents_the_shared_error_body_only() -> None:
    schemas = create_app().openapi()["components"]["schemas"]
    assert "HTTPValidationError" not in schemas
    assert "ValidationError" not in schemas
    assert schemas["ErrorResponse"]["properties"]["error"] == {
        "$ref": "#/components/schemas/GenerationError"
    }
    document = create_app().openapi()
    for path, operations in document["paths"].items():
        for method, operation in operations.items():
            for status_code, response in operation.get("responses", {}).items():
                if status_code.startswith("2"):
                    continue
                schema = response["content"]["application/json"]["schema"]
                assert schema == {
                    "$ref": "#/components/schemas/ErrorResponse"
                }, f"{method.upper()} {path} {status_code} documents a different error body"
