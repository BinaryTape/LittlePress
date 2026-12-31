"""Authoring slips whose meaning is clear, read instead of refused.

A model sometimes writes a Widget LPML document a little differently from the format. When
only one reading is possible the document is read that way, so the slip costs no repair:

- Text written inside a text tag is that tag's ``value`` (``label`` for ``ui-chip`` and
  ``ui-button``), unless the attribute is written too: ``<ui-kicker>Not submitted</ui-kicker>``.
- A whole-value binding with a space after ``$`` or without the leading slash reads as the
  pointer it names: ``{$ /title}`` and ``{$fields/0/label}`` read as ``{$/title}`` and
  ``{$/fields/0/label}``. A binding that starts with a dot is left as written: ``{$./name}``
  reads a field of the row in a ``ui-list``, and only the last rule here reads another form.
- A whole attribute value written ``$/path``, without braces, reads as ``{$/path}`` in an
  attribute that takes only a binding (a list's ``source``, a table's ``rows``). In an
  attribute that takes text or a binding (``value``, ``label``, ``unit``), and in a chip's or
  an icon's ``tone``, it is read so only when the path exists in the data; otherwise it stays
  the literal text it is. This scope was set on 2026-10-09. This reading needs the
  data, so it happens at compile time.
- A written-out ``tone`` of ``neutral`` or ``plain``, in any case, reads as ``default``, the
  plain colour. A value from the data is never read this way.
- In a Widget, a path that reads nothing as written and can mean only one that does is read as
  that one (``read_misspelt_paths``): ``{$/data/date}``, because the prompt shows the data under
  ``data``, ``{$/order.date}``, ``{$/items[0]}``, ``{/date}`` without its ``$``, and
  ``{$/player}``, ``{$.player}`` or ``{$/goals/player}`` in the row of a ui-list over ``goals``.

Only XML whitespace (space, tab, carriage return, line feed) is collapsed or trimmed, so the
Python and TypeScript implementations read every character the same way. The TypeScript
parser reads the two vocabularies below from the exported Widget LPML spec.
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from typing import Any

from littlepress_contracts.contracts import AuthoringNode

from .pointers import MISSING, PRIVATE_PREFIX, read_source
from .surface import FoundationCompileError

XML_SPACE = " \t\r\n"

# The attribute that holds a text tag's own text.
TEXT_CONTENT_ATTRIBUTE: dict[str, str] = {
    "ui-title": "value",
    "ui-text": "value",
    "ui-caption": "value",
    "ui-kicker": "value",
    "ui-meta": "value",
    "ui-chip": "label",
    "ui-button": "label",
}

# The attributes that take a binding: text that may be bound, a chip's or an icon's tone, or a
# binding only. Every other attribute is a literal (any other enum, a field name, an action, an
# icon, a tab label), so a bare `$/path` there stays the text it is.
BINDING_ATTRIBUTES: dict[str, frozenset[str]] = {
    "ui-title": frozenset({"value"}),
    "ui-text": frozenset({"value"}),
    "ui-caption": frozenset({"value"}),
    "ui-kicker": frozenset({"value"}),
    "ui-meta": frozenset({"value"}),
    "ui-icon": frozenset({"label", "tone"}),
    "ui-chip": frozenset({"label", "tone"}),
    "ui-image": frozenset({"source", "alt", "caption"}),
    "ui-stat": frozenset({"value", "label", "unit"}),
    "ui-progress": frozenset({"value", "total", "label"}),
    "ui-metric-group": frozenset({"source", "heading", "caption"}),
    "ui-result-list": frozenset({"source"}),
    "ui-list": frozenset({"source"}),
    "ui-timeline": frozenset({"source"}),
    "ui-chart": frozenset({"source", "title", "caption", "summary", "unit", "series-labels"}),
    "ui-comparison": frozenset({"rows", "columns", "caption"}),
    "ui-input": frozenset({"value", "label", "placeholder", "hint", "error"}),
    "ui-textarea": frozenset({"value", "label", "placeholder", "hint", "error"}),
    "ui-select": frozenset({"value", "label", "options", "placeholder"}),
    "ui-checkbox": frozenset({"value", "label"}),
    "ui-radio-group": frozenset({"value", "label", "options"}),
    "ui-checkbox-group": frozenset({"value", "label", "options"}),
    "ui-slider": frozenset({"value", "label"}),
    "ui-form": frozenset({"submit-label", "title"}),
    "ui-button": frozenset({"label"}),
}

# The attributes that take only a binding, never literal text. A bare `$/path` there is read as
# the binding it names whether or not the path exists: a path that does not exist then fails as
# a missing binding, which tells the repair exactly what is wrong.
BINDING_ONLY_ATTRIBUTES: dict[str, frozenset[str]] = {
    "ui-image": frozenset({"source"}),
    "ui-metric-group": frozenset({"source"}),
    "ui-result-list": frozenset({"source"}),
    "ui-list": frozenset({"source"}),
    "ui-timeline": frozenset({"source"}),
    "ui-chart": frozenset({"source"}),
    "ui-comparison": frozenset({"rows", "columns"}),
    "ui-input": frozenset({"value"}),
    "ui-textarea": frozenset({"value"}),
    "ui-select": frozenset({"value", "options"}),
    "ui-checkbox": frozenset({"value"}),
    "ui-radio-group": frozenset({"value", "options"}),
    "ui-checkbox-group": frozenset({"value", "options"}),
    "ui-slider": frozenset({"value"}),
}

# Written-out tone values that read as the plain colour, default. Only chips, icons, kickers
# and cards take a tone, so no list of tags is needed.
TONE_ALIASES: dict[str, str] = {"neutral": "default", "plain": "default"}

_SPACED_BINDING = re.compile(r"\{\$[ \t\r\n]+(/[^}]*)\}")
_UNROOTED_BINDING = re.compile(r"\{\$([^ \t\r\n/}.][^}]*)\}")
_BARE_POINTER = re.compile(r"\$(/[^ \t\r\n]*)")
_BINDING = re.compile(r"\{\$([^{}]*)\}")
_IN_BRACES = re.compile(r"\{(\\?\$)?([^{}]*)\}")

#: The source pointer of the ui-list a row belongs to, and that list's items.
Row = tuple[str, list[dict[str, Any]]]
_FORBIDDEN_XML = re.compile(r"<\s*!\s*(?:doctype|entity)|<\s*\?", re.IGNORECASE)


def read_binding_slip(value: str) -> str:
    """The attribute value with a whole-value binding slip written the standard way."""
    token = value.strip(XML_SPACE)
    for pattern in (_SPACED_BINDING, _UNROOTED_BINDING):
        match = pattern.fullmatch(token)
        if match:
            pointer = match.group(1)
            return "{$" + (pointer if pointer.startswith("/") else "/" + pointer) + "}"
    return value


def read_tone_alias(attribute: str, value: str) -> str:
    """A written-out ``neutral`` or ``plain`` tone as ``default``; any other value as it is."""
    if attribute != "tone":
        return value
    return TONE_ALIASES.get(value.strip(XML_SPACE).lower(), value)


def read_text_content(text: str) -> str:
    """A text tag's own text as its attribute value: XML whitespace runs become one space."""
    return read_binding_slip(re.sub(f"[{XML_SPACE}]+", " ", text).strip(XML_SPACE))


def read_bare_pointer(
    tag: str, attribute: str, value: str, data: Any, *, strict_tools: bool = False
) -> str:
    """``$/path`` as ``{$/path}``: always where only a binding fits, else when the path exists."""
    # Every <ui-host> attribute but its name and action is a prop or its label, so it reads a
    # bare pointer as a binding when the path exists, as catalog text attributes do.
    host_prop = tag == "ui-host" and attribute not in {"name", "action"}
    if not host_prop and attribute not in BINDING_ATTRIBUTES.get(tag, ()):
        return value
    match = _BARE_POINTER.fullmatch(value.strip(XML_SPACE))
    if match is None:
        return value
    found = attribute in BINDING_ONLY_ATTRIBUTES.get(tag, ()) or _source_exists(
        data, match.group(1), strict_tools=strict_tools
    )
    return "{$" + match.group(1) + "}" if found else value


def _source_exists(data: Any, pointer: str, *, strict_tools: bool) -> bool:
    """Whether a bare pointer names a value; a Widget tool position falls back to Report's.

    The fallback keeps ``$/0/result`` as a binding so the Widget compiler can refuse the
    position with a precise tool-source error instead of showing the text.
    """
    try:
        return read_source(data, pointer, strict_tools=strict_tools) is not MISSING
    except FoundationCompileError:
        return strict_tools and _source_exists(data, pointer, strict_tools=False)
    except ValueError:
        return False


def read_bare_pointers(
    root: AuthoringNode, data: Any, *, strict_tools: bool = False
) -> AuthoringNode:
    """This tree with each bare ``$/path`` that exists in ``data`` read as a binding.

    A model sometimes drops the braces of a binding, as in ``source="$/steps"``. Where only a
    binding fits it is always read as one; where text fits too, a pointer that resolves is
    almost always meant as one, and any other value stays the literal text it is, so
    ``value="$/month"`` still shows "$/month" when the data has no ``month``.
    """
    attributes = {
        name: read_bare_pointer(root.tag, name, value, data, strict_tools=strict_tools)
        for name, value in root.attributes.items()
    }
    children = [
        read_bare_pointers(child, data, strict_tools=strict_tools) for child in root.children
    ]
    if attributes == root.attributes and all(
        new is old for new, old in zip(children, root.children, strict=True)
    ):
        return root
    return AuthoringNode(tag=root.tag, attributes=attributes, children=children)


def list_row(source: str, data: Any) -> Row | None:
    """What a row reads in a ui-list with this ``source`` attribute, when its items are objects."""
    match = _BINDING.fullmatch(source.strip(XML_SPACE))
    if match is None:
        return None
    pointer = "" if match.group(1) == "/" else match.group(1)
    items = _source_value(data, pointer)
    if not isinstance(items, list) or not all(isinstance(item, dict) for item in items):
        return None
    return pointer, items


def read_misspelt_path(value: str, data: Any, row: Row | None) -> str:
    """An attribute value with each path in it that reads nothing spelled as the one it means."""

    def spelled(match: re.Match[str]) -> str:
        sign, pointer = match.group(1), match.group(2).strip(XML_SPACE)
        if sign == "$":
            if pointer.startswith("./") or _source_value(data, pointer) is not MISSING:
                return match.group()
        elif not pointer.startswith(("/", ".")):
            return match.group()  # Words in braces, not a path.
        unwrapped = re.sub(r"^/?(?:data|json)(?=[/.\[])", "", pointer)
        levels = re.sub(r"\[(\d+)\]", r"/\1", unwrapped).replace(".", "/")
        paths = ["/" + path.lstrip("/") for path in (pointer, unwrapped, levels)]
        top = [
            "{$" + path + "}"
            for path in paths
            if not path.startswith("/" + PRIVATE_PREFIX) and _source_value(data, path) is not MISSING
        ]
        source, items = row or ("", [])
        fields = [path.removeprefix(source) if path.startswith(source + "/") else path for path in paths]
        own = [
            "{$." + field + "}"
            for field in fields
            if any(_source_value(item, field) not in (MISSING, None) for item in items)
        ]
        # A leading dot names the row before the whole data, any other spelling the other way round.
        meant = own + top if pointer.startswith(".") else top + own
        return meant[0] if meant else match.group()

    return _IN_BRACES.sub(spelled, value) if "{" in value else value


def read_misspelt_paths(root: AuthoringNode, data: Any, row: Row | None = None) -> AuthoringNode:
    """This tree with every misspelt path read as the one it means; no other path changes."""
    attributes = {
        name: read_misspelt_path(value, data, row) for name, value in root.attributes.items()
    }
    if root.tag == "ui-list":
        row = list_row(attributes.get("source", ""), data)
    children = [read_misspelt_paths(child, data, row) for child in root.children]
    if attributes == root.attributes and all(
        new is old for new, old in zip(children, root.children, strict=True)
    ):
        return root
    return AuthoringNode(tag=root.tag, attributes=attributes, children=children)


def _source_value(data: Any, pointer: str) -> Any:
    try:
        return read_source(data, pointer)
    except ValueError:
        return MISSING


def read_lpml_slips(source: str, data: Any) -> str:
    """The markup with its slips read, for a caller that checks the markup itself.

    That is every slip above but the last, a misspelt path, which only a Widget reads.

    An adapter that inspects the raw markup before compiling it, such as a report with its
    own content rules, calls this first, so its checks see what the compiler will compile.
    Tags and attributes outside the format are left alone, and so is text the format does
    not read (in a container, or beside the attribute it would fill): the parser still
    refuses those. Markup that does not parse, or carries declarations or processing
    instructions, comes back unchanged for the caller's own checks to report, and so does
    markup with nothing to read: the caller gets its own string back, byte for byte.
    """
    if _FORBIDDEN_XML.search(source):
        return source
    try:
        root = ET.fromstring(source.strip())
    except ET.ParseError:
        return source
    changed = False
    for element in root.iter():
        if not isinstance(element.tag, str):
            continue
        for name, value in list(element.attrib.items()):
            read = read_bare_pointer(
                element.tag, name, read_tone_alias(name, read_binding_slip(value)), data
            )
            if read != value:
                element.set(name, read)
                changed = True
        target = TEXT_CONTENT_ATTRIBUTE.get(element.tag)
        text = read_text_content(element.text or "")
        if target and text and target not in element.attrib and not len(element):
            element.set(target, read_bare_pointer(element.tag, target, text, data))
            element.text = None
            changed = True
    return ET.tostring(root, encoding="unicode") if changed else source


__all__ = [
    "BINDING_ATTRIBUTES",
    "BINDING_ONLY_ATTRIBUTES",
    "TEXT_CONTENT_ATTRIBUTE",
    "TONE_ALIASES",
    "XML_SPACE",
    "Row",
    "list_row",
    "read_bare_pointer",
    "read_bare_pointers",
    "read_binding_slip",
    "read_lpml_slips",
    "read_misspelt_path",
    "read_misspelt_paths",
    "read_text_content",
    "read_tone_alias",
]
