"""How <ui-host> reads a literal prop, and what its actions do not satisfy."""

from __future__ import annotations

import pytest

from test_widget_host_components import (
    GOOD,
    HOST,
    _compile,
    _compile_error,
    _host_node,
    _lpml,
    _widget_request,
)


@pytest.mark.parametrize(
    ("target", "expected"),
    [("5", 5), ("1e1", 10), ("9007199254740993", 9007199254740993), ("1E+1", 10)],
)
def test_an_integer_literal_is_read_exactly(target: str, expected: int) -> None:
    attributes = GOOD.replace('target="5"', f'target="{target}"')

    assert _host_node(_compile(_lpml(HOST.format(attributes=attributes))))["props"]["target"] == expected


@pytest.mark.parametrize("target", ["1_000", "١٢٣", "0x10", "NaN", "inf", "1e400", "05", "+5", "5."])
def test_a_number_literal_must_be_a_json_number(target: str) -> None:
    attributes = GOOD.replace('target="5"', f'target="{target}"')

    assert _compile_error(_lpml(HOST.format(attributes=attributes)))[0] == "invalid_prop_value"


def test_a_host_action_does_not_satisfy_a_required_action() -> None:
    request = _widget_request().model_copy(update={"required_actions": ["group_buy.join"]})

    with pytest.raises(ValueError, match="omits required actions: group_buy.join"):
        _compile(_lpml(HOST.format(attributes=GOOD)), request)


@pytest.mark.parametrize(
    ("attribute", "value"),
    [("a11y-label", "Offer for {$/sku/title}"), ("title", "Tea {$/sku/title}"), ("title", "{$/sku/title}{$/sku/id}")],
)
def test_a_ui_host_attribute_cannot_mix_text_and_a_binding(attribute: str, value: str) -> None:
    attributes = f'{GOOD} {attribute}="{value}"' if attribute == "a11y-label" else GOOD.replace(
        'title="{$/sku/title}"', f'title="{value}"'
    )
    if attribute == "a11y-label":
        attributes = attributes.replace(' a11y-label="Group buy"', "")

    code, message = _compile_error(_lpml(HOST.format(attributes=attributes)))

    assert code == "mixed_binding"
    assert f"{attribute} mixes text with a binding" in message
