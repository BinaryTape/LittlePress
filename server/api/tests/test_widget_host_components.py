"""Host component declarations on the partner Widget route.

A malformed ``props_schema`` is the caller's mistake: the route answers 422 and says not to
retry, never 500. A valid declaration reaches the model's prompt, and a ``<ui-host>`` the
model writes comes back as a Host node in the artifact. The model is a local fake.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from littlepress_api import main
from test_live_model_wiring import (
    TOKEN,
    FakeChatCompletions,
    _headers,
    _settings,
    _start,
    _widget_body,
    chat,
)

__all__ = ["chat"]  # the fixture, imported for the tests below


def _with_host_component(props_schema: dict[str, Any]) -> dict[str, Any]:
    body = _widget_body()
    target = body["render_target"]
    target["host_components"] = [
        {
            "name": "host:acme.sku-card",
            "summary": "A product card the Host draws.",
            "guidance": "",
            "props_schema": props_schema,
            "actions": [],
            "fallback_text": "Product card",
        }
    ]
    return body


def _schema(title: dict[str, Any], **extra: Any) -> dict[str, Any]:
    return {
        "type": "object",
        "properties": {"title": title},
        "additionalProperties": False,
        **extra,
    }


@pytest.mark.parametrize(
    "props_schema",
    [
        _schema({"type": ["string"]}),
        _schema({"type": "string"}, required=[["title"]]),
        _schema({"type": "number", "minimum": "x"}),
        _schema({"type": "string", "enum": 5}),
    ],
)
def test_a_malformed_props_schema_is_refused_with_422(props_schema: dict[str, Any]) -> None:
    with TestClient(main.create_app(_settings())) as api:
        response = api.post(
            "/v1/widget-generations",
            json=_with_host_component(props_schema),
            headers={"Authorization": f"Bearer {TOKEN}", "Idempotency-Key": "host-1"},
        )

    assert response.status_code == 422, response.text
    error = response.json()["error"]
    assert error["code"] == "validation"
    assert error["retryable"] is False


FIXTURE = (
    Path(__file__).resolve().parents[3]
    / "ui-foundation/surface/contracts/fixtures/valid/generate-request-host-component.json"
)
NAME = "host:acme.sku-group-buy"
PLACED = (
    '<ui-surface><ui-title value="{$/sku/title}"/>'
    f'<ui-host name="{NAME}" title="{{$/sku/title}}" price="{{$/sku/price}}" '
    'joined="{$/sku/joined}" target="{$/sku/target}" action="group_buy.join"/></ui-surface>'
)


def _declaring_body() -> dict[str, Any]:
    body: dict[str, Any] = json.loads(FIXTURE.read_text("utf-8"))
    body["render_target"]["catalog"] = {
        "id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
        "version": "1.0.0",
    }
    return body


def _model_writes(lpml: str) -> tuple[int, dict[str, Any], dict[str, str]]:
    return (
        200,
        {
            "choices": [{"message": {"content": lpml}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 10},
        },
        {},
    )


def _generate(fake: FakeChatCompletions, body: dict[str, Any], key: str) -> dict[str, Any]:
    with TestClient(main.create_app(_settings(), inference=fake.inference())) as api:
        response = api.post("/v1/widget-generations", json=body, headers=_headers(key))
    assert response.status_code == 200, response.text
    result: dict[str, Any] = response.json()
    return result


def _prompt(fake: FakeChatCompletions, call: int) -> str:
    return "\n".join(message["content"] for message in fake.bodies[call]["messages"])


def _components(result: dict[str, Any]) -> list[dict[str, Any]]:
    components: list[dict[str, Any]] = result["artifact"]["messages"][0]["createSurface"][
        "components"
    ]
    return components


def test_a_declared_host_component_reaches_the_prompt_and_the_artifact(
    chat: list[FakeChatCompletions],
) -> None:
    fake = _start(chat, _model_writes(PLACED))

    result = _generate(fake, _declaring_body(), "host-placed")

    assert result["status"] == "completed", result
    prompt = _prompt(fake, 0)
    assert "<ui-host name=" in prompt and f"### {NAME}" in prompt
    assert "Use for a single SKU group-buy offer." in prompt
    create = result["artifact"]["messages"][0]["createSurface"]
    node = next(component for component in create["components"] if component["component"] == NAME)
    assert node["fallback"] == {
        "strategy": "replace_with_text",
        "text": "Open the app to join this group-buy offer.",
    }
    data = create["dataModel"]
    resolved = {
        prop: data["data"][value["path"].removeprefix("/data/")]
        for prop, value in node["props"].items()
    }
    assert resolved == {"title": "Tea set", "price": 129.0, "joined": 3, "target": 5}
    event = node["actions"]["group_buy.join"]["event"]
    assert data["data"][event["context"]["sku_id"]["path"].removeprefix("/data/")] == "SKU-1"


def test_an_undeclared_host_name_is_repaired_once(chat: list[FakeChatCompletions]) -> None:
    wrong = PLACED.replace(NAME, "host:acme.group-buy")
    fake = _start(chat, _model_writes(wrong), _model_writes(PLACED))

    result = _generate(fake, _declaring_body(), "host-repaired")

    assert result["status"] == "completed", result
    assert len(fake.paths) == 2
    assert "host:acme.group-buy" in _prompt(fake, 1)
    assert any(component["component"] == NAME for component in _components(result))


def test_without_declarations_a_ui_host_never_reaches_the_artifact(
    chat: list[FakeChatCompletions],
) -> None:
    body = _declaring_body()
    body["render_target"].pop("host_components")
    fake = _start(chat, _model_writes(PLACED), _model_writes(PLACED))

    result = _generate(fake, body, "host-undeclared")

    assert "## Host components" not in _prompt(fake, 0)
    assert result["status"] == "failed", result
    assert result["artifact"] is None


def _placed(chat: list[FakeChatCompletions], api: TestClient, key: str) -> dict[str, Any]:
    response = api.post("/v1/widget-generations", json=_declaring_body(), headers=_headers(key))
    assert response.status_code == 200, response.text
    result: dict[str, Any] = response.json()
    assert result["status"] == "completed", result
    return result


def test_a_host_card_refreshes_and_refuses_data_outside_its_schema(
    chat: list[FakeChatCompletions],
) -> None:
    fake = _start(chat, _model_writes(PLACED))
    data = _declaring_body()["data"]
    with TestClient(main.create_app(_settings(), inference=fake.inference())) as api:
        result = _placed(chat, api, "host-refresh")
        url = f"/v1/widget-generations/{result['run_id']}/data-updates"
        accepted = api.post(url, json={"data": {"sku": {**data["sku"], "joined": 4}}}, headers=_headers("r1"))
        refused = api.post(url, json={"data": {"sku": {**data["sku"], "price": -5}}}, headers=_headers("r2"))

    assert accepted.status_code == 200, accepted.text
    update = accepted.json()["messages"][0]["updateDataModel"]["value"]
    assert 4 in update.values()
    assert refused.status_code == 422, refused.text
    detail = refused.json()["error"]["details"][0]
    assert (detail["code"], detail["path"]) == ("invalid_component_props", "/sku/price")


def test_the_answer_route_refuses_a_widget_carrying_a_host_node(
    chat: list[FakeChatCompletions],
) -> None:
    fake = _start(chat, _model_writes(PLACED))
    with TestClient(main.create_app(_settings(), inference=fake.inference())) as api:
        widget = _placed(chat, api, "host-answer")["artifact"]
        response = api.post(
            "/v1/answers/compile",
            json={
                "contract_version": "1.0",
                "request_id": "req_1",
                "surface_id": "ans_1",
                "revision": 1,
                "answer": "The tea set group buy needs two more people.",
                "done": True,
                "locale": "en",
                "widget": widget,
            },
            headers=_headers("host-answer-compile"),
        )

    assert response.status_code == 422, response.text
    detail = response.json()["error"]["details"][0]
    assert detail["code"] == "invalid_widget"
    assert detail["path"].startswith("/widget/messages/0/createSurface/components/")


def test_the_streaming_route_carries_the_host_node_to_the_completed_artifact(
    chat: list[FakeChatCompletions],
) -> None:
    placed_with_tail = PLACED.replace(
        "</ui-surface>",
        '<ui-text value="Two spots left."/><ui-text value="Ships tomorrow."/></ui-surface>',
    )
    fake = _start(chat, _model_writes(placed_with_tail))

    with TestClient(main.create_app(_settings(), inference=fake.inference())) as api:
        response = api.post(
            "/v1/widget-generations?partial_ui=true",
            json=_declaring_body(),
            headers={**_headers("host-stream"), "Accept": "text/event-stream"},
        )

    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("text/event-stream")
    events = [
        json.loads(line.removeprefix("data:").strip())
        for line in response.text.splitlines()
        if line.startswith("data:")
    ]
    final = events[-1]
    assert final["event"] == "completed", final
    assert [c["component"] for c in _components(final)].count(NAME) == 1
    partial_events = [event for event in events if event.get("artifact") and event is not final]
    streamed = [[c["component"] for c in _components(event)].count(NAME) for event in partial_events]
    assert any(
        event.get("stage") == "streaming" and count == 1
        for event, count in zip(partial_events, streamed)
    ), partial_events
    # Once the Host node shows in a partial card, no later one drops it.
    assert all(later >= earlier for earlier, later in zip(streamed, streamed[1:]))
