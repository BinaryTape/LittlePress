"""What <ui-host> accepts as a literal prop, and what its actions do not satisfy."""

from __future__ import annotations

import pytest

from test_widget_host_components import (
    GOOD,
    HOST,
    _compile,
    _compile_error,
    _lpml,
    _widget_request,
)


@pytest.mark.parametrize("target", ["5", "1e1", "9007199254740993", "1_000", "NaN", "five"])
def test_a_number_prop_must_bind_to_the_data(target: str) -> None:
    attributes = GOOD.replace('target="{$/sku/target}"', f'target="{target}"')

    code, message = _compile_error(_lpml(HOST.format(attributes=attributes)))

    assert code == "unbound_numeric_value" and "target is a number" in message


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
