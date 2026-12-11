"""A standalone button for an action a <ui-host> already draws is removed by the compiler."""

from __future__ import annotations

from copy import deepcopy
from typing import Any

from littlepress_contracts.contracts import ArtifactSource, GenerateRequest
from littlepress_generation.config import InferenceSettings
from littlepress_generation.lpml import WidgetLpmlFrontend
from littlepress_generation.lpml.streaming import iter_snapshots
from littlepress_generation.widget.compiler import compile_widget
from littlepress_generation.widget.data_updates import compile_data_update
from littlepress_generation.widget.foundation_adapter import widget_request_from_generate_request
from littlepress_generation.widget.models import WidgetCompileRequest, WidgetSurfaceRequest
from littlepress_generation.widget.streaming import compile_partial_widget
from littlepress_generation.widget.workflow import compile_widget_surface

from test_widget_host_components import GOOD, HOST, NAME, _generate_request, _widget_request

ACTION = "group_buy.join"
PLACED = HOST.format(attributes=GOOD)
BUTTON = f'<ui-button label="Join group" action="{ACTION}" intent="accent"/>'
MESSAGE = (
    f'Removed <ui-button> for action "{ACTION}": the <ui-host name="{NAME}"> on this surface '
    "already draws it."
)


def _surface(body: str) -> str:
    return f'<ui-surface><ui-column><ui-title value="{{$/sku/title}}"/>{body}</ui-column></ui-surface>'


def _compile(lpml: str, request: WidgetSurfaceRequest | None = None) -> dict[str, Any]:
    return compile_widget(request or _widget_request(), lpml, "test")


def _components(bundle: dict[str, Any]) -> list[dict[str, Any]]:
    components: list[dict[str, Any]] = bundle["messages"][0]["createSurface"]["components"]
    return components


def _names(bundle: dict[str, Any]) -> list[str]:
    return [component["component"] for component in _components(bundle)]


def _buttons(bundle: dict[str, Any]) -> list[str]:
    return [c["tapAction"]["event"]["name"] for c in _components(bundle) if c["component"] == "LPButton_Default"]


def _notes(bundle: dict[str, Any]) -> list[tuple[str, str]]:
    return [(note["code"], note["message"]) for note in bundle.get("authoring", {}).get("notes", [])]


def _children(bundle: dict[str, Any], component_id: str) -> list[str]:
    by_id = {c["id"]: c for c in _components(bundle)}
    return [by_id[child]["component"] for child in by_id[component_id]["children"]]


def test_a_footer_button_for_the_host_action_goes_with_its_row_and_divider() -> None:
    lpml = _surface(f'{PLACED}<ui-divider/><ui-row justify="end">{BUTTON}</ui-row>')

    bundle = _compile(lpml)

    assert _buttons(bundle) == []
    assert _children(bundle, "column_01") == ["LPText_Default", NAME]
    assert _notes(bundle) == [("host_action_button_removed", MESSAGE)]


def test_the_card_passes_publishes_and_the_trace_keeps_the_note() -> None:
    output = compile_widget_surface(
        WidgetCompileRequest(request=_widget_request(), widget_lpml=_surface(f"{PLACED}{BUTTON}")),
        InferenceSettings.model_construct(),
    )

    assert [(n.level, n.code, n.message) for n in output.validation_report.notes] == [
        ("info", "host_action_button_removed", MESSAGE)
    ]
    assert output.validation_report.status == "pass"
    assert output.publish_policy.status == "publishable"
    assert output.trace.metadata["removed_buttons"] == [MESSAGE]


def test_a_required_action_keeps_its_button() -> None:
    request = _widget_request().model_copy(update={"required_actions": [ACTION]})

    bundle = _compile(_surface(f"{PLACED}{BUTTON}"), request)

    assert _buttons(bundle) == [ACTION]
    assert _notes(bundle) == []


def test_a_header_button_before_the_host_goes_too() -> None:
    lpml = (
        '<ui-surface><ui-column><ui-row justify="between" align="start" wrap="true">'
        f'<ui-title value="{{$/sku/title}}"/>{BUTTON}</ui-row>{PLACED}</ui-column></ui-surface>'
    )

    bundle = _compile(lpml)

    assert _buttons(bundle) == []
    assert _children(bundle, "row_02") == ["LPText_Default"]


def test_a_divider_with_content_after_it_stays() -> None:
    bundle = _compile(_surface(f'{PLACED}<ui-divider/>{BUTTON}<ui-text value="Ends Friday."/>'))

    assert _buttons(bundle) == []
    assert _children(bundle, "column_01") == ["LPText_Default", NAME, "LPDivider_Default", "LPText_Default"]


def test_a_divider_the_model_ended_a_container_with_stays() -> None:
    lpml = (
        '<ui-surface><ui-column><ui-text value="Tea set offer."/><ui-divider/></ui-column>'
        f"{PLACED}{BUTTON}</ui-surface>"
    )

    bundle = _compile(lpml)

    assert _buttons(bundle) == []
    assert _children(bundle, "column_01") == ["LPText_Default", "LPDivider_Default"]


def test_a_host_in_a_tab_panel_leaves_the_button_outside() -> None:
    lpml = f'<ui-surface><ui-tabs><ui-tab label="Offer">{PLACED}</ui-tab></ui-tabs>{BUTTON}</ui-surface>'

    bundle = _compile(lpml)

    assert _buttons(bundle) == [ACTION]
    assert _notes(bundle) == []


def test_a_button_in_a_tab_panel_is_never_removed() -> None:
    lpml = f'<ui-surface>{PLACED}<ui-tabs><ui-tab label="Join">{BUTTON}</ui-tab></ui-tabs></ui-surface>'

    assert _buttons(_compile(lpml)) == [ACTION]


def test_a_host_without_that_action_leaves_the_button() -> None:
    without_action = HOST.format(attributes=GOOD.replace(f' action="{ACTION}"', ""))

    bundle = _compile(_surface(f"{without_action}{BUTTON}"))

    assert _buttons(bundle) == [ACTION]


def _two_hosts_request() -> WidgetSurfaceRequest:
    payload = _generate_request().model_dump(mode="json", exclude_none=True)
    allowed = payload["actions"]["allowed"]
    allowed.append({**deepcopy(allowed[0]), "name": "group_buy.share", "label": "Share"})
    declarations = payload["render_target"]["host_components"]
    declarations.append({**deepcopy(declarations[0]), "name": "host:acme.sku-share", "actions": ["group_buy.share"]})
    return widget_request_from_generate_request(GenerateRequest.model_validate(payload))


def test_two_hosts_each_take_their_own_buttons_and_leave_others() -> None:
    share = HOST.format(attributes=GOOD.replace(ACTION, "group_buy.share")).replace(NAME, "host:acme.sku-share")
    lpml = _surface(
        f'{PLACED}{share}<ui-row justify="end">{BUTTON}'
        '<ui-button label="Share" action="group_buy.share"/></ui-row>'
    )

    bundle = _compile(lpml, _two_hosts_request())

    assert _buttons(bundle) == []
    assert [code for code, _ in _notes(bundle)] == ["host_action_button_removed"] * 2


def test_header_and_footer_copies_both_go_with_no_repeated_note() -> None:
    lpml = (
        '<ui-surface><ui-column><ui-row justify="between" align="start" wrap="true">'
        f'<ui-title value="{{$/sku/title}}"/>{BUTTON}</ui-row>{PLACED}{BUTTON}</ui-column></ui-surface>'
    )

    bundle = _compile(lpml)

    assert _buttons(bundle) == []
    assert [code for code, _ in _notes(bundle)] == ["host_action_button_removed"] * 2


def test_a_repeated_button_without_a_host_no_longer_leaves_a_trailing_divider() -> None:
    lpml = (
        '<ui-surface><ui-column><ui-text value="Tea set."/><ui-divider/>'
        f'{BUTTON}</ui-column><ui-text value="Ends Friday."/>{BUTTON}</ui-surface>'
    )

    bundle = _compile(lpml)

    assert _buttons(bundle) == [ACTION]
    assert _children(bundle, "column_01") == ["LPText_Default"]
    assert [code for code, _ in _notes(bundle)] == ["repeated_action_button_removed"]


def test_no_streamed_snapshot_shows_the_button_and_the_host_stays() -> None:
    request = _widget_request()
    lpml = (
        '<ui-surface><ui-column><ui-title value="{$/sku/title}"/></ui-column>'
        f'<ui-column>{PLACED}<ui-row justify="end">{BUTTON}</ui-row>'
        '<ui-text value="Ends Friday."/></ui-column></ui-surface>'
    )
    frontend = WidgetLpmlFrontend()
    seen_host = False

    for snapshot in iter_snapshots(list(lpml)):
        bundle = compile_partial_widget(request, frontend.parse(snapshot), "test", None)
        assert _buttons(bundle) == []
        has_host = NAME in _names(bundle)
        assert has_host or not seen_host
        seen_host = seen_host or has_host

    assert seen_host
    assert _buttons(_compile(lpml, request)) == []


def test_a_card_without_the_button_refreshes() -> None:
    generate = _generate_request()
    bundle = _compile(_surface(f'{PLACED}<ui-row justify="end">{BUTTON}</ui-row>'))
    messages = bundle["messages"]
    data = deepcopy(generate.data)
    data["sku"]["joined"] = 4

    update = compile_data_update(
        generate,
        data,
        projection_plan=bundle["_projection_plan"],
        surface_messages=messages,
        surface_id=messages[0]["createSurface"]["surfaceId"],
        run_id="run",
        update_id="update",
        revision=1,
        source=ArtifactSource(id="test", version="1"),
        catalog_id="https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
        catalog_version="1.0.0",
    )

    assert 4 in update.messages[0]["updateDataModel"]["value"].values()


def _streamed_buttons(lpml: str) -> list[list[str]]:
    request = _widget_request()
    frontend = WidgetLpmlFrontend()
    return [
        _buttons(compile_partial_widget(request, frontend.parse(snapshot), "test", None))
        for snapshot in iter_snapshots(list(lpml))
    ]


def test_a_header_button_streamed_before_the_host_never_shows() -> None:
    lpml = (
        '<ui-surface><ui-column><ui-row justify="between" align="start" wrap="true">'
        f'<ui-title value="{{$/sku/title}}"/>{BUTTON}</ui-row><ui-text value="Ends Friday."/>'
        f"{PLACED}</ui-column></ui-surface>"
    )

    assert all(buttons == [] for buttons in _streamed_buttons(lpml))
    assert _buttons(_compile(lpml)) == []


def test_without_a_host_the_held_button_shows_only_in_the_final_card() -> None:
    lpml = _surface(f'<ui-text value="Ends Friday."/>{BUTTON}')

    assert all(buttons == [] for buttons in _streamed_buttons(lpml))
    assert _buttons(_compile(lpml)) == [ACTION]


def test_a_required_action_streams_its_button() -> None:
    request = _widget_request().model_copy(update={"required_actions": [ACTION]})
    lpml = _surface(f"{BUTTON}{PLACED}")
    frontend = WidgetLpmlFrontend()

    shown = [
        _buttons(compile_partial_widget(request, frontend.parse(snapshot), "test", None))
        for snapshot in iter_snapshots(list(lpml))
    ]

    assert [ACTION] in shown
