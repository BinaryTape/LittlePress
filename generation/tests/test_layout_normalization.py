"""Deterministic layout fixes: what moves, what is removed, and what is left alone."""

from __future__ import annotations

from littlepress_generation.lpml import WidgetLpmlFrontend
from littlepress_generation.lpml import normalize_authoring_document


def _tags(source: str) -> tuple[list[str], list[tuple[str, str]]]:
    document, adjustments = normalize_authoring_document(WidgetLpmlFrontend().parse(source))
    column = document.root.children[0]
    return [child.tag for child in column.children], [(a.code, a.path) for a in adjustments]


def test_header_action_and_trailing_footer_are_left_alone() -> None:
    tags, adjustments = _tags(
        """<ui-surface state="success"><ui-column gap="md">
        <ui-row justify="between" align="start" wrap="true">
          <ui-title value="{$/title}" /><ui-button label="Open" action="item.open" intent="ghost" />
        </ui-row>
        <ui-text value="{$/summary}" />
        <ui-divider emphasis="normal" /><ui-button label="Go" action="item.go" intent="ink" />
        <ui-divider emphasis="normal" />
        </ui-column></ui-surface>"""
    )
    assert adjustments == []
    assert tags == ["ui-row", "ui-text", "ui-divider", "ui-button", "ui-divider"]


def test_middle_action_moves_to_the_footer_with_its_divider() -> None:
    tags, adjustments = _tags(
        """<ui-surface state="success"><ui-column gap="md">
        <ui-title value="{$/title}" />
        <ui-divider emphasis="normal" />
        <ui-row justify="end"><ui-button label="Go" action="item.go" intent="ink" /></ui-row>
        <ui-text value="{$/summary}" />
        <ui-caption value="{$/note}" />
        </ui-column></ui-surface>"""
    )
    assert adjustments == [("action_moved_to_footer", "/root/children/0/children/2")]
    assert tags == ["ui-title", "ui-text", "ui-caption", "ui-divider", "ui-row"]


def test_duplicates_are_removed_and_empty_rows_collapse() -> None:
    tags, adjustments = _tags(
        """<ui-surface state="success"><ui-column gap="md">
        <ui-kicker value="{$/status}" tone="default" />
        <ui-row><ui-title value="{$/title}" /><ui-chip label="{$/status}" tone="accent" /></ui-row>
        <ui-row justify="end"><ui-button label="Dup" action="item.open" intent="ink" /></ui-row>
        <ui-result-list source="{$/items}" title-path="title" action="item.open" />
        </ui-column></ui-surface>"""
    )
    assert adjustments == [
        ("duplicate_kicker_removed", "/root/children/0/children/0"),
        ("duplicate_action_button_removed", "/root/children/0/children/2/children/0"),
    ]
    assert tags == ["ui-row", "ui-result-list"]


def test_kicker_with_its_own_value_is_kept() -> None:
    tags, adjustments = _tags(
        """<ui-surface state="success"><ui-column gap="md">
        <ui-kicker value="{$/eyebrow}" tone="default" />
        <ui-title value="{$/title}" />
        </ui-column></ui-surface>"""
    )
    assert adjustments == []
    assert tags == ["ui-kicker", "ui-title"]


def test_normalisation_is_idempotent() -> None:
    source = """<ui-surface state="success"><ui-column gap="md">
        <ui-kicker value="{$/title}" tone="default" />
        <ui-title value="{$/title}" />
        <ui-button label="Go" action="item.go" intent="ink" />
        <ui-text value="{$/summary}" />
        </ui-column></ui-surface>"""
    first, adjustments = normalize_authoring_document(WidgetLpmlFrontend().parse(source))
    assert [a.code for a in adjustments] == ["duplicate_kicker_removed", "action_moved_to_footer"]
    second, again = normalize_authoring_document(first)
    assert again == [] and second is first
