"""A ``ui-list`` row is composed by the model (decided 2026-10-27).

The row is one child laid out once and repeated for every item of ``source``; inside it
``{$./field}`` reads that item's field. It compiles to the list template Foundation and the
three renderers already draw (``ui-foundation/surface/README.md``), so each check
here is about what the authoring compiler adds: which components a row may hold, how a row
binding is checked against every item, and how a button in a row acts on its own item.
"""

from __future__ import annotations

from typing import Any

import pytest

from littlepress_generation.authoring.component_guide import component_tag_reference
from littlepress_generation.lpml import AuthoringCompileError, WidgetLpmlFrontend
from littlepress_generation.lpml.normalize import normalize_authoring_document
from littlepress_generation.surface.validation import validate_a2ui
from littlepress_generation.report.prompts import report_developer_prompt
from littlepress_generation.widget.compiler import compile_widget
from littlepress_generation.widget.models import (
    WidgetActionCapability,
    WidgetSurfaceRequest,
)
from littlepress_generation.widget.prompts import widget_developer_prompt


STAYS = [
    {
        "id": "gion",
        "name": "Gion Machiya",
        "area": "Gion",
        "price": 210,
        "image": "https://littlepress.ai/samples/images/stay-gion.webp",
        "note": "Quiet lane",
        "internal_code": "A-17",
    },
    {
        "id": "station",
        "name": "Station Hotel",
        "area": "Kyoto Station",
        "price": 140,
        "image": "https://littlepress.ai/samples/images/stay-station.webp",
        "internal_code": "B-02",
    },
]


def _action(name: str, *, item: bool = True, risk: str = "low") -> WidgetActionCapability:
    return WidgetActionCapability.model_validate(
        {
            "name": name,
            "label": name,
            "risk": risk,
            "loading_behavior": "component",
            "invokes_model": False,
            "payload_schema": {
                "type": "object",
                "additionalProperties": False,
                "properties": {"id": {"type": "string"}} if item else {},
                **({"required": ["id"]} if item else {}),
            },
            "payload_bindings": {"id": {"source": "item", "path": "/id"}} if item else {},
        }
    )


def _request(data: dict[str, Any] | None = None, actions: list[WidgetActionCapability] | None = None) -> WidgetSurfaceRequest:
    return WidgetSurfaceRequest(
        answer="Two stays fit.",
        question="Which stays fit?",
        data={"stays": STAYS, "currency": "USD"} if data is None else data,
        allowed_actions=actions or [],
    )


def _compile(body: str, **request: Any) -> dict[str, Any]:
    return compile_widget(_request(**request), f"<ui-surface>{body}</ui-surface>", "test")


def _surface(body: str, **request: Any) -> dict[str, Any]:
    surface: dict[str, Any] = _compile(body, **request)["messages"][0]["createSurface"]
    return surface


def _refusal(body: str, **request: Any) -> AuthoringCompileError:
    with pytest.raises(AuthoringCompileError) as caught:
        _compile(body, **request)
    return caught.value


CARD_ROW = (
    '<ui-list source="{$/stays}"><ui-card>'
    '<ui-image source="{$./image}" alt="{$./name}" ratio="wide" />'
    '<ui-row justify="between"><ui-column>'
    '<ui-title role="heading" value="{$./name}" /><ui-meta value="{$./area}" icon="map-pin" />'
    '</ui-column><ui-stat value="{$./price}" label="per night" unit="{$/currency}" /></ui-row>'
    '<ui-button label="View" action="stay.view" />'
    "</ui-card></ui-list>"
)


def test_a_composed_row_compiles_to_one_template_repeated_over_the_items() -> None:
    bundle = _compile(CARD_ROW, actions=[_action("stay.view")])
    surface = bundle["messages"][0]["createSurface"]
    components = {component["id"]: component for component in surface["components"]}
    stack = next(
        component for component in components.values() if isinstance(component.get("children"), dict)
    )
    template = components[stack["children"]["componentId"]]
    assert stack["component"] == "LPStack_Default"
    assert template["component"] == "LPCard_Default"
    # Each row reads its own item; the unit still reads from the top of the data.
    by_kind = {component["component"]: component for component in components.values()}
    assert by_kind["LPImage_Default"]["source"] == {"path": "image"}
    assert by_kind["LPStat_Default"]["value"] == {"path": "price"}
    assert by_kind["LPStat_Default"]["unit"]["path"].startswith("/data/")
    # The button sends the field of its own item.
    assert by_kind["LPButton_Default"]["tapAction"]["event"]["context"]["id"] == {"path": "id"}
    # The runtime data keeps only what the rows read.
    rows = next(value for value in surface["dataModel"]["data"].values() if isinstance(value, list))
    assert rows[0] == {
        "id": "gion",
        "name": "Gion Machiya",
        "area": "Gion",
        "price": 210,
        "image": STAYS[0]["image"],
    }
    report = validate_a2ui(bundle)
    assert (report.status, report.errors, report.warnings) == ("pass", [], [])


@pytest.mark.parametrize(
    ("body", "code", "words"),
    [
        ('<ui-text value="{$./name}" />', "relative_binding_outside_list", "not inside a ui-list row"),
        (
            '<ui-list source="{$/stays}"><ui-text value="{$.nmae}" /></ui-list>',
            "invalid_binding",
            "{$./field}",
        ),
        (
            '<ui-list source="{$/stays}"><ui-text value="{$./../name}" /></ui-list>',
            "invalid_binding_path",
            "cannot walk up",
        ),
        (
            '<ui-list source="{$/stays}"><ui-text value="Stay" /></ui-list>',
            "static_list_row",
            "would look the same",
        ),
        (
            '<ui-list source="{$/stays}"><ui-text value="{$./name}" /><ui-text value="{$./area}" /></ui-list>',
            "invalid_list_row",
            "exactly one child",
        ),
        ('<ui-list source="{$/stays}"></ui-list>', "invalid_list_row", "needs one child"),
        (
            '<ui-list source="{$/stays}"><ui-column><ui-text value="{$./name}" />'
            '<ui-input field-id="note" value="{$/currency}" label="Note" /></ui-column></ui-list>',
            "invalid_list_row",
            "cannot sit in a ui-list row",
        ),
        (
            '<ui-list source="{$/stays}"><ui-column><ui-text value="{$./name}" />'
            '<ui-result-list source="{$/stays}" /></ui-column></ui-list>',
            "invalid_list_row",
            "cannot sit in a ui-list row",
        ),
        (
            '<ui-list source="{$/stays}"><ui-image source="{$./name}" alt="{$./name}" /></ui-list>',
            "unsafe_resource",
            "in every item",
        ),
        (
            '<ui-list source="{$/stays}"><ui-progress value="{$./name}" /></ui-list>',
            "invalid_prop",
            "number in every item",
        ),
    ],
)
def test_a_row_is_refused_only_for_what_it_cannot_draw(body: str, code: str, words: str) -> None:
    refusal = _refusal(body)
    assert refusal.code == code
    assert words in str(refusal)


def test_a_title_in_a_row_does_not_name_the_widget() -> None:
    """The first title-role title gives the surface its name, and a row's title reads from its item."""
    row = '<ui-list source="{$/stays}"><ui-title role="title" value="{$./name}" /></ui-list>'
    assert _compile(f'<ui-column><ui-title role="heading" value="Stays" />{row}</ui-column>')
    named = _compile(f'<ui-column>{row}<ui-title role="title" value="Two stays in Kyoto" /></ui-column>')
    assert "Two stays in Kyoto" in str(named["release_manifest"])


def test_a_field_no_item_carries_names_the_fields_they_do() -> None:
    refusal = _refusal('<ui-list source="{$/stays}"><ui-text value="{$./nmae}" /></ui-list>')
    assert (refusal.code, refusal.path) == ("missing_binding", "/stays/0/nmae")
    assert "area, id, image, internal_code, name, note, price" in str(refusal)


def test_a_component_that_needs_a_field_needs_it_in_every_item() -> None:
    refusal = _refusal(
        '<ui-list source="{$/stays}"><ui-row><ui-text value="{$./name}" />'
        '<ui-image source="{$./image}" alt="{$./note}" /></ui-row></ui-list>'
    )
    assert (refusal.code, refusal.path) == ("missing_binding", "/stays/1/note")
    assert "item 2" in str(refusal)


def test_an_optional_attribute_may_read_a_field_only_some_items_carry() -> None:
    surface = _surface(
        '<ui-list source="{$/stays}"><ui-stat value="{$./price}" label="per night" unit="{$./note}" /></ui-list>'
    )
    stat = next(c for c in surface["components"] if c["component"] == "LPStat_Default")
    assert stat["unit"] == {"path": "note"}


def test_nesting_and_several_buttons_are_advice_not_rules() -> None:
    body = (
        '<ui-list source="{$/stays}"><ui-card><ui-row><ui-column><ui-row>'
        '<ui-text value="{$./name}" /><ui-button label="View" action="stay.view" />'
        '<ui-button label="Save" action="stay.save" /></ui-row></ui-column></ui-row>'
        "<ui-divider /></ui-card></ui-list>"
    )
    surface = _surface(body, actions=[_action("stay.view"), _action("stay.save")])
    assert sum(c["component"] == "LPButton_Default" for c in surface["components"]) == 2


def test_a_button_in_a_row_acts_on_its_own_item() -> None:
    plain = _refusal(
        '<ui-list source="{$/stays}"><ui-row><ui-text value="{$./name}" />'
        '<ui-button label="Map" action="open.map" /></ui-row></ui-list>',
        actions=[_action("open.map", item=False)],
    )
    assert plain.code == "invalid_action_binding"
    assert "outside the list" in str(plain)
    components = _surface(
        '<ui-list source="{$/stays}"><ui-row><ui-text value="{$./name}" />'
        '<ui-button label="Book" action="stay.book" /></ui-row></ui-list>',
        actions=[_action("stay.book", risk="high")],
    )
    button = next(c for c in components["components"] if c["component"] == "LPButton_Default")
    event = button["tapAction"]["event"]
    assert event["name"] == "stay.book"
    assert event["context"]["_littlepress"]["risk"] == "high"


def test_a_card_level_calculation_stays_out_of_a_row() -> None:
    document = WidgetLpmlFrontend().parse(
        '<ui-surface><ui-list source="{$/stays}"><ui-text value="{@total}" /></ui-list></ui-surface>'
    )
    assert document.root.children[0].tag == "ui-list"
    refusal = _refusal('<ui-list source="{$/stays}"><ui-text value="{@total}" /></ui-list>')
    assert refusal.code == "invalid_calculation_reference"


def test_a_row_binding_is_not_read_as_an_unrooted_slip() -> None:
    document = WidgetLpmlFrontend().parse(
        '<ui-surface><ui-list source="{$stays}"><ui-text value="{$./name}" /></ui-list></ui-surface>'
    )
    listing = document.root.children[0]
    assert listing.attributes["source"] == "{$/stays}"
    assert listing.children[0].attributes["value"] == "{$./name}"


def test_rows_are_left_as_written_and_their_buttons_are_not_repeats() -> None:
    body = (
        '<ui-list source="{$/stays}"><ui-card><ui-button label="View" action="stay.view" />'
        '<ui-text value="{$./name}" /></ui-card></ui-list>'
    )
    document = WidgetLpmlFrontend().parse(f"<ui-surface>{body}</ui-surface>")
    normalized, adjustments = normalize_authoring_document(document)
    assert adjustments == [] and normalized is document
    bundle = _compile(body + body, actions=[_action("stay.view")])
    assert "notes" not in bundle["authoring"]


def test_an_empty_source_skips_the_list_like_any_whole_data_block() -> None:
    bundle = _compile(
        '<ui-title value="Stays" />'
        '<ui-list source="{$/stays}"><ui-text value="{$./name}" /></ui-list>',
        data={"stays": []},
    )
    assert [note["code"] for note in bundle["authoring"]["notes"]] == ["empty_data_component_skipped"]


def test_only_the_widget_prompt_offers_composed_rows() -> None:
    assert "- ui-list:" in component_tag_reference(12, 16, list_rows=True)
    assert "ui-list" not in component_tag_reference(12, 16)
    prompt = widget_developer_prompt()
    assert "- ui-list:" in prompt and "{$./field}" in prompt
    assert "ui-list" not in report_developer_prompt()


def test_a_row_button_is_described_by_the_item_name() -> None:
    surface = _surface(
        '<ui-list source="{$/stays}"><ui-card><ui-button label="View" action="stay.view" />'
        '<ui-meta value="{$./area}" /><ui-title role="heading" value="{$./name}" /></ui-card></ui-list>',
        actions=[_action("stay.view")],
    )
    button = next(c for c in surface["components"] if c["component"] == "LPButton_Default")
    # The title names the item even when the button and a detail line come first.
    assert button["accessibility"] == {"description": {"path": "name"}}
    standalone = _surface(
        '<ui-text value="Stays" /><ui-button label="Map" action="open.map" />',
        actions=[_action("open.map", item=False)],
    )
    assert "accessibility" not in next(c for c in standalone["components"] if c["component"] == "LPButton_Default")


def test_side_by_side_rows_are_offered_only_to_a_renderer_that_declares_them() -> None:
    from littlepress_generation.widget.foundation_adapter import (
        SUPPORTED_RENDER_TARGET_CAPABILITIES,
    )
    from littlepress_generation.widget.models import LIST_ROW_THUMBNAIL_CAPABILITY
    from littlepress_generation.widget.prompts import LIST_ROW_THUMBNAIL_RULES

    assert LIST_ROW_THUMBNAIL_CAPABILITY in SUPPORTED_RENDER_TARGET_CAPABILITIES
    plain = _request()
    declared = plain.model_copy(update={"render_capabilities": [LIST_ROW_THUMBNAIL_CAPABILITY]})
    assert LIST_ROW_THUMBNAIL_RULES not in widget_developer_prompt(plain)
    assert LIST_ROW_THUMBNAIL_RULES in widget_developer_prompt(declared)



TAP = ["list-row-tap"]


def _tap_request(**extra: Any) -> dict[str, Any]:
    return {"actions": [_action("stay.view")], **extra}


def _compile_tap(body: str, capabilities: list[str] | None = None, **request: Any) -> dict[str, Any]:
    req = _request(**(request or _tap_request()))
    req = req.model_copy(update={"render_capabilities": TAP if capabilities is None else capabilities})
    return compile_widget(req, f"<ui-surface>{body}</ui-surface>", "test")


def test_a_whole_row_can_be_one_control_for_its_item() -> None:
    for root in ("ui-row", "ui-card"):
        surface = _compile_tap(
            f'<ui-list source="{{$/stays}}" action="stay.view"><{root}><ui-title role="heading" value="{{$./name}}" />'
            f'<ui-stat value="{{$./price}}" label="per night" /></{root}></ui-list>'
        )["messages"][0]["createSurface"]
        components = {c["id"]: c for c in surface["components"]}
        listing = next(c for c in components.values() if isinstance(c.get("children"), dict))
        row = components[listing["children"]["componentId"]]
        assert row["component"] == ("LPStack_Default" if root == "ui-row" else "LPCard_Default")
        event = row["tapAction"]["event"]
        assert event["name"] == "stay.view"
        assert event["context"]["id"] == {"path": "id"}
        assert event["context"]["_littlepress"]["risk"] == "low"


@pytest.mark.parametrize(
    ("body", "capabilities", "actions", "code", "words"),
    [
        ('<ui-list source="{$/stays}" action="stay.view"><ui-row><ui-text value="{$./name}" /></ui-row></ui-list>',
         [], None, "unsupported_capability", "put one ui-button"),
        ('<ui-list source="{$/stays}" action="stay.view"><ui-row><ui-text value="{$./name}" />'
         '<ui-button label="View" action="stay.view" /></ui-row></ui-list>', None, None, "invalid_list_row", "button inside a button"),
        ('<ui-list source="{$/stays}" action="stay.view"><ui-text value="{$./name}" /></ui-list>',
         None, None, "invalid_list_row", "wrap the <ui-text>"),
        ('<ui-list source="{$/stays}" action="open.map"><ui-row><ui-text value="{$./name}" /></ui-row></ui-list>',
         None, [_action("open.map", item=False)], "invalid_action_binding", "A tappable ui-list row"),
    ],
)
def test_a_tappable_row_is_refused_where_it_cannot_be_one_control(
    body: str, capabilities: list[str] | None, actions: list[WidgetActionCapability] | None, code: str, words: str
) -> None:
    with pytest.raises(AuthoringCompileError) as caught:
        _compile_tap(body, capabilities, actions=actions or [_action("stay.view")])
    assert caught.value.code == code
    assert words in str(caught.value)


def test_a_request_without_actions_such_as_a_report_cannot_tap_a_row() -> None:
    with pytest.raises(ValueError, match="not declared in allowed_actions"):
        _compile_tap(
            '<ui-list source="{$/stays}" action="stay.view"><ui-row><ui-text value="{$./name}" /></ui-row></ui-list>',
            actions=[],
        )


def test_whole_row_taps_are_offered_only_to_a_renderer_that_declares_them() -> None:
    from littlepress_generation.widget.foundation_adapter import (
        SUPPORTED_RENDER_TARGET_CAPABILITIES,
    )
    from littlepress_generation.widget.prompts import LIST_ROW_TAP_RULES

    assert "list-row-tap" in SUPPORTED_RENDER_TARGET_CAPABILITIES
    plain = _request()
    assert LIST_ROW_TAP_RULES not in widget_developer_prompt(plain)
    assert LIST_ROW_TAP_RULES in widget_developer_prompt(plain.model_copy(update={"render_capabilities": TAP}))
