"""Check that the Widget request shipped in the bundle works offline."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from littlepress_foundation.contracts import GenerateRequest

from littlepress_api.core.config import Settings
from littlepress_api.main import create_app


WIDGET_EXAMPLE = Path(__file__).with_name("fixtures") / "widget-request.json"
TOKEN = "doc-example-project-token"


def _documented_request() -> dict[str, Any]:
    block: Any = json.loads(WIDGET_EXAMPLE.read_text(encoding="utf-8"))
    assert isinstance(block, dict)
    return block


def test_documented_request_example_is_a_valid_generate_request() -> None:
    request = GenerateRequest.model_validate(_documented_request())
    assert request.request_id
    assert "…" not in request.request_id, "an elided id cannot be copied and run"


def test_documented_request_example_names_a_catalog_id_that_looks_resolvable() -> None:
    """A partner pastes this id verbatim, so it must be the exported URL, not a product name.

    Which id this runtime actually serves is settled end to end below, by comparing the
    documented request against the catalog on the generated artifact. Naming Atlas here
    would add a module dependency Cloud does not declare.
    """
    catalog = _documented_request()["render_target"]["catalog"]
    assert catalog["id"].startswith("https://"), catalog["id"]
    assert catalog["version"]


def test_documented_request_example_generates_a_publishable_surface() -> None:
    documented = _documented_request()
    settings = Settings(
        token=TOKEN
    )
    with TestClient(create_app(settings)) as client:
        response = client.post(
            "/v1/widget-generations?engine=offline",
            json=documented,
            headers={"Authorization": f"Bearer {TOKEN}", "Idempotency-Key": "doc-example"},
        )
        assert response.status_code == 200
        body = response.json()
        assert body["error"] is None, body["error"]
        assert body["status"] == "completed"
        # The engine echoes the catalog it resolved, so this is the real check that the
        # documented id is the one this runtime serves.
        assert body["artifact"]["catalog"] == documented["render_target"]["catalog"]
        assert body["artifact"]["messages"]


def _require_a_drafted_reason(
    payload: dict[str, Any], *, draft: bool, constraint: dict[str, Any] | None = None
) -> dict[str, Any]:
    """Add a required `reason` bound to a draft value in the data."""
    if draft:
        payload["data"]["form"] = {"reason": ""}
    action: dict[str, Any] = payload["actions"]["allowed"][0]
    action["payload_schema"]["properties"]["reason"] = {"type": "string", **(constraint or {})}
    action["payload_schema"]["required"].append("reason")
    action["payload_bindings"]["reason"] = {"source": "data", "path": "/form/reason"}
    return action


def test_a_required_field_can_be_bound_to_a_draft_in_the_data() -> None:
    """The documented draft binding generates, and a tap carries only the bound fields.

    Whether the card also draws an input for the draft is up to generation; the doc says
    so, and this test does not claim it.
    """
    payload = _documented_request()
    action = _require_a_drafted_reason(payload, draft=True)
    settings = Settings(
        token=TOKEN
    )
    with TestClient(create_app(settings)) as client:
        response = client.post(
            "/v1/widget-generations?engine=offline",
            json=payload,
            headers={"Authorization": f"Bearer {TOKEN}", "Idempotency-Key": "doc-draft"},
        )
        body = response.json()
        assert body["error"] is None, body["error"]
    events = [
        component[key]["event"]
        for component in body["artifact"]["messages"][0]["createSurface"]["components"]
        for key in ("tapAction", "submitAction")
        if key in component
    ]
    assert [event["name"] for event in events] == [action["name"]]
    # Only the partner's own bindings reach the payload; `_littlepress` is renderer
    # metadata the Web renderer removes before the Host sees the tap.
    context = events[0]["context"]
    assert {key for key in context if key != "_littlepress"} == set(action["payload_bindings"])


@pytest.mark.parametrize(
    ("mutation", "reason", "code"),
    [
        ("drop_additional_properties", "action payloads must be closed objects", None),
        ("require_an_unbound_field", "every required payload field needs a binding", None),
        ("bind_a_draft_missing_from_data", "a bound draft must exist", "missing_action_binding"),
        (
            "constrain_an_empty_draft_on_a_button",
            "a button payload must pass the schema",
            "invalid_action_payload",
        ),
    ],
)
def test_the_documented_pitfalls_really_are_pitfalls(
    mutation: str, reason: str, code: str | None
) -> None:
    """The doc warns about these mistakes; prove they are worth warning about."""
    payload = _documented_request()
    action = payload["actions"]["allowed"][0]
    if mutation == "drop_additional_properties":
        action["payload_schema"].pop("additionalProperties")
    elif mutation == "require_an_unbound_field":
        action["payload_schema"]["properties"]["note"] = {"type": "string"}
        action["payload_schema"]["required"].append("note")
    elif mutation == "bind_a_draft_missing_from_data":
        _require_a_drafted_reason(payload, draft=False)
    else:
        _require_a_drafted_reason(payload, draft=True, constraint={"minLength": 1})

    settings = Settings(
        token=TOKEN
    )
    with TestClient(create_app(settings)) as client:
        response = client.post(
            "/v1/widget-generations?engine=offline",
            json=payload,
            headers={"Authorization": f"Bearer {TOKEN}", "Idempotency-Key": f"doc-{mutation}"},
        )
        rejected = response.status_code == 422 or (
            response.status_code == 200 and response.json()["status"] == "failed"
        )
        assert rejected, f"{reason}: the mutated request was accepted"
        if code is not None:
            assert [detail["code"] for detail in response.json()["error"]["details"]] == [code]
