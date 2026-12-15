"""The shared renderer fixture `host-component.json` is what the compiler writes for its LPML."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from littlepress_contracts.contracts import GenerateRequest
from littlepress_generation.widget.compiler import compile_widget
from littlepress_generation.widget.foundation_adapter import widget_request_from_generate_request

ROOT = Path(__file__).resolve().parents[2] / "ui-foundation/surface/contracts/fixtures"


def _load(path: str) -> dict[str, Any]:
    loaded: dict[str, Any] = json.loads((ROOT / path).read_text("utf-8"))
    return loaded


def test_the_renderer_fixture_is_the_compilers_output() -> None:
    fixture = _load("renderer/host-component.json")
    payload = _load("valid/generate-request-host-component.json")
    payload["render_target"]["catalog"] = {
        "id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
        "version": "1.0.0",
    }
    request = widget_request_from_generate_request(GenerateRequest.model_validate(payload))

    create = compile_widget(request, fixture["lpml"], "fixture")["messages"][0]["createSurface"]
    expected = fixture["artifact"]["messages"][0]["createSurface"]

    assert create["components"] == expected["components"]
    assert create["dataModel"] == expected["dataModel"]
    host = next(c for c in create["components"] if c["component"] == fixture["host_component"])
    assert host["id"] == fixture["host_node_id"]
    assert host["fallback"]["text"] == fixture["fallback_text"]
