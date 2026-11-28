"""A refused bound value names the exact place in the Host's data that holds it.

Core LPML owns the control, timeline, image and list value rules and their locations; its
cases live in `tests/fixtures/lpml/value-locations.json`. Here only the Widget
compiler's own rules are listed, plus a few low-level rules to show their locations pass
through this compiler unchanged, so a failed generation, the repair round and a refused
data refresh all point at the value to fix.
"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from pydantic import SecretStr

from littlepress_foundation.contracts import GenerateRequest
from littlepress_generation import CommercialSurfaceGenerator
from littlepress_generation.widget import generator as generator_module
from littlepress_generation.config import InferenceSettings
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.widget import workflow
from littlepress_generation.widget.compiler import _compile_components, parse_widget_lpml
from littlepress_generation.widget.models import WidgetSurfaceRequest


_OPTIONS = [{"value": "a", "label": "A"}, {"value": "b", "label": "B"}]
_FORM = {"form": {"plan": "a", "tags": ["a"], "options": _OPTIONS}}
_STEPS = [{"title": "Ordered", "state": "done"}, {"title": "  ", "state": "current"}]
_METRICS = '<ui-metric-group source="{$/metrics}" />'

# (markup, data, the refusal's code and the exact source it names, or None when the value is valid)
CASES: list[tuple[str, Any, str | None, str | None]] = [
    # The Widget compiler's own rules: a metric row's icon, and a metric source that is not a list.
    (_METRICS, {"metrics": [{"label": "A", "value": 1, "icon": "trending-up"}]}, None, None),
    (_METRICS, {"metrics": [{"label": "A", "value": 1, "icon": 3}]}, "component_value_invalid", "/metrics/0/icon"),
    (_METRICS, {"metrics": "A"}, "invalid_binding", "/metrics"),
    # Request data is read through Core LPML, so a repeated tool is refused by name.
    ('<ui-metric-group source="{$/m/result/rows}" />', [{"tool": "m", "result": {"rows": []}}] * 2,
     "invalid_tool_source", "/m/result/rows"),
    # Low-level rules keep the locations Core LPML gives them.
    ('<ui-select field-id="plan" label="Plan" value="{$/form/plan}" options="{$/form/options}" />',
     {"form": {**_FORM["form"], "plan": "z"}}, "invalid_prop", "/form/plan"),
    ('<ui-checkbox-group field-id="tags" label="Tags" value="{$/form/tags}" options="{$/form/options}" />',
     {"form": {**_FORM["form"], "tags": ["a", "z"]}}, "invalid_prop", "/form/tags/1"),
    ('<ui-timeline source="{$/report/steps}" />', {"report": {"steps": _STEPS}}, "invalid_items", "/report/steps/1/title"),
]


@pytest.mark.parametrize(("markup", "data", "code", "source"), CASES)
def test_a_refused_value_names_its_code_and_exact_source(markup: str, data: Any, code: str | None, source: str | None) -> None:
    request = WidgetSurfaceRequest(question="Check the values", data=data)
    root = parse_widget_lpml(f"<ui-surface>{markup}</ui-surface>")
    if source is None:
        _compile_components(root, request, None)
        return
    with pytest.raises(ValueError) as caught:
        _compile_components(root, request, None)
    assert (getattr(caught.value, "code", None), getattr(caught.value, "path", None)) == (code, source)
    assert "{$" not in str(caught.value)


def _generate(markup: str, data: Any, prompts: list[str], monkeypatch: pytest.MonkeyPatch) -> Any:
    class Client:
        def generate_text(self, developer: str, user: str) -> ProviderTextResult:
            prompts.append(user)
            return ProviderTextResult(text=f"<ui-surface><ui-title value=\"Plan\" />{markup}</ui-surface>",
                                      run=ProviderRunResult(usage=UsageRecord(provider="stub", model="stub")))
    monkeypatch.setattr(workflow, "build_surface_authoring_client", lambda settings: Client())
    monkeypatch.setattr(
        generator_module, "build_surface_authoring_client", lambda settings: Client()
    )
    request = GenerateRequest.model_validate({
        "contract_version": "1.0", "request_id": "value.locations", "question": "Check the values", "locale": "en",
        "data": data, "actions": {"allowed": [], "required": []}, "footprint": "medium", "state": "success",
        "chrome": {"frame": "card", "section_dividers": "subtle", "item_dividers": "inset"},
        "render_target": {"protocol": "a2ui", "protocol_version": "1.0", "capabilities": [],
            "catalog": {"id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json", "version": "1.0.0"}},
    })
    generator = CommercialSurfaceGenerator(InferenceSettings(api_key=SecretStr('test'), base_url='https://example.invalid/v1', model='gemini-3.6-flash'))

    async def collect() -> list[Any]:
        return [event async for event in generator.generate(request)]
    return asyncio.run(collect())[-1].error


@pytest.mark.parametrize(("markup", "data", "code", "source"), [CASES[1], CASES[4]])
def test_a_failed_generation_and_its_repair_name_the_exact_value(
        markup: str, data: Any, code: str, source: str, monkeypatch: pytest.MonkeyPatch) -> None:
    prompts: list[str] = []
    error = _generate(markup, data, prompts, monkeypatch)
    assert error is not None and error.details
    assert (error.details[0].code, error.details[0].path) == (code, source)
    # The repair round reads the same specific message; nothing in it depends on older wording.
    assert len(prompts) == 2 and error.details[0].message in prompts[1]
