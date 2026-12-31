"""What a repair is told about a refused Widget: each problem in its markup and what to write.

The compiler stops at its first refusal, and its messages name only the rule, because a Host
reads them too, also after a data refresh. A Widget gets one repair, so this module reads the
refused markup again beside the request and lists every problem it knows, with its place and
the markup to write instead. Only the model reads the list, after a prompt that already holds
the data, so a line here may repeat a value.

Each line stands for something the compiler refuses. A rule it does not know is left to the
compiler's own message, which the repair prompt keeps.
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from collections.abc import Collection
from difflib import get_close_matches
from html import escape
from typing import Any

from littlepress_contracts.contracts import UnusablePayloadSchema, validate_payload_instance
from littlepress_generation.lpml import (
    AuthoringLimits,
    BINDING_ATTRIBUTES,
    BINDING_ONLY_ATTRIBUTES,
    MISSING,
    named_tools,
    read_lpml_slips,
    resolve_json_pointer,
    source_values,
)

from .binding_paths import fits_metric_group, is_raw_time, readable_time, shown_binding
from .models import WidgetActionCapability

MAX_REPAIR_HINTS = 10
_MAX_LEVELS = AuthoringLimits().max_depth

#: The source pointer of the ui-list a row belongs to, and that list's items.
_Row = tuple[str, list[Any]]

_BINDING = re.compile(r"\{\$[^{}]*\}")
_FIGURE = re.compile(r"[-+]?\d[\d,]*(?:\.\d+)?")
_MAX_NAMES = 20
_MAX_TYPED = 240

_ACTION_TAGS = frozenset({"ui-button", "ui-result-list", "ui-list", "ui-form"})
_ICON_ATTRIBUTES = ("icon", "leading-icon", "trailing-icon")
#: The attributes that draw one array, and the components that draw nothing else.
_ARRAYS = {
    "ui-metric-group": ("source",),
    "ui-chart": ("source",),
    "ui-timeline": ("source",),
    "ui-result-list": ("source",),
    "ui-list": ("source",),
    "ui-comparison": ("rows", "columns"),
}
#: Besides every ``value``: what each item of a ui-list must carry for its row to be drawn.
_ROW_REQUIRED = frozenset({("ui-chip", "label"), ("ui-stat", "label"), ("ui-image", "source")})
#: Values that must stay bound, so the words around them go somewhere else.
_FIGURES = frozenset({("ui-stat", "value"), ("ui-progress", "value"), ("ui-progress", "total")})


def repair_hints(
    markup: str, data: Any, *, actions: Collection[WidgetActionCapability], icon_names: Collection[str]
) -> list[str]:
    # The parser refuses declarations and entities before it reads any markup; so does this.
    if "<!" in markup or "<?" in markup:
        return []
    try:
        root = ET.fromstring(read_lpml_slips(markup, data).strip())
    except ET.ParseError as error:
        hint = _malformed_hint(markup.strip(), error.position)
        return [hint] if hint else []
    reader = _MarkupReader(named_tools(data), actions, sorted(icon_names))
    reader.levels([root])
    reader.numbers = {
        node.get("value", "").strip(): node.get("name", "").strip()
        for node in root.iter("ui-compute")
        if node.get("function") == "parseInteger"
    }
    reader.visit(root, None)
    return list(dict.fromkeys(reader.hints))[:MAX_REPAIR_HINTS]


class _MarkupReader:
    def __init__(self, data: Any, actions: Collection[WidgetActionCapability], icon_names: list[str]) -> None:
        self.data = data
        self.actions = {action.name: action for action in sorted(actions, key=lambda action: action.name)}
        self.icon_names = icon_names
        #: The calculations that already read a text as a whole number, by the path they read.
        self.numbers: dict[str, str] = {}
        self.hints: list[str] = []

    def levels(self, path: list[ET.Element]) -> bool:
        """Name the first element below the deepest level allowed."""
        if len(path) > _MAX_LEVELS:
            self.hints.append(
                f"{' > '.join(str(element.tag) for element in path)} is nested {len(path)} levels deep, and "
                f"{_MAX_LEVELS} is the limit. Take out a ui-row, ui-column or ui-card around it."
            )
            return True
        return any(self.levels([*path, child]) for child in path[-1])

    def visit(self, element: ET.Element, row: _Row | None, level: int = 1, parent: str = "") -> None:
        tag = str(element.tag)
        for name, raw in element.attrib.items():
            value = raw.strip()
            if not value:
                continue
            if tag != "ui-host" and (name in _ICON_ATTRIBUTES or (tag, name) == ("ui-icon", "name")):
                self.icon(tag, name, value)
            elif name == "action":
                self.action(tag, value)
            elif tag == "ui-compute" and self.text_operand(element, name, value):
                continue
            elif tag in {"ui-host", "ui-compute"} or name in BINDING_ATTRIBUTES.get(tag, ()):
                # The parts of a mixed row value need a ui-row of their own, unless they stand in one.
                self.binding(tag, name, value, row, beside=parent == "ui-row", wrap=level < _MAX_LEVELS)
        if tag in _ARRAYS and tag != "ui-list" and len(element):
            self.hints.append(self.children_hint(tag))
        for name in _ARRAYS.get(tag, ()):
            self.array(tag, name, element.get(name, "").strip())
        if tag == "ui-list":
            source = element.get("source", "").strip()
            items = self.read(source[2:-1]) if _BINDING.fullmatch(source) else MISSING
            if not isinstance(items, list) or not all(isinstance(item, dict) for item in items):
                return  # Without its items, a list says nothing about the row it repeats.
            row = ("" if source == "{$/}" else source[2:-1], items)
        for child in element:
            self.visit(child, row, level + 1, tag)

    # ------------------------------------------------------------------ bindings

    def binding(self, tag: str, name: str, value: str, row: _Row | None, *, beside: bool, wrap: bool) -> None:
        bindings = _BINDING.findall(value)
        if not bindings:
            self.literal(tag, name, value)
            return
        if value != bindings[0]:
            self.hints.append(self.mixed_hint(tag, name, value, bindings, beside=beside, wrap=wrap))
        for binding in dict.fromkeys(bindings):
            pointer = binding[2:-1].strip()
            if pointer.startswith("./"):
                hint = self.row_hint(tag, name, pointer[2:], row)
            elif self.read(pointer) is MISSING:
                hint = f"<{tag}> {name} reads {binding}, which is not in the data. {self.instead(pointer, row)}"
            else:
                continue
            if hint:
                self.hints.append(hint.strip())

    def literal(self, tag: str, name: str, value: str) -> None:
        """Plain text where only a path fits."""
        if value.startswith("{@"):
            return
        if (tag, name) in _FIGURES:
            if (tag, name) == ("ui-progress", "total"):
                return
            held = self.path_holding(value)
            self.hints.append(
                f'<{tag}> {name}="{value}" is typed in, and this figure must be bound. '
                + (
                    f'Write {name}="{shown_binding(held)}".'
                    if held is not None
                    else "The data does not hold it, so say it in a ui-text instead, or leave it out."
                )
            )
        elif name in BINDING_ONLY_ATTRIBUTES.get(tag, ()) and tag != "ui-image":
            pointer = "/" + value.strip("{}$/")
            known = pointer != "/" and self.read(pointer) is not MISSING
            self.hints.append(
                f"<{tag}> {name} takes one whole path. "
                + (
                    f'Write {name}="{shown_binding(pointer)}".'
                    if known
                    else self.lists_that_fit(tag)
                    if tag in _ARRAYS
                    else ""
                )
            )

    def text_operand(self, element: ET.Element, name: str, value: str) -> bool:
        """A calculation that reads a whole number written as text, as every form field holds one."""
        if name in {"name", "function", "currency"} or element.get("function") == "parseInteger":
            return False
        held = self.read(value[2:-1]) if _BINDING.fullmatch(value) else None
        if not isinstance(held, str) or re.fullmatch(r"[-+]?\d+", held) is None:
            return False
        number = self.numbers.get(value)
        said = f'<ui-compute name="{element.get("name", "")}"> {name} reads {value}, which is text, not a number. '
        if number is None:
            number = re.sub(r"\W", "_", value[2:-1].rsplit("/", 1)[-1])
            said += f'Read it first: <ui-compute name="{number}" function="parseInteger" value="{value}" />, then write '
        else:
            said += "Write "
        self.hints.append(said + f'{name}="{{@{number}}}".')
        return True

    def mixed_hint(
        self, tag: str, name: str, value: str, bindings: list[str], *, beside: bool, wrap: bool
    ) -> str:
        said = f'<{tag}> {name}="{value}" puts a path among other text, which is never filled in. '
        if name in BINDING_ONLY_ATTRIBUTES.get(tag, ()) or name == "tone":
            return said + f'Write one path alone: {name}="{bindings[0]}".'
        if (tag, name) in _FIGURES:
            return said + f'Write {name}="{bindings[0]}" and put the words in unit or label.'
        if any(binding.startswith("{$.") for binding in bindings):
            if name != "value":
                return said + f'Write one path alone: {name}="{bindings[0]}".'
            if not beside and not wrap:
                return said + f'Write value="{bindings[0]}" and leave the rest out: there is no level left to nest in.'
            # A row has one value per item, so the words and the paths stand next to each other.
            parts = [part.strip(" \t\r\n·|,;:") for part in re.split(r"(\{\$[^{}]*\})", value)]
            apart = "".join(f'<{tag} value="{escape(part)}" />' for part in parts if part)
            return said + "Write " + (apart if beside else f'<ui-row gap="xs">{apart}</ui-row>')
        typed = value
        for binding in bindings:
            held = self.read(binding[2:-1].strip())
            if isinstance(held, bool) or not isinstance(held, (str, int, float)) or held == "":
                return said + "Type the value into the words, or give the path an element of its own."
            typed = typed.replace(binding, readable_time(str(held)) if is_raw_time(held) else str(held))
        if len(typed) > _MAX_TYPED:
            return said + "Type the value into the words, or give the path an element of its own."
        return said + f'Write {name}="{escape(typed)}".'

    def row_hint(self, tag: str, name: str, field: str, row: _Row | None) -> str:
        if row is None:
            return (
                f"<{tag}> {name} reads {{$./{field}}}, a field of a list item, but stands outside the row of a "
                f"ui-list. Move it into the row, or write a path from the top of the data."
            )
        source, items = row
        found = [_field(item, field) for item in items]
        absent = [index for index, value in enumerate(found) if value is MISSING or value is None]
        if found and len(absent) == len(found):
            carried = sorted({key for item in items for key in item})
            return (
                f"<{tag}> {name} reads {{$./{field}}}, but no item of {shown_binding(source)} has it. "
                f"The items carry: {', '.join(carried[:_MAX_NAMES])}."
            )
        if absent and (name == "value" or (tag, name) in _ROW_REQUIRED):
            return (
                f"<{tag}> {name} reads {{$./{field}}}, but item {absent[0]} of {shown_binding(source)} does not have "
                "it, and a row draws every item the same way. Read a field every item has, or leave this out."
            )
        return ""

    def instead(self, pointer: str, row: _Row | None) -> str:
        """What to write for a path that reads nothing, or an empty string without a clue."""
        unwrapped = re.sub(r"^/(?:data|json)(?=[/.\[])", "", pointer)
        slashed = re.sub(r"/{2,}", "/", re.sub(r"\[(\d+)\]", r"/\1", unwrapped).replace(".", "/"))
        for candidate, reason in (
            (unwrapped, "a path starts inside data"),
            (slashed, "one slash separates each level"),
        ):
            candidate = candidate if candidate.startswith("/") else "/" + candidate
            if candidate != pointer and self.read(candidate) is not MISSING:
                return f"Write {shown_binding(candidate)}: {reason}."
        if row is not None:
            field = _row_field(pointer, row)
            if field is not None:
                return f"In a row of {shown_binding(row[0])} write {{$./{field}}}."
        parent, value, below = self.deepest(pointer)
        if isinstance(value, list):
            return _list_advice(parent, value, below)
        if not isinstance(value, dict):
            return f"{shown_binding(parent)} is a single value, so nothing can be read below it."
        last = pointer.rsplit("/", 1)[-1]
        elsewhere = [found for found, _ in source_values(self.data) if found.rsplit("/", 1)[-1] == last]
        if len(elsewhere) == 1:
            return f"Did you mean {shown_binding(elsewhere[0])}?"
        names = ", ".join(list(value)[:_MAX_NAMES])
        return f"{shown_binding(parent) if parent else 'The data'} has: {names}." if names else ""

    # ------------------------------------------------------ arrays, actions and icons

    def array(self, tag: str, name: str, value: str) -> None:
        """A source that exists and does not hold what its component draws."""
        if not _BINDING.fullmatch(value) or value.startswith("{$."):
            return
        items = self.read(value[2:-1])
        if items is MISSING:
            return
        if not isinstance(items, list):
            said = f"<{tag}> {name} reads {value}, which is not a list."
        elif tag == "ui-metric-group" and items and not all(_is_metric(item) for item in items):
            said = f"<{tag}> {name} reads {value}, whose items do not all carry label and value."
        elif tag in {"ui-list", "ui-result-list"} and not all(isinstance(item, dict) for item in items):
            first = shown_binding(f"{value[2:-1].rstrip('/')}/0")
            self.hints.append(
                f"<{tag}> {name} reads {value}, whose items are plain values, and a row needs objects. "
                f"Write them out without a list instead, starting with {first}."
            )
            return
        else:
            return
        self.hints.append(f"{said} {self.lists_that_fit(tag)}")

    def children_hint(self, tag: str) -> str:
        return (
            f"<{tag}> holds no elements: it draws the "
            + ("arrays in rows and columns. " if tag == "ui-comparison" else "array in source. ")
            + self.lists_that_fit(tag)
        )

    def lists_that_fit(self, tag: str) -> str:
        lists = [(pointer, items) for pointer, items in source_values(self.data) if isinstance(items, list)]
        if tag == "ui-metric-group":
            fitting = [pointer for pointer, items in lists if fits_metric_group(items)]
            if fitting:
                return f'Write source="{shown_binding(fitting[0])}".'
            return (
                "No list here has a label and a value in every item, so write a ui-row with "
                'wrap="true" in its place and put one ui-stat per figure in it.'
            )
        objects = [shown_binding(pointer) for pointer, items in lists if items and isinstance(items[0], dict)]
        if tag == "ui-comparison" and not any(
            items and all(isinstance(item, dict) and "label" in item and "cells" in item for item in items)
            for _, items in lists
        ):
            return "No list here has a label and cells in every item, so write a ui-list in its place" + (
                f", over {' or '.join(objects[:6])}." if objects else "."
            )
        if objects:
            return f"Lists here: {', '.join(objects[:6])}."
        return "There is no list of objects here, so show the values as ui-stat or ui-text elements."

    def action(self, tag: str, value: str) -> None:
        if tag not in _ACTION_TAGS:
            return
        if value in self.actions:
            if tag == "ui-button":
                self.payload(self.actions[value])
            return
        without = {"ui-form": "write its fields without a ui-form", "ui-button": "leave the ui-button out"}
        self.hints.append(
            f'<{tag}> action="{value}" is not one of allowed_actions. '
            + (
                f"Use one of: {', '.join(self.actions)}."
                if self.actions
                else f"There are none, so {without.get(tag, 'leave action out')}."
            )
        )

    def payload(self, action: WidgetActionCapability) -> None:
        """A button sends the data as it stands, so what the reader still has to fill in is refused."""
        payload = {
            field: self.read(binding.path)
            for field, binding in action.payload_bindings.items()
            if binding.source == "data"
        }
        if (
            action.payload_schema is None
            or len(payload) != len(action.payload_bindings)
            or any(value is MISSING for value in payload.values())
        ):
            return
        try:
            issue = validate_payload_instance(action.payload_schema, payload)
        except UnusablePayloadSchema:
            return
        if issue is not None:
            self.hints.append(
                f'<ui-button action="{action.name}"> sends the data as it stands, and there {issue.path[1:] or "it"} '
                f"breaks the action's {issue.rule} rule. When the reader fills the fields in, put them in one "
                f'<ui-form action="{action.name}" submit-label="..."> in place of the button. Otherwise leave it out.'
            )

    def icon(self, tag: str, name: str, value: str) -> None:
        if value in self.icon_names:
            return
        remedy = "leave the ui-icon out" if tag == "ui-icon" else f"leave {name} out"
        if "{$" in value:
            self.hints.append(f"<{tag}> {name} is an icon's name, never a path. Write a name or {remedy}.")
            return
        close = get_close_matches(value, self.icon_names, n=3, cutoff=0.6)
        self.hints.append(
            f'<{tag}> {name}="{value}" is not one of available_icons. '
            + (f"Use {' or '.join(close)}, or {remedy}." if close else f"Use one of them, or {remedy}.")
        )

    # ----------------------------------------------------------------- reading

    def read(self, pointer: str) -> Any:
        try:
            return resolve_json_pointer(self.data, "" if pointer == "/" else pointer)
        except ValueError:
            return MISSING

    def deepest(self, pointer: str) -> tuple[str, Any, str]:
        """The longest part of ``pointer`` that exists, what it reads, and the part below it."""
        tokens = pointer.strip("/").split("/")
        for kept in range(len(tokens) - 1, 0, -1):
            parent = "/" + "/".join(tokens[:kept])
            value = self.read(parent)
            if value is not MISSING:
                return parent, value, "/".join(tokens[kept:])
        return "", self.data, "/".join(tokens)

    def path_holding(self, typed: str) -> str | None:
        """The path of the value a figure was typed from: the same text, or the same number."""
        number = float(typed.replace(",", "")) if _FIGURE.fullmatch(typed) else None
        for pointer, value in source_values(self.data, lists=True):
            if isinstance(value, bool):
                continue
            if value == typed or (number is not None and isinstance(value, (int, float)) and value == number):
                return pointer
        return None


def _is_metric(item: Any) -> bool:
    return isinstance(item, dict) and all(item.get(key) is not None for key in ("label", "value"))


def _field(item: Any, field: str) -> Any:
    try:
        return resolve_json_pointer(item, "/" + field)
    except ValueError:
        return MISSING


def _row_field(pointer: str, row: _Row) -> str | None:
    """The row field an absolute pointer meant, when an item of the list has it."""
    source, items = row
    below = re.sub(r"^(?:\d+/)?", "", pointer[len(source) :].lstrip("/")) if pointer.startswith(source + "/") else ""
    for field in (below, pointer.lstrip("/").removeprefix("./")):
        if field and any(_field(item, field) is not MISSING for item in items):
            return field
    return None


def _list_advice(parent: str, items: list[Any], below: str) -> str:
    if re.match(r"\d+(?:/|$)", below):
        return f"{shown_binding(parent)} has {len(items)} items, counted from 0."
    holder = next((index for index, item in enumerate(items) if _field(item, below) is not MISSING), None)
    if holder is None:
        return f"{shown_binding(parent)} is a list: read one item by its number, such as {shown_binding(f'{parent}/0')}."
    return (
        f"{shown_binding(parent)} is a list: write {{$./{below}}} in the row of a ui-list over it, or read one "
        f"item, such as {shown_binding(f'{parent}/{holder}/{below}')}."
    )


def _malformed_hint(markup: str, position: tuple[int, int]) -> str:
    """The slip at the place the XML parser stopped, or an empty string for any other."""
    line, column = position
    lines = markup.split("\n")
    text = lines[line - 1] if line <= len(lines) else ""
    before, after = text[:column], text[column:]
    place = f"Line {line} has "
    if before.endswith("&"):
        return place + "a bare &. Write it as &amp;."
    if before.rstrip().endswith("="):
        return place + "an attribute value without quotes. Put double quotes around it."
    if after.startswith(","):
        return place + "a comma between attributes. Separate them with a space."
    if after.startswith("<"):
        return place + "a < inside a value. Write it as &lt;."
    if before.endswith('"') and re.match(r"\w", after):
        return place + "a double quote inside a value. Write it as &quot;."
    return ""


__all__ = ["MAX_REPAIR_HINTS", "repair_hints"]
