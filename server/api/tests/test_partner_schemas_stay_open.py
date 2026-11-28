"""Requests are strict, responses are open, and the exported contract says so.

Within `/v1` the contract only adds fields. A partner who generated a client from
`openapi.json` must keep working the day a response gains a field, which is only
true when no schema a response is built from carries `additionalProperties: false`.
Requests stay strict on purpose: a misspelled request field should fail loudly, not
silently do nothing. This file is the guard: locking a response model or any object it
refers to, or loosening a request model, fails here.

`catalog` and `protocol` are the exception: they sit inside `SurfaceArtifact` but are the
same objects a request carries, so they stay strict and a field added to them counts as a
request-side change.
"""

from __future__ import annotations

import json
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

from helpers import event_validator
from littlepress_foundation.contracts import GenerationEvent
from littlepress_generation import ReportDocument
from littlepress_api.core.config import Settings

from littlepress_api.main import create_app

REQUEST_SCHEMAS = {"GenerateRequest", "DataUpdateRequest", "ReportGenerationRequest", "ReportRequestSource"}
RESPONSE_SCHEMAS = {
    "GenerationOperationResponse",
    "ReportOperationResponse",
    "GenerationEvent",
    "ReportGenerationEvent",
    "ErrorResponse",
    "CancellationResponse",
    "DataUpdateResponse",
    "CatalogListResponse",
    "ThemeListResponse",
    "ModelListResponse",
}
SHARED_WITH_REQUESTS = {"CatalogReference", "ProtocolDescriptor"}


def _schemas() -> dict[str, dict[str, Any]]:
    return cast(dict[str, dict[str, Any]], create_app().openapi()["components"]["schemas"])


def _referenced(schemas: dict[str, dict[str, Any]], roots: set[str]) -> set[str]:
    """Every schema name reachable from `roots` through `$ref`."""

    def walk(value: Any, seen: set[str]) -> None:
        if isinstance(value, dict):
            ref = value.get("$ref")
            if isinstance(ref, str) and ref.startswith("#/components/schemas/"):
                name = ref.rsplit("/", 1)[1]
                if name not in seen:
                    seen.add(name)
                    walk(schemas[name], seen)
            for child in value.values():
                walk(child, seen)
        elif isinstance(value, list):
            for child in value:
                walk(child, seen)

    seen = set(roots)
    for root in roots:
        walk(schemas[root], seen)
    return seen


def test_every_model_is_exported_under_one_name() -> None:
    """A generated client wants `GenerationOperationResponse`, not an `-Input`/`-Output` pair.

    FastAPI documents a `response_model` in serialization mode and a model named under
    `responses={...}` in validation mode; a model used both ways is exported twice unless
    the app asks for one schema per model.
    """
    for name in _schemas():
        assert not name.endswith(("-Input", "-Output")), name


def test_request_schemas_refuse_unknown_fields() -> None:
    schemas = _schemas()
    for name in REQUEST_SCHEMAS:
        assert schemas[name].get("additionalProperties") is False, f"{name} must stay strict"


def test_every_schema_a_response_is_built_from_accepts_fields_added_later() -> None:
    schemas = _schemas()
    for name in sorted(_referenced(schemas, RESPONSE_SCHEMAS) - SHARED_WITH_REQUESTS):
        assert schemas[name].get("additionalProperties") is not False, (
            f"{name} is part of a response and would break every generated client the day it "
            "gains a field"
        )

@pytest.mark.parametrize(
    ("product", "model", "result_fields"),
    [
        ("widget", "GenerationEvent", {"artifact": None}),
        ("report", "ReportGenerationEvent", {"report": None, "answer": None}),
    ],
)
def test_sse_routes_share_one_open_payload_schema(
    product: str, model: str, result_fields: dict[str, None]
) -> None:
    app = create_app(Settings(token="openapi-test-token-0000"))
    paths = app.openapi()["paths"]
    root = f"/v1/{product}-generations"
    create = paths[root]["post"]["responses"]["200"]["content"]
    replay = paths[f"{root}/{{run_id}}/events"]["get"]["responses"]["200"]["content"]
    assert "application/json" in create
    assert set(replay) == {"text/event-stream"}
    stream = create["text/event-stream"]
    assert replay["text/event-stream"] == stream
    assert stream["schema"] == {"type": "string"}
    assert stream["x-sse-data-schema"] == {"$ref": f"#/components/schemas/{model}"}

    data = json.loads(stream["example"].split("data: ", 1)[1])
    validator = event_validator(TestClient(app), product, "get")
    validator.validate({**data, "future": {"value": 1}})
    for kind in ("surface", "completed", "failed"):
        assert not validator.is_valid({**data, **result_fields, "event": kind})

def test_stream_schemas_are_added_when_models_are_also_used_by_json_routes() -> None:
    app = create_app(Settings(token="openapi-test-token-0000"))

    @app.post("/schema-test", response_model=GenerationEvent)
    def schema_test(report: ReportDocument) -> None:
        raise AssertionError("Only the OpenAPI exporter calls this test app.")

    schemas = app.openapi()["components"]["schemas"]
    assert schemas["GenerationEvent"]["allOf"]
    assert schemas["ReportGenerationEvent"]["allOf"]
    assert schemas["ReportDocument"]["additionalProperties"] is False
    assert schemas["ReportSection"]["additionalProperties"] is False
