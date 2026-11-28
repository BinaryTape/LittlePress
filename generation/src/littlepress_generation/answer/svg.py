"""Turn an ``<svg>`` written in an LP-MDX answer into a script-block program that draws it.

The answer has no SVG component of its own: an ``svg`` is drawn by the same inline Aegis block as
a ``script-block``. The markup is parsed as XML, never run, and becomes a data tree that a fixed
program hands to ``React.createElement``; nothing from the markup is ever written into program
text except as a JSON literal, so it cannot add code.

``use`` and ``symbol`` are not in the Aegis display's SVG tags, so each ``use`` is replaced by a
copy of what it names (a ``symbol`` becomes a nested ``svg`` with the symbol's ``viewBox``) and
``symbol`` definitions are left out. Event attributes (``on…``), ``class``, ``href`` and
attributes from other namespaces are dropped; a ``style`` string becomes a style object. Every
other tag and attribute goes through as written, and the display itself refuses what it does not
draw.
"""

from __future__ import annotations

import copy
import html
import json
import re
from typing import Any
import xml.etree.ElementTree as ElementTree

SVG_NS = "http://www.w3.org/2000/svg"
XLINK_NS = "http://www.w3.org/1999/xlink"
#: The fallback text of an svg with neither ``aria-label`` nor ``title``.
DEFAULT_FALLBACK = "Image"
#: Elements of one drawing after every ``use`` is expanded: the display's own limit.
MAX_NODES = 4000
MAX_DEPTH = 64
#: How deep one ``use`` may reach through others.
MAX_USE_DEPTH = 8
#: A DTD, entity or other declaration, or a processing instruction: refused. Comments and CDATA
#: sections are taken out before looking, so their contents never count.
_DECLARATION = re.compile(r"<!|<\?(?!xml\s)", re.IGNORECASE)
_COMMENT = re.compile(r"<!--.*?-->", re.DOTALL)
_CDATA = re.compile(r"<!\[CDATA\[(.*?)\]\]>", re.DOTALL)
_TEXT_TAGS = frozenset({"text", "tspan", "title"})
_PROGRAM = """const SVG = {tree};
function draw(node) {{
  return typeof node === "string" ? node : React.createElement(node[0], node[1], ...node[2].map(draw));
}}
function App() {{
  return draw(SVG);
}}
"""


class SvgError(ValueError):
    """The markup cannot become a drawing; ``code`` is ``script_invalid`` or ``script_limit``."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail


Node = list[Any]  # [tag, attributes, children]; a child is a Node or a string


def svg_program(markup: str) -> tuple[str, str]:
    """The program that draws ``markup`` (one ``<svg>`` element) and the drawing's fallback text.

    Raises ``SvgError`` when the markup is not well-formed XML with one ``svg`` at its root, holds
    a DTD or processing instruction, or expands to more than the display draws.
    """

    root = _parse(markup)
    ids = {element.get("id"): element for element in root.iter() if element.get("id")}
    budget = [MAX_NODES]
    tree = _convert(root, ids, budget, depth=0, uses=())
    if tree is None:
        raise SvgError("script_invalid", "root")
    fallback = _fallback_of(root)
    attributes = tree[1]
    if "aria-label" not in attributes and attributes.get("aria-hidden") != "true":
        attributes.setdefault("role", "img")
        attributes["aria-label"] = fallback
    style = attributes.setdefault("style", {})
    style.setdefault("max-width", "100%")
    if "viewBox" in attributes:
        style.setdefault("height", "auto")
    return _PROGRAM.format(tree=json.dumps(tree, ensure_ascii=True, separators=(",", ":"))), fallback


def _parse(markup: str) -> ElementTree.Element:
    """The one ``svg`` element ``markup`` holds, parsed as XML; comments are dropped and CDATA
    sections become text. Raises ``SvgError`` for a declaration, markup that is not well formed,
    or anything but one ``svg`` at the root."""

    if _DECLARATION.search(_CDATA.sub("", _COMMENT.sub("", markup))):
        raise SvgError("script_invalid", "declaration")
    parser = ElementTree.XMLParser()
    try:
        # The wrapper binds `xlink:` for markup that uses it without declaring it.
        parser.feed(f'<lp-svg xmlns:xlink="{XLINK_NS}">')
        parser.feed(markup)
        parser.feed("</lp-svg>")
        wrapper = parser.close()
    except ElementTree.ParseError:
        raise SvgError("script_invalid", "xml") from None
    roots = list(wrapper)
    if len(roots) != 1 or _local(roots[0].tag) != "svg" or (wrapper.text or "").strip() or (roots[0].tail or "").strip():
        raise SvgError("script_invalid", "root")
    root: ElementTree.Element = roots[0]
    return root


def _fallback_of(root: ElementTree.Element) -> str:
    words = root.get("aria-label") or ""
    if not words.strip():
        title = next((element for element in root.iter() if _local(element.tag) == "title"), None)
        words = "".join(title.itertext()) if title is not None else ""
    return " ".join(words.split())[:4096] or DEFAULT_FALLBACK


def _local(tag: Any) -> str | None:
    """An element's name in the SVG namespace (or none), or ``None`` for any other namespace."""

    if not isinstance(tag, str):
        return None  # a comment or processing instruction
    if tag.startswith("{"):
        namespace, _, name = tag[1:].partition("}")
        return name if namespace == SVG_NS else None
    return tag


def _href(element: ElementTree.Element) -> str | None:
    return element.get("href") or element.get(f"{{{XLINK_NS}}}href")


def _attributes(element: ElementTree.Element) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for name, value in element.attrib.items():
        if name.startswith("{") or name.lower().startswith("on") or name in ("class", "href"):
            continue
        out[name] = _style(value) if name == "style" else value
    return out


def _style(value: str) -> dict[str, str]:
    declarations: dict[str, str] = {}
    for part in value.split(";"):
        name, colon, setting = part.partition(":")
        if colon and name.strip() and setting.strip():
            declarations[name.strip().lower()] = setting.strip()
    return declarations


def _convert(element: ElementTree.Element, ids: dict[str | None, ElementTree.Element], budget: list[int], *,
             depth: int, uses: tuple[str, ...]) -> Node | None:
    name = _local(element.tag)
    if name is None or name in ("symbol", "desc", "metadata"):
        # Another namespace; a symbol, drawn only where a `use` names it; or words never drawn.
        return None
    if name == "use":
        return _expand_use(element, ids, budget, depth=depth, uses=uses)
    budget[0] -= 1
    if budget[0] < 0 or depth >= MAX_DEPTH:
        raise SvgError("script_limit", "elements")
    children: list[Any] = []
    _add_text(children, element.text, name)
    for child in element:
        converted = _convert(child, ids, budget, depth=depth + 1, uses=uses)
        if converted is not None:
            children.append(converted)
        _add_text(children, child.tail, name)
    return [name, _attributes(element), children]


def _add_text(children: list[Any], text: str | None, parent: str) -> None:
    if text and (text.strip() or parent in _TEXT_TAGS and children):
        children.append(text)


def _expand_use(element: ElementTree.Element, ids: dict[str | None, ElementTree.Element], budget: list[int], *,
                depth: int, uses: tuple[str, ...]) -> Node | None:
    """What a ``use`` draws: a copy of the element it names, placed where the ``use`` says."""

    href = _href(element) or ""
    target = ids.get(href[1:]) if href.startswith("#") else None
    if target is None or href in uses or len(uses) >= MAX_USE_DEPTH:
        return None  # nothing to draw: a missing target, or a use that reaches itself
    placement = {key: value for key, value in _attributes(element).items() if key not in ("x", "y", "width", "height", "id")}
    x, y = element.get("x", "0"), element.get("y", "0")
    if _local(target.tag) == "symbol":
        # A symbol is drawn as its own viewport, sized by the use.
        viewport = {"x": x, "y": y, "width": element.get("width", "100%"), "height": element.get("height", "100%")}
        for key in ("viewBox", "preserveAspectRatio"):
            value = target.get(key)
            if value is not None:
                viewport[key] = value
        body = ElementTree.Element("g")
        body.extend(list(target))
        body.text = target.text
        converted = _convert(body, ids, budget, depth=depth + 1, uses=(*uses, href))
        return ["svg", {**placement, **viewport}, converted[2] if converted else []]
    clone = copy.copy(target)
    clone.attrib = {key: value for key, value in target.attrib.items() if key != "id"}
    converted = _convert(clone, ids, budget, depth=depth + 1, uses=(*uses, href))
    if converted is None:
        return None
    budget[0] -= 1
    move = f"translate({x} {y})" if (x, y) != ("0", "0") else ""
    transform = " ".join(part for part in (placement.pop("transform", ""), move) if part)
    if transform:
        placement["transform"] = transform
    return ["g", placement, [converted]]


def svg_fallback(markup: str) -> str:
    """The words an svg shows in place of itself, drawn or not: the root's ``aria-label``, else
    the first ``title``, else ``Image``. Markup that does not parse is read loosely, so it has
    them too: comments left out, CDATA sections as their text."""

    try:
        return _fallback_of(_parse(markup))
    except SvgError:
        pass
    # CDATA holds literal text: escaped here so that unescaping below gives it back as written.
    loose = _CDATA.sub(lambda match: html.escape(match.group(1)), _COMMENT.sub("", markup))
    opening = re.match(r"""<svg(?:[^>"']|"[^"]*"|'[^']*')*>?""", loose)
    label = re.search(r"""\baria-label\s*=\s*(["'])(.*?)\1""", opening.group() if opening else "", re.DOTALL)
    words = label.group(2) if label else ""
    if not words.strip():
        title = re.search(r"<title(?:\s[^>]*)?>(.*?)</title\s*>", loose, re.DOTALL)
        words = re.sub(r"<[^>]*>", " ", title.group(1)) if title else ""
    words = " ".join(html.unescape(words).split())
    return words[:4096] or DEFAULT_FALLBACK
