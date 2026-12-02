"""Host component declarations on the partner Widget route.

A malformed ``props_schema`` is the caller's mistake: the route answers 422 and says not to
retry, never 500. Nothing here calls a model.
"""

from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient

from littlepress_api import main
from test_live_model_wiring import TOKEN, _settings, _widget_body


def _with_host_component(props_schema: dict[str, Any]) -> dict[str, Any]:
    body = _widget_body()
    target = body["render_target"]
    target["capabilities"] = [*target["capabilities"], "host-components-v1"]
    target["host_components"] = [
        {
            "name": "host:acme.sku-card",
            "version": 1,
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
