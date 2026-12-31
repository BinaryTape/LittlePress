"""Text written with the data's paths inside it, filled from the data.

``value="Due {$/date} · {$/count} items"`` is how a person writes a caption, and models write it
too. A renderer reads one path per text, so this module fills the text, keeps the result beside
the data under a private name, and binds the component to that. Nothing after this step knows the
difference. The recipe goes into the refresh plan, and refreshed data fills the text again.

Values are written the way a renderer prints them, apart from what a card shows badly or not
at all, also when it stands alone in a text:

- a raw time is ``2026-05-02 09:30 UTC``, or ``2026-05-02`` at midnight;
- a list of plain values is one line, ``new · paid``;
- nothing (null, blank, an empty list) is a dash among other words, and so is a value that some
  items of a ui-list have and this one lacks, also when it stands alone;
- true or false after a colon, as in ``Paid: {$/paid}``, is yes or no, in the languages of
  ``yes_and_no``.

A figure takes a time and that dash, but no words. Sources and colours still bind one whole
path, and so does all of a Report. A text that cannot be filled stays as written, and the
compiler refuses it. Which texts are filled is part of the layout, so a refresh keeps it: a text
that was read as it is when the card was made is read as it is afterwards.
"""

from __future__ import annotations

import re
from collections.abc import Collection, Iterable, Iterator, Sequence
from decimal import Decimal
from typing import Any

from littlepress_contracts.contracts import AuthoringNode, has_text
from littlepress_generation.lpml import (
    BINDING_ATTRIBUTES,
    BINDING_ONLY_ATTRIBUTES,
    MISSING,
    PRIVATE_PREFIX,
    FoundationCompileError,
    Row,
    canonical_pointer,
    is_tool_array,
    list_row,
    read_source,
    resolve_json_pointer,
)

from .models import WidgetActionCapability

_KEY = PRIVATE_PREFIX + "text"

_NOT_TEXT = {
    "ui-chip": {"tone"},
    "ui-icon": {"tone"},
    "ui-stat": {"value"},
    "ui-progress": {"value", "total"},
    "ui-chart": {"series-labels"},
}
#: The attributes a card shows as text.
TEXT_ATTRIBUTES: dict[str, frozenset[str]] = {
    tag: names - BINDING_ONLY_ATTRIBUTES.get(tag, frozenset()) - _NOT_TEXT.get(tag, set())
    for tag, names in BINDING_ATTRIBUTES.items()
}

#: What a row draws for every item, and can draw as a dash. A button or an image needs its name.
_DASHED = frozenset(
    {("ui-chip", "label")}
    | {(tag, "value") for tag in ("ui-title", "ui-text", "ui-caption", "ui-kicker", "ui-meta", "ui-stat")}
)

_BINDING = re.compile(r"(\{\$[^{}]*\})")
_RAW_TIME = re.compile(
    r"(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2})(?:[.,]\d+)?)?(Z|[+-]\d{2}:?\d{2})?"
)
_NOTHING = "—"
_BETWEEN = " · "
_YES_AND_NO = {"en": ("yes", "no"), "zh": ("是", "否")}


def yes_and_no(locale: str) -> tuple[str, str] | None:
    """What true and false are called after a label, or ``None`` in a language not known here."""
    return _YES_AND_NO.get(re.split(r"[-_]", locale, maxsplit=1)[0].lower())


def readable_time(value: Any) -> str | None:
    """A raw time the way a reader would say it, or ``None`` for any other value."""
    match = _RAW_TIME.fullmatch(value) if isinstance(value, str) else None
    if match is None:
        return None
    day, minute, second, zone = match.groups()
    if minute == "00:00" and second in {None, "00"}:
        return str(day)
    return f"{day} {minute}" + (" UTC" if zone == "Z" else "")


def in_words(value: Any) -> str | None:
    """A value as it stands among words, or ``None`` when words cannot hold it."""
    if value is None or value == [] or _is_blank(value):
        return _NOTHING
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        text = format(Decimal(repr(value)), "f")
        return text.rstrip("0").rstrip(".") if "." in text else text
    if isinstance(value, str):
        return readable_time(value) or value
    if isinstance(value, list) and not any(isinstance(item, (dict, list)) for item in value):
        items = [in_words(item) for item in value]
        return None if None in items else _BETWEEN.join(map(str, items))
    return None


class TextReader:
    """Reads the attributes of one markup tree against one request's data.

    ``written`` is every attribute value of the tree with its tag. An action's parameters and a
    Host component's props copy a source whole, so no text is kept inside such a source: the
    copy would carry it to the Host.
    """

    def __init__(
        self,
        data: Any,
        actions: Collection[WidgetActionCapability],
        written: Iterable[tuple[str, str]],
        locale: str,
    ) -> None:
        self.data = data
        self.flags = yes_and_no(locale)
        whole = [(tag, value.strip()) for tag, value in written if _BINDING.fullmatch(value.strip())]
        parameters = [binding for action in actions for binding in action.payload_bindings.values()]
        self.copied = {binding.path for binding in parameters if binding.source == "data"} | {
            _pointer(value) for tag, value in whole if tag == "ui-host"
        }
        self.copied_fields = {binding.path for binding in parameters if binding.source == "item"}
        self.key = _KEY
        names = {name for item in _objects(data) for name in item if name.startswith(_KEY)}
        while any(name.startswith(self.key) for name in names):
            self.key += "_"
        # A pure list of tool calls is read by tool name, so the text can be one more call,
        # unless the card lists the calls themselves. Any other list has no place for it.
        self.keeps_text = "" not in self.copied and (
            isinstance(data, dict)
            or (is_tool_array(data) and not any(_pointer(value) == "" for _, value in whole))
        )
        self.texts: list[list[Any]] = []
        self.row_texts: dict[str, list[list[Any]]] = {}

    @property
    def recipe(self) -> dict[str, Any] | None:
        """What ``fill_text`` needs, as plain JSON, or ``None`` when no text was filled."""
        if not self.texts and not self.row_texts:
            return None
        rows = [{"source": source, "texts": texts} for source, texts in self.row_texts.items()]
        return {"key": self.key, "texts": self.texts, "rows": rows, "flags": list(self.flags or ())}

    def read(self, tag: str, name: str, value: str, row: Row | None) -> str:
        """The attribute as the compiler takes it.

        Text the data can fill comes back as one binding to the filled text. When one path in
        it reads nothing, that binding comes back alone, for the compiler to say so.
        """
        figure = (tag, name) == ("ui-stat", "value")
        if not figure and name not in TEXT_ATTRIBUTES.get(tag, ()):
            return value
        pieces = _BINDING.split(value.strip())
        words, bindings = pieces[::2], pieces[1::2]
        if not bindings or any("{" in word or "}" in word for word in words):
            return value
        if any(_pointer(binding).startswith("/" + PRIVATE_PREFIX) for binding in bindings):
            return value
        alone = len(bindings) == 1 and not any(words)
        if figure and not alone:
            return value
        parts: list[Any] = []
        found: list[Any] = []
        in_row = False
        for word, binding in zip(words, [*bindings, None], strict=True):
            if word:
                parts.append(word)
            if binding is None:
                continue
            pointer = _pointer(binding)
            relative = pointer.startswith("./")
            if relative:
                if row is None:
                    return binding
                in_row = True
                pointer = pointer[1:]
                found = [_read(item, pointer) for item in row[1]]
            else:
                found = [_read(self.data, pointer)]
            held = [item for item in found if item is not MISSING and (item is not None or not relative)]
            if found and not held:
                return binding
            takes_flag = alone or (self.flags is not None and _is_label(word))
            if any(in_words(item) is None and not (takes_flag and isinstance(item, bool)) for item in held):
                return value
            parts.append({"field" if relative else "path": pointer})
        if alone:
            gaps = len(held) < len(found) or None in held
            if gaps and not (in_row and (tag, name) in _DASHED):
                return value  # The compiler has its own rule for a value that is not there.
            if not gaps and not any(
                readable_time(item) or (isinstance(item, list) and not figure) for item in found
            ):
                return value
            if figure:
                parts[0]["figure"] = True
            if in_row and (tag, name) not in _DASHED:
                parts[0]["required"] = True  # A dash would be a button's name.
        if in_row:
            assert row is not None
            if self._is_copied(row[0]):
                return value
            number = _keep(self.row_texts.setdefault(row[0], []), parts)
            return "{$./" + f"{self.key}_{number}" + "}"
        if not self.keeps_text:
            return value
        return "{$/" + f"{self.key}/result/{_keep(self.texts, parts)}" + "}"

    def _is_copied(self, source: str) -> bool:
        """Whether a whole copy of some value would hold the items of this list."""
        return any(
            path == ""
            or f"{source}/".startswith(f"{path}/")
            or (path.startswith(f"{source}/") and path[len(source) + 1 :].isdecimal())
            for path in self.copied
        ) or any(re.search(rf"/\d+{re.escape(field)}(?:/|$)", f"{source}/0") for field in self.copied_fields)


def read_filled_text(
    root: AuthoringNode, data: Any, actions: Collection[WidgetActionCapability], locale: str
) -> tuple[AuthoringNode, dict[str, Any] | None]:
    """The tree with its texts bound to what ``fill_text`` adds, and the recipe for that."""
    written = ((node.tag, value) for node in _walk(root) for value in node.attributes.values())
    reader = TextReader(data, actions, written, locale)

    def read(node: AuthoringNode, row: Row | None) -> AuthoringNode:
        attributes = {
            name: reader.read(node.tag, name, value, row) for name, value in node.attributes.items()
        }
        if node.tag == "ui-list":
            row = list_row(node.attributes.get("source", ""), data)
        children = [read(child, row) for child in node.children]
        if attributes == node.attributes and all(
            new is old for new, old in zip(children, node.children, strict=True)
        ):
            return node
        return AuthoringNode(tag=node.tag, attributes=attributes, children=children)

    return read(root, None), reader.recipe


def fill_text(data: Any, recipe: dict[str, Any] | None) -> Any:
    """``data`` with every text of the recipe in place. The data passed in stays as it is.

    Refreshed data may no longer hold what a text reads. That is refused with the source the
    text names, as for any other binding, and never with a private name.
    """
    if not recipe:
        return data
    key, flags = recipe["key"], recipe["flags"]
    filled = data
    for listed in recipe["rows"]:
        source = listed["source"]
        try:
            place, _ = canonical_pointer(data, source, strict_tools=True)
            items = resolve_json_pointer(data, place)
        except ValueError:
            continue  # The binding of the list itself reports a source that is gone.
        if not isinstance(items, list) or not all(isinstance(item, dict) for item in items):
            continue
        texts = [
            {
                f"{key}_{number}": _line(parts, flags, data, item, f"{source}/{index}", items)
                for number, parts in enumerate(listed["texts"])
            }
            for index, item in enumerate(items)
        ]
        # The items as filled so far: one of them may hold another list with texts of its own.
        rows = [
            {**item, **added}
            for item, added in zip(resolve_json_pointer(filled, place), texts, strict=True)
        ]
        filled = _replaced(filled, place, rows)
    if not recipe["texts"]:
        return filled
    # One path reads the texts in both shapes, because a Host may refresh an object of tool
    # results with the list of their calls, or the other way round.
    lines = {"result": [_line(parts, flags, data) for parts in recipe["texts"]]}
    if is_tool_array(filled):
        return [*filled, {"tool": key, **lines}]
    if not isinstance(filled, dict):
        raise FoundationCompileError("invalid_binding_type", "", "Expected JSON type: object.")
    return {**filled, key: lines}


def is_recipe(value: Any) -> bool:
    """Whether a stored recipe still has the shape ``fill_text`` reads."""

    def part(value: Any) -> bool:
        if not isinstance(value, dict):
            return isinstance(value, str)
        pointers = [value[name] for name in ("path", "field") if name in value]
        return (
            len(pointers) == 1
            and isinstance(pointers[0], str)
            and value.keys() <= {"path", "field", "figure", "required"}
            and all(value.get(mark, True) is True for mark in ("figure", "required"))
        )

    def texts(value: Any) -> bool:
        return isinstance(value, list) and all(
            isinstance(parts, list) and all(map(part, parts)) for parts in value
        )

    return (
        isinstance(value, dict)
        and isinstance(value.get("key"), str)
        and value["key"].startswith(_KEY)
        and value.get("flags") in [[], *map(list, _YES_AND_NO.values())]
        and texts(value.get("texts"))
        and isinstance(value.get("rows"), list)
        and all(
            isinstance(listed, dict)
            and isinstance(listed.get("source"), str)
            and texts(listed.get("texts"))
            for listed in value["rows"]
        )
    )


def _line(
    parts: Sequence[Any],
    flags: Sequence[str],
    data: Any,
    item: Any = None,
    place: str = "",
    items: Sequence[Any] = (),
) -> Any:
    """One text of the recipe: a whole value as it is shown alone, or words around values."""
    alone = len(parts) == 1 and isinstance(parts[0], dict)
    line = word = ""
    for part in parts:
        if isinstance(part, str):
            line += part
            word = part
            continue
        labelled, word = _is_label(word), ""
        if "path" in part:
            pointer = part["path"]
            value = read_source(data, pointer)
            if value is MISSING:
                raise _gone(pointer, "A selected source path is missing.")
        else:
            field = part["field"]
            pointer = place + field
            value = _read(item, field)
            if value is MISSING or value is None:
                if part.get("required") or all(_read(other, field) in (MISSING, None) for other in items):
                    raise _gone(pointer, "A repeated row is missing this required field.")
                line += _NOTHING
                continue
        if alone and (_is_blank(value) or not isinstance(value, (str, list, dict))):
            return value
        if isinstance(value, bool) and labelled and flags:
            line += flags[0] if value else flags[1]
            continue
        text = None if part.get("figure") and not isinstance(value, str) else in_words(value)
        if text is None:
            raise FoundationCompileError(
                "invalid_binding_type", pointer, "Expected JSON type: null or string or number."
            )
        line += text
    return line


def _is_blank(value: Any) -> bool:
    return isinstance(value, str) and not has_text(value)


def _is_label(word: str) -> bool:
    return word.rstrip().endswith((":", "："))


def _gone(pointer: str, message: str) -> FoundationCompileError:
    return FoundationCompileError("missing_binding", pointer, message)


def _pointer(binding: str) -> str:
    pointer = binding[2:-1].strip()
    return "" if pointer == "/" else pointer


def _keep(texts: list[list[Any]], parts: list[Any]) -> int:
    """The number of this text; the same text written twice is filled once."""
    if parts not in texts:
        texts.append(parts)
    return texts.index(parts)


def _read(data: Any, pointer: str) -> Any:
    try:
        return read_source(data, pointer)
    except ValueError:
        return MISSING


def _objects(value: Any) -> Iterator[dict[str, Any]]:
    stack = [value]
    while stack:
        current = stack.pop()
        if isinstance(current, dict):
            yield current
            stack.extend(current.values())
        elif isinstance(current, list):
            stack.extend(current)


def _walk(node: AuthoringNode) -> Iterator[AuthoringNode]:
    yield node
    for child in node.children:
        yield from _walk(child)


def _replaced(container: Any, pointer: str, value: Any) -> Any:
    """A copy of ``container`` with ``value`` at ``pointer``; everything else is shared."""
    if not pointer:
        return value
    raw, slash, rest = pointer[1:].partition("/")
    if isinstance(container, list):
        index = int(raw)
        inner = _replaced(container[index], slash + rest, value)
        return [*container[:index], inner, *container[index + 1 :]]
    token = raw.replace("~1", "/").replace("~0", "~")
    return {**container, token: _replaced(container[token], slash + rest, value)}


__all__ = [
    "TEXT_ATTRIBUTES",
    "TextReader",
    "fill_text",
    "in_words",
    "is_recipe",
    "read_filled_text",
    "readable_time",
    "yes_and_no",
]
