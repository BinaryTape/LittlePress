from __future__ import annotations

from pathlib import Path
import re

from littlepress_generation.widget.compiler import compile_widget
from littlepress_generation.widget.models import (
    WidgetActionCapability,
    WidgetSurfaceRequest,
)


DOCUMENT = (
    Path(__file__).resolve().parents[1]
    / "src/littlepress_generation/widget/README.md"
)


def test_documented_widget_and_action_examples_match_current_contract() -> None:
    markdown = DOCUMENT.read_text(encoding="utf-8")
    json_blocks = re.findall(r"```json\n(.*?)\n```", markdown, re.DOTALL)
    WidgetActionCapability.model_validate_json(json_blocks[0])
    lpml = re.findall(r"```xml\n(.*?)\n```", markdown, re.DOTALL)[0]
    request = WidgetSurfaceRequest(answer="Compiler policy test.",
        question="Show results and let the host refresh them.",
        data={
            "summary": {"title": "Available results", "status": "Ready"},
            "items": [{"id": "result_1", "title": "First result", "meta": "Available"}],
        },

        allowed_actions=[WidgetActionCapability(name="results.refresh", label="Refresh")],
        required_actions=["results.refresh"],
    )
    bundle = compile_widget(request, lpml, "documentation-test")
    assert bundle["messages"]
