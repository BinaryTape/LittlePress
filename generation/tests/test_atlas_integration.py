from __future__ import annotations

import pytest

from littlepress_atlas import IconMatchRequest, match_icons
from littlepress_generation.widget.compiler import compile_widget
from littlepress_generation.widget.prompts import widget_user_prompt
from widget_scenarios import list_widget_scenarios


def test_prompt_contains_core_and_contextual_hints_but_no_scores() -> None:
    scenario = next(item for item in list_widget_scenarios() if item.id == "flight-status")
    match = match_icons(
        IconMatchRequest(
            user_message=scenario.prompt,
            intent=scenario.request.question,
            tool_name="flight.status.lookup",
            tool_result=scenario.request.data,
            action_names=tuple(action.name for action in scenario.request.allowed_actions),
        )
    )
    prompt = widget_user_prompt(scenario.request, match)

    assert '"available_icons"' in prompt
    assert '"core"' in prompt
    assert '"contextual"' in prompt
    assert '"usage_roles"' in prompt
    assert '"plane-takeoff"' in prompt
    assert '"score"' not in prompt
    assert '"matched_terms"' not in prompt


def test_generation_compile_checks_request_candidates_but_standalone_compile_does_not() -> None:
    scenario = next(item for item in list_widget_scenarios() if item.id == "flight-status")
    request = scenario.request.model_copy(update={"allowed_actions": [], "required_actions": []})
    markup = (
        '<ui-surface recipe="result.summary">'
        '<ui-icon name="hospital" label="Medical provider" decorative="false" />'
        "</ui-surface>"
    )

    standalone = compile_widget(request, markup, "test")
    assert standalone["messages"][0]["createSurface"]["components"][1]["name"] == "hospital"

    with pytest.raises(ValueError, match="outside this request's icon candidate set"):
        compile_widget(request, markup, "test", {"plane", "ticket"})
