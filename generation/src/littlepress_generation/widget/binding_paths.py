"""The paths one request offers, listed beside its data for the author to copy from.

The component guide says how a binding is written. Models still prefix ``/data``, join levels
with dots, or read a field only some rows carry, because the rule is far from the data and the
material shows the data under a ``data`` key. The list is built from the request itself.
"""

from __future__ import annotations

import re
from typing import Any

from littlepress_generation.lpml import named_tools, pointer_token, source_values

_MAX_VALUES = 120
_MAX_LISTS = 20
_MAX_FIELDS = 40
# A row by row layout is only worth suggesting for a few items.
_MAX_ONE_BY_ONE = 8
_MAX_METRICS = 12
_LONG_TEXT = 300
_RAW_TIME = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}")
_IDENTIFIER = re.compile(r"(?:^|[/_-])id$|I[dD]$")
# An icon is written by name or read through icon-path, so a path to one fits nowhere.
_ICON = re.compile(r"(?:^|[/_-])icon$|Icon$")
_SAMPLE = re.compile(r"[^{}<>&\"*\r\n]{2,24}")
_SAMPLE_NAME = re.compile(r"date|time|until|name|title", re.IGNORECASE)
# A path is listed only when it can stand in an attribute as it is.
_WRITABLE = re.compile(r"[^\s{}<>&\"][^{}<>&\"\r\n\t]*")


def shown_binding(pointer: str) -> str:
    """A pointer as the markup writes it: ``{$/title}``, and ``{$/}`` for the whole data."""
    return "{$" + (pointer or "/") + "}"


def binding_paths_section(data: Any, *, leave_out: str | None = None) -> str:
    """The prompt section, or an empty string when the data has nothing to bind.

    ``leave_out`` is a top-level key the prompt already describes with its own paths.
    """
    named = named_tools(data)
    values: dict[str, list[str]] = {}
    lists: list[str] = []
    complete = True
    fits_metrics = False
    example = ""
    raw_time = ""
    sample: tuple[str, str] | None = None
    for pointer, value in source_values(named):
        top = pointer[1:].split("/", 1)[0]
        if (leave_out is not None and top == pointer_token(leave_out)) or (
            named is not data and pointer == f"/{top}/tool"
        ) or _ICON.search(pointer):
            continue
        if not _WRITABLE.fullmatch(pointer or "/"):
            complete = False
            continue
        if not example or _IDENTIFIER.search(example) and not _IDENTIFIER.search(pointer):
            example = pointer
        if isinstance(value, list):
            if len(lists) == _MAX_LISTS:
                complete = False
                continue
            lists.append(_list_line(pointer, value))
            fits_metrics = fits_metrics or fits_metric_group(value)
        elif sum(map(len, values.values())) == _MAX_VALUES:
            complete = False
        else:
            kind = _kind(value)
            values.setdefault(kind, []).append(shown_binding(pointer))
            if kind == _TIME:
                raw_time = raw_time or str(value)
            if kind == _TEXT and _SAMPLE.fullmatch(str(value)) and not _IDENTIFIER.search(pointer):
                if sample is None or _SAMPLE_NAME.search(pointer) and not _SAMPLE_NAME.search(sample[0]):
                    sample = (pointer, str(value))
    lines = [
        f"- {kind}{f', {readable_time(raw_time)} and never {raw_time}' if kind == _TIME else ''}: {', '.join(values[kind])}"
        for kind in _KINDS
        if kind in values
    ] + lists
    if not lines:
        return ""
    if not fits_metrics:
        lines.append(
            "- No list here has a label and a value in every item, so none fits ui-metric-group: "
            'show single figures as ui-stat elements in a ui-row with wrap="true".'
        )
    dotted = "data" + example.replace("/", ".")
    return (
        "\n\n## Paths you can bind\n\n"
        f"A path starts inside data: {dotted} is {shown_binding(example)}, never "
        f"{shown_binding('/data' + example)}. Levels are separated by a slash, never by a dot. "
        + (
            "Bind only these paths, spelled exactly like this:\n"
            if complete
            else "These are the first paths; the others are spelled the same way:\n"
        )
        + "\n".join(lines)
        + "\n"
        + _no_mixing_rule(sample)
    )


def _no_mixing_rule(sample: tuple[str, str] | None) -> str:
    """The rule models break most, shown with a value of this request."""
    pointer, value = sample or ("/date", "14 June")
    return (
        "Words and a path never share an attribute. A kicker, a caption, a label or a sentence that holds more "
        f'than one bare value is words, so type the values into it: write value="... {value} ...", because '
        f'value="... {shown_binding(pointer)} ..." is refused, and so are two paths in one attribute. A path '
        "stands alone in its attribute, and a ui-stat value is always bound, never typed."
    )


_TEXT = "Text and numbers"
_FLAG = "True or false"
_TIME = "Raw times, to be said in words the way a reader would"
_LONG = "Long text, better summed up in words than bound"
_NOTHING = "No value in this data, so leave it out"
_KINDS = (_TEXT, _FLAG, _TIME, _LONG, _NOTHING)


def is_raw_time(value: Any) -> bool:
    return isinstance(value, str) and _RAW_TIME.match(value) is not None


def readable_time(raw: str) -> str:
    """A raw time the way a reader would say it: ``2026-05-02T09:30:00Z`` is ``2026-05-02 09:30 UTC``."""
    return raw[:16].replace("T", " ") + (" UTC" if raw.endswith("Z") else "")


def _kind(value: Any) -> str:
    if value is None or value == "":
        return _NOTHING
    if isinstance(value, bool):
        return _FLAG
    if is_raw_time(value):
        return _TIME
    if isinstance(value, str) and len(value) > _LONG_TEXT:
        return _LONG
    return _TEXT


def _list_line(pointer: str, items: list[Any]) -> str:
    source = shown_binding(pointer)
    if not items:
        return f"- {source} is an empty list."
    if all(isinstance(item, dict) for item in items):
        return _object_list_line(pointer, items)
    if any(isinstance(item, (dict, list)) for item in items):
        return f"- {source} is a list of {len(items)} mixed items: read one by its number, {shown_binding(f'{pointer}/0')}."
    last = len(items) - 1
    alone = shown_binding(f"{pointer}/0") + (f" to {shown_binding(f'{pointer}/{last}')}" if last else "")
    return (
        f"- {source} is a list of {len(items)} plain values, not objects, so no ui-list: write them out as {alone}. "
        "Whole, it fits only a chart's series-labels."
    )


def _object_list_line(pointer: str, items: list[Any]) -> str:
    rows = [dict(source_values(item)) for item in items]
    fields = [
        field
        for field in dict.fromkeys(field for row in rows for field in row)
        if _WRITABLE.fullmatch(field) and not _ICON.search(field)
    ]
    nested = [field for field in fields if any(isinstance(row.get(field), list) for row in rows)]
    # A row shows no true or false, and a null counts as missing.
    single = [
        field for field in fields if field not in nested and not any(isinstance(row.get(field), bool) for row in rows)
    ]
    times = [field for field in single if any(is_raw_time(row.get(field)) for row in rows)]
    every = [field for field in single if field not in times and all(row.get(field) is not None for row in rows)]
    some = [field for field in single if field not in every + times and any(row.get(field) is not None for row in rows)]
    noun = "object" if len(items) == 1 else "objects"
    line = f"- {shown_binding(pointer)} is a list of {len(items)} {noun}."
    if every:
        line += f" In the row of a ui-list over it: {_row_fields(every)}. One item alone: {shown_binding(f'{pointer}/0{every[0]}')}."
    if some:
        line += f" Not in every item, so not for a row: {_row_fields(some)}."
    if times:
        line += f" A row draws these raw times as they stand: {_row_fields(times)}."
        if len(items) <= _MAX_ONE_BY_ONE:
            line += " To say them in words, write the items one by one without ui-list."
    if nested and len(items) <= _MAX_ONE_BY_ONE:
        line += (
            f" A row cannot show the list inside an item ({_names(nested)}): to show it, write the items one by one "
            f"without ui-list, such as {shown_binding(_first_inside(pointer, rows, nested))}."
        )
    if fits_metric_group(items):
        line += " It fits ui-metric-group."
    return line


def _row_fields(fields: list[str]) -> str:
    return ", ".join("{$." + field + "}" for field in fields[:_MAX_FIELDS])


def _names(fields: list[str]) -> str:
    return ", ".join(field[1:] for field in fields[:_MAX_FIELDS])


def _first_inside(pointer: str, rows: list[dict[str, Any]], nested: list[str]) -> str:
    """The path of the first value inside an item's own list, or of that list when it is empty."""
    for index, row in enumerate(rows):
        for field in nested:
            inside = row.get(field)
            if isinstance(inside, list) and inside:
                below = next((path for path, _ in source_values(inside, lists=True)), "")
                return f"{pointer}/{index}{field}{below}"
    return f"{pointer}/0{nested[0]}"


def fits_metric_group(items: list[Any]) -> bool:
    """Whether a ui-metric-group can draw the list: one to twelve items with a label and a value."""
    return 1 <= len(items) <= _MAX_METRICS and all(
        isinstance(item, dict)
        and all(
            isinstance(item.get(key), (str, int, float)) and not isinstance(item[key], bool) and item[key] != ""
            for key in ("label", "value")
        )
        for item in items
    )


__all__ = ["binding_paths_section", "fits_metric_group", "is_raw_time", "readable_time", "shown_binding"]
