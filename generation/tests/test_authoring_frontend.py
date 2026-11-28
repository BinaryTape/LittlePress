from __future__ import annotations

import json
from pathlib import Path

import pytest

from littlepress_generation.lpml import (
    AuthoringLimits,
    AuthoringParseError,
    WidgetLpmlFrontend,
    widget_lpml_spec,
)


FOUNDATION_ROOT = Path(__file__).resolve().parents[2] / "ui-foundation/surface"
AUTHORING_ROOT = FOUNDATION_ROOT / "contracts/authoring"


def test_shared_widget_lpml_conformance_cases() -> None:
    manifest = json.loads((AUTHORING_ROOT / "manifest.json").read_text(encoding="utf-8"))
    frontend = WidgetLpmlFrontend()

    for case in manifest["cases"]:
        source = (AUTHORING_ROOT / case["file"]).read_text(encoding="utf-8")
        if case["valid"]:
            document = frontend.parse(source)
            expected = json.loads((AUTHORING_ROOT / case["expected"]).read_text(encoding="utf-8"))
            assert document.model_dump(mode="json") == expected
        else:
            with pytest.raises(AuthoringParseError) as caught:
                frontend.parse(source)
            assert caught.value.code == case["error"]


def test_calculation_vocabulary_is_owned_by_the_core_frontend() -> None:
    attributes = widget_lpml_spec()["attributes"]
    assert isinstance(attributes, dict)
    assert "ui-compute" in attributes


def test_frontend_enforces_node_and_depth_limits() -> None:
    source = '<ui-surface><ui-column><ui-title value="x" /></ui-column></ui-surface>'

    with pytest.raises(AuthoringParseError, match="node limit"):
        WidgetLpmlFrontend(AuthoringLimits(max_nodes=2)).parse(source)

    with pytest.raises(AuthoringParseError, match="nesting limit"):
        WidgetLpmlFrontend(AuthoringLimits(max_depth=2)).parse(source)


def test_default_node_budget_accepts_100_and_rejects_101() -> None:
    frontend = WidgetLpmlFrontend()
    body = '<ui-text value="Text" />' * 99
    assert len(frontend.parse(f"<ui-surface>{body}</ui-surface>").root.children) == 99
    with pytest.raises(AuthoringParseError, match="node limit"):
        frontend.parse(f'<ui-surface>{body}<ui-text value="Extra" /></ui-surface>')


def test_a_caller_may_lift_the_node_and_byte_limits() -> None:
    """A Flow Report body is bounded by the model's output ceiling, so it passes no limit."""
    texts = "".join(f'<ui-text value="Line {index} {"x" * 200}" />' for index in range(300))
    source = f"<ui-surface>{texts}</ui-surface>"
    assert len(source.encode("utf-8")) > AuthoringLimits().max_bytes  # type: ignore[operator]
    with pytest.raises(AuthoringParseError, match="byte limit"):
        WidgetLpmlFrontend().parse(source)
    document = WidgetLpmlFrontend(AuthoringLimits(max_nodes=None, max_bytes=None)).parse(source)
    assert len(document.root.children) == 300
