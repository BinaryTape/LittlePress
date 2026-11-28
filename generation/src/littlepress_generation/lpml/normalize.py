"""Deterministic layout fixes applied to a Widget LPML tree before it compiles.

Only changes that need no judgement live here, so they never cost a repair round:

- a standalone action (a ``ui-button``, or a ``ui-row`` made only of buttons) that sits before
  later content moves to the end of its column, card or surface;
- a ``ui-kicker`` that repeats a ``ui-title`` value or a ``ui-chip`` label is removed;
- a standalone ``ui-button`` whose action a ``ui-result-list`` or a ``ui-list`` row already
  carries is removed.

The rows of a ``ui-list`` are left exactly as written: a row is one item's layout, not a part
of the card's reading order.

Recipe choice, component choice and copy stay with the model. Core-owned fixtures in
``tests/fixtures/lpml`` pin the expected adjustments.
"""

from __future__ import annotations

from dataclasses import dataclass

from littlepress_foundation.contracts import AuthoringDocument, AuthoringNode

_FOOTER_CONTAINERS = frozenset({"ui-surface", "ui-column", "ui-card"})
_REMOVABLE_WHEN_EMPTY = frozenset({"ui-row", "ui-column", "ui-card"})


@dataclass(frozen=True)
class LayoutAdjustment:
    """One deterministic change; ``path`` points at the node in the tree it was applied to."""

    code: str
    path: str
    message: str


def normalize_authoring_document(
    document: AuthoringDocument,
) -> tuple[AuthoringDocument, list[LayoutAdjustment]]:
    adjustments: list[LayoutAdjustment] = []
    shown_values: set[str] = set()
    row_actions: set[str] = set()
    _collect(document.root, shown_values, row_actions)
    root = _remove_duplicates(document.root, "/root", shown_values, row_actions, adjustments, True)
    assert root is not None
    root = _move_actions_to_footer(root, "/root", adjustments)
    if not adjustments:
        return document, []
    return AuthoringDocument(format=document.format, root=root), adjustments


def _collect(node: AuthoringNode, shown_values: set[str], row_actions: set[str]) -> None:
    if node.tag in {"ui-form", "ui-tabs"}:
        return
    if node.tag == "ui-list":
        row_actions.update(_row_button_actions(node))
        if node.attributes.get("action"):
            row_actions.add(node.attributes["action"])
        return
    if node.tag == "ui-title" and "value" in node.attributes:
        shown_values.add(node.attributes["value"])
    elif node.tag == "ui-chip" and "label" in node.attributes:
        shown_values.add(node.attributes["label"])
    elif node.tag == "ui-result-list" and node.attributes.get("action"):
        row_actions.add(node.attributes["action"])
    for child in node.children:
        _collect(child, shown_values, row_actions)


def _row_button_actions(node: AuthoringNode) -> set[str]:
    actions = {node.attributes["action"]} if node.tag == "ui-button" and node.attributes.get("action") else set()
    for child in node.children:
        actions |= _row_button_actions(child)
    return actions


def _remove_duplicates(
    node: AuthoringNode,
    path: str,
    shown_values: set[str],
    row_actions: set[str],
    adjustments: list[LayoutAdjustment],
    is_root: bool,
) -> AuthoringNode | None:
    kept: list[AuthoringNode] = []
    for index, child in enumerate(node.children):
        child_path = f"{path}/children/{index}"
        if child.tag in {"ui-form", "ui-tabs", "ui-list"}:
            kept.append(child)
            continue
        if child.tag == "ui-kicker" and child.attributes.get("value") in shown_values:
            value = child.attributes.get("value", "")
            adjustments.append(
                LayoutAdjustment(
                    "duplicate_kicker_removed",
                    child_path,
                    f"Removed ui-kicker {value} because a title or chip already shows it.",
                )
            )
            continue
        if child.tag == "ui-button" and child.attributes.get("action") in row_actions:
            action = child.attributes.get("action", "")
            adjustments.append(
                LayoutAdjustment(
                    "duplicate_action_button_removed",
                    child_path,
                    f"Removed standalone ui-button {action} because a result list already carries it.",
                )
            )
            continue
        replaced = _remove_duplicates(
            child, child_path, shown_values, row_actions, adjustments, False
        )
        if replaced is not None:
            kept.append(replaced)
    if not is_root and node.children and not kept and node.tag in _REMOVABLE_WHEN_EMPTY:
        return None
    if len(kept) == len(node.children) and all(a is b for a, b in zip(kept, node.children)):
        return node
    return AuthoringNode(tag=node.tag, attributes=node.attributes, children=kept)


def _is_action(node: AuthoringNode) -> bool:
    if node.tag == "ui-button":
        return True
    return (
        node.tag == "ui-row"
        and bool(node.children)
        and all(child.tag == "ui-button" for child in node.children)
    )


def _action_names(node: AuthoringNode) -> str:
    if node.tag == "ui-button":
        return node.attributes.get("action", "")
    return ", ".join(child.attributes.get("action", "") for child in node.children)


def _move_actions_to_footer(
    node: AuthoringNode, path: str, adjustments: list[LayoutAdjustment]
) -> AuthoringNode:
    if node.tag in {"ui-form", "ui-tabs", "ui-list"}:
        return node
    children = [
        _move_actions_to_footer(child, f"{path}/children/{index}", adjustments)
        for index, child in enumerate(node.children)
    ]
    if node.tag in _FOOTER_CONTAINERS:
        content = [
            index
            for index, child in enumerate(children)
            if not _is_action(child) and child.tag != "ui-divider"
        ]
        if content:
            last_content = content[-1]
            moving: set[int] = set()
            for index, child in enumerate(children):
                if index < last_content and _is_action(child):
                    moving.add(index)
                    if index > 0 and children[index - 1].tag == "ui-divider":
                        moving.add(index - 1)
            if moving:
                for index in sorted(moving):
                    if _is_action(children[index]):
                        adjustments.append(
                            LayoutAdjustment(
                                "action_moved_to_footer",
                                f"{path}/children/{index}",
                                "Moved standalone action "
                                f"{_action_names(children[index])} after the content it preceded.",
                            )
                        )
                children = [
                    child for index, child in enumerate(children) if index not in moving
                ] + [child for index, child in enumerate(children) if index in moving]
    if all(a is b for a, b in zip(children, node.children)) and len(children) == len(node.children):
        return node
    return AuthoringNode(tag=node.tag, attributes=node.attributes, children=children)


__all__ = ["LayoutAdjustment", "normalize_authoring_document"]
