"""What the one repair of a Widget is told: every problem in the markup, with what to write."""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import SecretStr

from littlepress_generation.config import InferenceSettings
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.lpml import LOCAL_CALCULATION_CAPABILITY
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.widget import workflow
from littlepress_generation.widget.compiler import compile_widget
from littlepress_generation.widget.models import WidgetActionCapability, WidgetSurfaceRequest
from littlepress_generation.widget.repair_hints import MAX_REPAIR_HINTS, repair_hints
from widget_scenarios import list_widget_scenarios

DATA = {
    "order": {"total": 12.5, "date": "2 May", "note": "Leave at the door", "sent": "2026-05-02T09:30:00Z"},
    "goals": [{"player": "Ada", "minute": 12, "assist": "Lin"}, {"player": "Grace", "minute": 80}],
    "tags": ["new", "paid"],
    "average": {"high": 3},
    "form": {"quantity": "10", "agreed": False},
}
ICONS = ("calendar", "clock", "map-pin")
ACTIONS = (
    WidgetActionCapability(name="order.open", label="Open"),
    WidgetActionCapability.model_validate(
        {
            "name": "order.confirm",
            "label": "Confirm",
            "payload_schema": {
                "type": "object",
                "properties": {"agreed": {"type": "boolean", "const": True}},
                "required": ["agreed"],
                "additionalProperties": False,
            },
            "payload_bindings": {"agreed": {"source": "data", "path": "/form/agreed"}},
        }
    ),
)
MULTIPLY = '<ui-compute name="total" function="multiply" left="{{$/goals/0/minute}}" right="{}" />'
QUANTITY = '<ui-compute name="quantity" function="parseInteger" value="{$/form/quantity}" />'


def _hints(body: str, data: Any = DATA, actions: tuple[WidgetActionCapability, ...] = ACTIONS) -> list[str]:
    return repair_hints(f"<ui-surface>{body}</ui-surface>", data, actions=actions, icon_names=ICONS)


def _compile(body: str) -> None:
    request = WidgetSurfaceRequest(
        question="q",
        answer="a",
        data=DATA,
        allowed_actions=list(ACTIONS),
        render_capabilities=[LOCAL_CALCULATION_CAPABILITY],
    )
    compile_widget(request, f"<ui-surface>{body}</ui-surface>", "test", frozenset(ICONS))


def _row(body: str, holder: str = "ui-column") -> str:
    return f'<ui-list source="{{$/goals}}"><{holder}>{body}</{holder}></ui-list>'


def _deep(body: str, levels: int) -> str:
    return "<ui-column>" * levels + body + "</ui-column>" * levels


@pytest.mark.parametrize(
    ("body", "advice"),
    [
        # A path that reads nothing: the path that was meant, or what is there.
        ('<ui-text value="{$/data/order/date}" />', "Write {$/order/date}: a path starts inside data."),
        ('<ui-text value="{$/order.date}" />', "Write {$/order/date}: one slash separates each level."),
        ('<ui-text value="{$/tags[1]}" />', "Write {$/tags/1}: one slash separates each level."),
        ('<ui-text value="{$/date}" />', "Did you mean {$/order/date}?"),
        ('<ui-text value="{$/order/colour}" />', "{$/order} has: total, date, note, sent."),
        ('<ui-text value="{$/order/note/first}" />', "{$/order/note} is a single value, so nothing can be read below it."),
        ('<ui-text value="{$/goals/7/player}" />', "{$/goals} has 2 items, counted from 0."),
        ('<ui-text value="{$/goals/player}" />', "write {$./player} in the row of a ui-list over it, or read one item, such as {$/goals/0/player}."),
        # The fields of a row.
        (_row('<ui-text value="{$/player}" />'), "In a row of {$/goals} write {$./player}."),
        (_row('<ui-text value="{$./club}" />'), "The items carry: assist, minute, player."),
        (_row('<ui-text value="{$./assist}" />'), "item 1 of {$/goals} does not have it"),
        ('<ui-text value="{$./player}" />', "stands outside the row of a ui-list"),
        # Words and a path in one attribute: the whole text, or the parts next to each other.
        ('<ui-text value="Due {$/order/date} &amp; paid" />', 'Write value="Due 2 May &amp; paid".'),
        ('<ui-text value="Sent {$/order/sent}" />', 'Write value="Sent 2026-05-02 09:30 UTC".'),
        (
            _row('<ui-text value="{$./player} · {$./minute}" />'),
            'Write <ui-row gap="xs"><ui-text value="{$./player}" /><ui-text value="{$./minute}" /></ui-row>',
        ),
        (
            _row('<ui-text value="{$./player} · {$./minute}" />', "ui-row"),
            'Write <ui-text value="{$./player}" /><ui-text value="{$./minute}" />',
        ),
        (
            _deep(_row('<ui-text value="Goal by {$./player}" />'), 4),
            'Write value="{$./player}" and leave the rest out: there is no level left to nest in.',
        ),
        ('<ui-stat label="Total" value="{$/order/total} EUR" />', 'Write value="{$/order/total}" and put the words in unit or label.'),
        # A figure typed out.
        ('<ui-stat label="Total" value="12.5" />', 'Write value="{$/order/total}".'),
        ('<ui-stat label="Total" value="99" />', "The data does not hold it, so say it in a ui-text instead, or leave it out."),
        # Components that draw an array.
        ('<ui-metric-group><ui-stat label="Total" value="{$/order/total}" /></ui-metric-group>', 'write a ui-row with wrap="true" in its place'),
        ('<ui-metric-group source="{$/average}" />', "which is not a list. No list here has a label and a value"),
        ('<ui-chart source="{$/average}" kind="bar" />', "which is not a list. Lists here: {$/goals}."),
        ('<ui-chart source="goals" kind="bar" />', 'takes one whole path. Write source="{$/goals}".'),
        ('<ui-list source="{$/tags}"><ui-text value="{$./name}" /></ui-list>', "starting with {$/tags/0}."),
        ('<ui-comparison rows="{$/goals}"><ui-text value="a" /></ui-comparison>', "write a ui-list in its place, over {$/goals}."),
        ('<ui-chart source="{$/goals}" kind="bar"><ui-text value="a" /></ui-chart>', "holds no elements"),
        # Whole numbers a form holds as text.
        (MULTIPLY.format("{$/form/quantity}"), f'Read it first: {QUANTITY}, then write right="{{@quantity}}".'),
        (QUANTITY + MULTIPLY.format("{$/form/quantity}"), 'which is text, not a number. Write right="{@quantity}".'),
        # Elements below the deepest level.
        (_deep('<ui-text value="{$/order/date}" />', 7), "> ui-column > ui-text is nested 9 levels deep, and 8 is the limit."),
        # What a button sends before the reader has filled it in.
        (
            '<ui-button label="Confirm" action="order.confirm" />',
            """there agreed breaks the action's const rule. When the reader fills the fields in, put them in one """
            '<ui-form action="order.confirm" submit-label="..."> in place of the button.',
        ),
        # Names that must come from the request.
        ('<ui-button label="Go" action="order.close" />', "Use one of: order.confirm, order.open."),
        ('<ui-meta value="Berlin" icon="map-pins" />', "Use map-pin, or leave icon out."),
        (_row('<ui-icon name="{$./icon}" />'), "is an icon's name, never a path. Write a name or leave the ui-icon out."),
        # Slips the XML parser stops at.
        ("<ui-text value={$/order/date} />", "Put double quotes around it."),
        ("<ui-text>Terms & notes</ui-text>", "Write it as &amp;."),
        ('<ui-stat label="Total", value="{$/order/total}" />', "Separate them with a space."),
    ],
)
def test_a_problem_comes_with_what_to_write(body: str, advice: str) -> None:
    [hint] = _hints(body)
    assert advice in hint
    with pytest.raises((ValueError, SyntaxError)):  # Never a hint about something the compiler takes.
        _compile(body)


@pytest.mark.parametrize(
    "body",
    [
        _row('<ui-row gap="xs"><ui-text value="{$./player}" /><ui-text value="{$./minute}" /></ui-row>'),
        QUANTITY + MULTIPLY.format("{@quantity}") + '<ui-text value="{@total}" />',
        '<ui-form action="order.confirm" submit-label="Send">'
        '<ui-checkbox field-id="agreed" value="{$/form/agreed}" label="I agree" /></ui-form>',
        _deep('<ui-text value="{$/order/date}" />', 6),
    ],
)
def test_what_a_hint_asks_for_compiles(body: str) -> None:
    _compile(body)
    assert _hints(body) == []


def test_a_request_without_actions_says_what_to_write_without_one() -> None:
    body = '<ui-form action="order.send"><ui-text value="a" /></ui-form><ui-button label="Go" action="order.send" />'
    form, button = _hints(body, actions=())
    assert form.endswith("There are none, so write its fields without a ui-form.")
    assert button.endswith("There are none, so leave the ui-button out.")


def test_every_problem_is_listed_not_only_the_first() -> None:
    hints = _hints('<ui-title value="{$/data/order/date}" /><ui-text value="{$/nope}" /><ui-icon name="clocks" />')
    assert [hint.split(" ", 1)[0] for hint in hints] == ["<ui-title>", "<ui-text>", "<ui-icon>"]
    many = "".join(f'<ui-text value="{{$/missing{index}}}" />' for index in range(40))
    assert len(_hints(many)) == MAX_REPAIR_HINTS


@pytest.mark.parametrize("scenario", list_widget_scenarios(), ids=lambda scenario: scenario.id)
def test_markup_that_compiles_gets_no_hint(scenario: Any) -> None:
    markup, _, _ = workflow._deterministic_authoring(scenario.request)
    icons = workflow._safe_icon_match(workflow._icon_request_for_surface(scenario.request))[0].allowed_names
    compile_widget(scenario.request, markup, "test", icons)
    actions = scenario.request.allowed_actions
    assert repair_hints(markup, scenario.request.data, actions=actions, icon_names=icons) == []


def test_markup_with_declarations_is_not_read() -> None:
    bomb = '<!DOCTYPE x [<!ENTITY a "aaaa">]><ui-surface><ui-text value="{$/nope}" /></ui-surface>'
    assert repair_hints(bomb, DATA, actions=(), icon_names=ICONS) == []


def test_the_repair_hears_the_hints_and_the_host_does_not(monkeypatch: pytest.MonkeyPatch) -> None:
    prompts: list[str] = []

    class Client:
        def generate_text(self, developer: str, user: str) -> ProviderTextResult:
            prompts.append(user)
            return ProviderTextResult(
                text='<ui-surface><ui-text value="Due {$/order/date}" /><ui-text value="{$/data/tags/0}" /></ui-surface>',
                run=ProviderRunResult(usage=UsageRecord(provider="stub", model="stub")),
            )

    monkeypatch.setattr(workflow, "build_surface_authoring_client", lambda settings: Client())
    settings = InferenceSettings(api_key=SecretStr("test"), base_url="https://example.invalid/v1", model="stub")
    with pytest.raises(ValueError) as failure:
        workflow.create_widget_surface(WidgetSurfaceRequest(question="q", answer="a", data=DATA), settings)

    first, repair = prompts
    assert "## Paths you can bind" in first and "{$/order/date}" in first
    told = repair.split("ERROR:\n", 1)[1].split("\nPREVIOUS RESPONSE:", 1)[0]
    assert told.splitlines()[0] == "Bindings must occupy the entire attribute value."
    assert 'Write value="Due 2 May".' in told and "Write {$/tags/0}" in told
    assert "2 May" not in str(failure.value) and "{$" not in str(failure.value)
