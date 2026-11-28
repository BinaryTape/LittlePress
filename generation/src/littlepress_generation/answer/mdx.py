"""Compile an LP-MDX answer: Markdown plus LittlePress component tags.

LP-MDX is CommonMark and GFM, as a Markdown answer, plus lowercase component tags written
like JSX: ``<card padding="md"><title>Plan A</title> … </card>``. Only tags and literal
attribute values are read. An attribute is a quoted string or a bare name (``true``); a
``{…}`` expression, ``import`` and ``export`` are never run, and a tag inside a code fence,
inside inline code or after a backslash is ordinary text.

Every tag maps to a component the renderers already draw. A tag that cannot be drawn as
written (an unknown tag or attribute, a value outside its tokens, a button naming an action
the request does not declare, a payload its schema refuses, a data path outside ``/data/`` or
not declared, or an image address the Host did not supply in ``data``) falls back to plain
text: the words inside it stay, the tag does not, and the blocks around it are unaffected. A
tag that is never closed, or closed out of order, is dropped and its content kept where it
stands. An invalid or misplaced ``<follow-up>`` keeps its label as text. Each fallback
adds a diagnostic for the Host, never shown to the reader.

Controls, local actions, ``visible``, charts and downloads read and write the data model below
``/data/``. A path is declared when the request's ``data`` holds it (``/data/plan`` is
``data["plan"]``) or when a control in the answer binds it; every top-level key of ``data``
the answer names is copied into the data model, and nothing else of ``data`` is. A
``<download>`` may save only a path the request's ``exports`` lists or one below it; the
renderers write its file on the device (``download.py``).

``<script-block fallback="…">`` holds a program (JSX for the ``aegis-quickjs-ui`` runtime) and
``<svg>`` a drawing; both are raw text, read verbatim up to their closing tag, never as Markdown
or tags. Each is checked by the Aegis UI checker in a child process (``scripts.py``; an svg
first becomes a program that draws it, ``svg.py``) and drawn as an ``LPAegisBlock_Default``
whose compiled program the artifact's ``scripts`` carry. At most three are drawn per answer; one
that cannot be (refused, timed out, no checker, over a limit) shows its fallback text.

While the answer streams, a component appears only once its closing tag has arrived;
until then nothing of it is shown, and a script block's program is never checked before its
closing tag. Nothing can be used before the answer is done: the renderers ignore every tap and
hold every control and form while ``answerState`` is ``streaming``, so buttons, controls and
forms are sent as written (``disabled`` is the author's value, or ``false``).
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping, Sequence
import bisect
import copy
from dataclasses import dataclass, field, replace
import json
from functools import lru_cache
import math
import re
import textwrap
from typing import Any, TypeGuard

from littlepress_foundation.catalog import base_catalog_manifest, catalog_data_shapes
from littlepress_foundation.contracts import (
    AegisArtifactError,
    AnswerAction,
    AnswerEntity,
    AnswerSource,
    UnusablePayloadSchema,
    validate_payload_instance,
)

from littlepress_generation.json_pointer import MISSING, resolve_pointer
from littlepress_generation.lpml.catalog_controls import normalize_input_bound

from .markdown import (
    _MDX,
    BLOCKQUOTE,
    CODE_BLOCK,
    IMAGE,
    DIVIDER,
    LIST,
    LIST_ITEM,
    MATH,
    MAX_CELL_SPANS,
    MAX_SPANS,
    MAX_TABLE_COLUMNS,
    MAX_TABLE_ROWS,
    RICH_TEXT,
    SENTINEL_CLOSE,
    SENTINEL_OPEN,
    STACK,
    TABLE,
    Compiled,
    InlineTag,
    _Builder,
    link_target,
    plain_text,
)
from .scripts import (
    MAX_COMPILED_BYTES,
    MAX_PROGRAM_BYTES,
    MAX_SCRIPT_BLOCKS,
    CheckSession,
    ScriptChecker,
    artifact_manifest,
    unfenced,
)
from .download import exported, leading_bom, safe_filename, table_shape, unicode_clash
from .host_values import display_text, image_reference, link_reference, nfc_key, stable_id
from .svg import SvgError, svg_fallback, svg_program
from .typeset import MathTypesetter, default_typesetter, math_diagnostic, typeset_formulas

CARD = "LPCard_Default"
GRID = "LPGrid_Default"
FLOW = "LPFlow_Default"
#: The most columns a grid takes, and the most columns or rows one of its cells spans.
MAX_GRID_COLUMNS = 4
MAX_ROW_SPAN = 4
CHIP = "LPChip_Default"
ICON = "LPIcon_Default"
MEDIA_FRAME = "LPMediaFrame_Default"
PAGER = "LPPager_Default"
BUTTON = "LPButton_Default"
INPUT = "LPInputField_Default"
SELECT = "LPSelect_Default"
CHECKBOX = "LPCheckbox_Default"
CHOICE_GROUP = "LPChoiceGroup_Default"
SLIDER = "LPSlider_Default"
FORM = "LPForm_Default"
TABS = "LPTabs_Default"
POPOVER = "LPPopover_Default"
LIST_ROW = "LPListRow_Default"
BAR_CHART = "InsightChart_BarChart"
LINE_CHART = "InsightChart_LineChart"
AREA_CHART = "InsightChart_AreaChart"
PIE_CHART = "InsightChart_PieChart"
SCATTER_CHART = "InsightChart_ScatterChart"
MAP = "LPMap_Default"
AEGIS = "LPAegisBlock_Default"
DOWNLOAD = "LPDownload_Default"
SOURCES_PANEL = "SourcesPanel_Default"
CHART_COMPONENTS = {"bar": BAR_CHART, "line": LINE_CHART, "area": AREA_CHART, "scatter": SCATTER_CHART,
                    "pie": PIE_CHART}
CONTROL_COMPONENTS = frozenset({INPUT, SELECT, CHECKBOX, CHOICE_GROUP, SLIDER})

#: Components an LP-MDX answer may emit besides the Markdown ones.
LPMDX_COMPONENTS = frozenset({CARD, GRID, FLOW, CHIP, ICON, IMAGE, MEDIA_FRAME, PAGER, BUTTON, FORM, TABS,
                              POPOVER, MAP, LIST_ROW, AEGIS, DOWNLOAD, SOURCES_PANEL, *CONTROL_COMPONENTS,
                              *CHART_COMPONENTS.values()})
#: Where an image tag's address and a select's written-out options go in the data model.
IMAGE_DATA_KEY = "answer"
#: Where the Host's ``data`` and the answer's local state live in the data model.
DATA_KEY = "data"
DATA_PREFIX = "/data/"
MAX_DIAGNOSTICS = 32
MAX_TAG_LENGTH = 4000
MAX_HEADER_ROWS = 4
MAX_FOOTER_ROWS = 4
#: How many rows one table cell may span.
MAX_ROW_SPAN = 16
MAX_LIST_ITEMS = 200
MAX_OPTIONS = 50
MAX_SEGMENTS = 12
MAX_POPOVER_LABEL = 120
MAX_POPOVER_CLOSE_LABEL = 80
MAX_MAP_PLACES = 50
MAX_FILE_LIST_ITEMS = 50
FILE_LIST_KIND_ICONS: dict[str, str] = {
    "code": "file-code",
    "doc": "file-text",
    "pdf": "file-text",
    "image": "image",
    "spreadsheet": "file-spreadsheet",
    "archive": "file-archive",
    "folder": "folder",
    "file": "file",
}
MAX_PATH_LENGTH = 512
MAX_COPY_LENGTH = 4096
#: The largest magnitude a scatter value may have. Below it every span, tick and bound the
#: renderers build a scatter's axes from is a finite number: -1e308 and 1e308 are each finite,
#: but the span between them is not.
MAX_SCATTER_MAGNITUDE = 1e300
#: A carousel's items, as ``LPPager_Default`` takes them (as many as ``LPTabs_Default`` has tabs).
MAX_CAROUSEL_ITEMS = 12
MAX_CAROUSEL_LABEL = 200
#: A slider's marks, as ``LPSlider_Default`` takes them.
MAX_SLIDER_MARKS = 20
MAX_MARK_LABEL = 80
#: A download button, as ``LPDownload_Default`` takes it.
MAX_DOWNLOAD_COLUMNS = 50
MAX_COLUMN_NAME = 120
MAX_DOWNLOAD_LABEL = 80
DOWNLOAD_FORMATS = ("csv", "json")

#: What a lenient compile reads at a path it cannot see the value of, for a chart's rows.
ASSUMED = object()

_NAME = re.compile(r"[A-Za-z][A-Za-z0-9-]*")
_ATTR_NAME = re.compile(r"[A-Za-z_:][A-Za-z0-9_:.-]*")
_UNQUOTED = re.compile(r"[^\s\"'=<>`/{}]+")
_FENCE = re.compile(r"[ \t]*(`{3,}|~{3,})")
_BLANK_LINE = re.compile(r"\n[ \t]*\n")
_ESM = re.compile(r"(?:import|export)[ \t]")
_SPACE = " \t\r\n"
_FIELD_ID = re.compile(r"[A-Za-z][A-Za-z0-9_.-]{0,79}")
_FIELD_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,63}")
_NUMBER = re.compile(r"-?(?:0|[1-9][0-9]{0,14})(?:\.[0-9]{1,6})?")

#: Inline tags and the mark each one applies; ``Link`` makes its words a link; ``cite``/``entity`` reference Host data.
MARK_TAGS = {"bold": "bold", "italic": "italic", "underline": "underline",
             "strikethrough": "strikethrough", "code": "code"}
LINK_TAG = "Link"
CITE_TAG = "cite"
ENTITY_TAG = "entity"
INLINE_TAGS = frozenset({*MARK_TAGS, LINK_TAG, CITE_TAG, ENTITY_TAG})
#: Tags whose content is one run of text; any other block tag inside them falls back to text.
TEXT_TAGS = frozenset({"text", "title", "caption", "label"})
#: Controls that bind a value below ``/data/``; binding one declares its path.
CONTROL_TAGS = frozenset({"input", "textarea", "date-picker", "select", "checkbox", "radio-group", "slider",
                          "segmented-control"})
#: Tags read only by their parent: ``option`` in ``select`` / ``segmented-control``, ``radio`` in ``radio-group``.
OPTION_TAGS = {"select": "option", "radio-group": "radio", "segmented-control": "option"}
#: Tags read only by a ``carousel``, each one of its items.
CAROUSEL_ITEMS = frozenset({"carousel-item", "carousel-media-item"})
#: Layout tags whose direct children may be one cell tag: ``grid-item`` in ``grid``, ``flow-item`` in ``flow``.
ITEM_TAGS = {"grid": "grid-item", "flow": "flow-item"}
#: Tags whose content is raw text up to their closing tag: a program, or SVG markup.
RAW_TAGS = frozenset({"script-block", "svg"})
WRITING_BLOCK = "writing-block"
BLOCK_TAGS = frozenset({
    *TEXT_TAGS, "blockquote", "badge", "icon", "box", "row", "col", "divider", "spacer", "card", *ITEM_TAGS, *ITEM_TAGS.values(),
    WRITING_BLOCK,
    "popover", "popover-trigger", "popover-content", "segment",
    "list", "list-item", "file-list", "table", "table-section", "table-row", "table-cell", "image", "image-group", "video", "carousel", *CAROUSEL_ITEMS,
    "button", "follow-up", *CONTROL_TAGS, *OPTION_TAGS.values(), "form", "chart", "pie-chart", "download", "map", *RAW_TAGS,
})
MAX_FOLLOW_UPS = 4
KNOWN_TAGS = INLINE_TAGS | BLOCK_TAGS
#: Block tags that read as part of a sentence when their parent falls back to text.
PHRASE_TAGS = frozenset({"badge", "icon", "button", "download", "image", "table-cell", "popover-trigger",
                         *OPTION_TAGS.values()})
#: Tags drawn as their own component, so ``visible`` may hide them.
_NOT_COMPONENTS = frozenset({"table-section", "table-row", "table-cell", "popover-trigger", "popover-content", "segment",
                             *OPTION_TAGS.values()})
#: Attributes that would make a container tappable: only a repeated list row may be.
TAP_ATTRIBUTES = ("action", "toggle", "set", "copy", "href")
_TAPPABLE_LOOKING = frozenset({"card", "box", "row", "col", WRITING_BLOCK})

# Tuples, in the order the authoring guide lists them.
_SIZES = ("sm", "md", "lg")
_GAPS = ("xs", "sm", "md", "lg")
TONES = ("info", "positive", "success", "warning", "danger")
_TEXT_COLORS = ("default", "muted", "accent", "secondary", *TONES)


@dataclass(frozen=True)
class Attr:
    """One accepted attribute: ``enum`` (one of ``values``), ``bool``, ``text``, ``int``,
    ``number`` or ``raw`` (a bare name or any string, read by the tag itself).

    An attribute that is not ``drawn`` is accepted and ignored with a note: the renderers
    have no property for it yet. So is an ``enum`` value in ``ignored``: it is one of
    ``values``, and the tag is drawn as if the attribute were not written.

    ``alias`` names the attribute of the same tag that says the same (``textAlign`` is
    ``align``): accepted and drawn, but the authoring guide teaches only the one spelling.
    """

    kind: str
    values: tuple[str, ...] = ()
    low: int = 0
    high: int = 0
    drawn: bool = True
    ignored: frozenset[str] = frozenset()
    alias: str = ""


def _enum(*values: str, drawn: bool = True, ignored: Iterable[str] = ()) -> Attr:
    ignored = tuple(ignored)
    return Attr("enum", (*values, *ignored), drawn=drawn, ignored=frozenset(ignored))


_TEXT = Attr("text")
_BOOL = Attr("bool")
_RAW = Attr("raw")
_NUM = Attr("number")
_IGNORED_TEXT = Attr("text", drawn=False)
_ALIGN = _enum("start", "center", "end")
_IMAGE_RATIO = _enum("square", "portrait", "wide", "feature")
_TEXT_LOOK = {"color": Attr("enum", _TEXT_COLORS), "align": _ALIGN,
              "textAlign": Attr("enum", _ALIGN.values, alias="align")}
_STACK_ATTRS = {
    "gap": Attr("enum", _GAPS), "align": _enum("start", "center", "end", "stretch"),
    "justify": _enum("start", "center", "end", "between"), "wrap": _BOOL,
    "padding": _enum("none", "sm", "md", "lg"),
    "background": _enum("none", "surface", "muted", "accent", *TONES),
    "radius": _enum("none", "sm", "md", "lg", "full"),
    "border": _enum("none", "subtle", "strong"),
}
_CONTROL_ATTRS = {"bind": _TEXT, "label": _TEXT, "name": _TEXT, "required": _BOOL, "disabled": _BOOL}
_OPTION_ATTRS = {"options": _TEXT, "placeholder": _TEXT}
_CHART_TEXT = {"title": _TEXT, "caption": _TEXT, "unit": _TEXT, "summary": _TEXT, "data": _TEXT,
               "xAxis": _TEXT, "series": _TEXT, "seriesLabels": _TEXT, "height": _IGNORED_TEXT}
#: Every tag and the attributes it takes. The authoring guide (``guide.py``) is rendered from it.
TAG_ATTRS: dict[str, dict[str, Attr]] = {
    "text": {"size": _enum("xs", "sm", "md", "lg"), **_TEXT_LOOK},
    "title": {"size": _enum("sm", "md", "lg", "xl"), **_TEXT_LOOK},
    "caption": dict(_TEXT_LOOK),
    "label": {**_TEXT_LOOK, "htmlFor": _IGNORED_TEXT},
    **{name: {} for name in MARK_TAGS},
    LINK_TAG: {"url": _TEXT, "href": Attr("text", alias="url"), "title": _IGNORED_TEXT},
    CITE_TAG: {"source": _TEXT},
    ENTITY_TAG: {"id": _TEXT},
    "blockquote": {},
    "badge": {"label": _TEXT, "color": _enum("default", "secondary", "accent", *TONES),
              "variant": _enum("soft", "solid", "outline"), "size": _enum("sm", "md"),
              "pill": Attr("bool", drawn=False)},
    "icon": {"name": _TEXT, "size": Attr("enum", _SIZES), "label": _TEXT,
             "color": _enum("default", "muted", "accent", "secondary", *TONES)},
    "box": {"direction": _enum("row", "column"), **_STACK_ATTRS},
    "row": dict(_STACK_ATTRS),
    "col": dict(_STACK_ATTRS),
    "divider": {"emphasis": _enum("normal", "strong"), "spacing": Attr("enum", _SIZES)},
    # In a row a spacer pushes what is before it and what is after it apart; elsewhere it draws nothing.
    "spacer": {"minSize": Attr("enum", _GAPS)},
    # A tone is a tinted card: the theme's colour for it mixed into the surface, in light and dark.
    "card": {"padding": Attr("enum", _SIZES), "background": _enum("surface", "muted", "accent", *TONES),
             "radius": _enum("none", "sm", "md", "lg", "full"), "variant": _enum("flat", "outline", "elevated")},
    "grid": {"columns": Attr("int", low=1, high=MAX_GRID_COLUMNS), "gap": Attr("enum", _GAPS)},
    "grid-item": {"span": Attr("int", low=1, high=MAX_GRID_COLUMNS), "rowSpan": Attr("int", low=1, high=MAX_ROW_SPAN)},
    "flow": {"columns": Attr("int", low=1, high=MAX_GRID_COLUMNS), "gap": Attr("enum", _GAPS)},
    # A flow item spans one column or all of them: any span over 1 is the whole width.
    "flow-item": {"span": Attr("int", low=1, high=MAX_GRID_COLUMNS),
                  "aspectRatio": _enum("square", "portrait", "wide", "feature")},
    WRITING_BLOCK: {"subject": _TEXT, "variant": _enum("default", "email")},
    "popover": {"placement": _enum("top", "bottom", "start", "end"), "label": _TEXT, "closeLabel": _TEXT},
    "popover-trigger": {},
    "popover-content": {},
    "list": {"ordered": _BOOL, "marker": Attr("enum", ("bullet", "number"), alias="ordered"),
             "start": Attr("int", low=0, high=1_000_000)},
    "list-item": {"checked": _BOOL, "label": _TEXT, "description": _TEXT},
    "file-list": {"data": _TEXT},
    "table": {},
    # A `label` heads the section's rows; `header` and `footer` make all its rows header or footer rows.
    "table-section": {"label": _TEXT, "header": _BOOL, "footer": _BOOL, "rowDivider": Attr("bool", drawn=False)},
    "table-row": {"header": _BOOL, "footer": _BOOL},
    "table-cell": {"colSpan": Attr("int", low=1, high=MAX_TABLE_COLUMNS),
                   "rowSpan": Attr("int", low=1, high=MAX_ROW_SPAN), "header": Attr("bool", drawn=False),
                   "align": _ALIGN},
    # `preview` opens the renderer's own full-screen viewer; `action` sends a Host event instead.
    "image": {"src": _TEXT, "alt": _TEXT, "caption": _TEXT, "ratio": _IMAGE_RATIO,
              "preview": _BOOL, "action": _TEXT, "payload": _TEXT},
    "image-group": {"layout": _enum("carousel", "grid"), "ratio": _IMAGE_RATIO},
    "video": {"data": _TEXT},
    "carousel": {"label": _TEXT, "gap": Attr("enum", _GAPS), "showArrows": _BOOL,
                 "visibleItems": Attr("int", low=1, high=3)},
    "carousel-item": {},
    "carousel-media-item": {"src": _TEXT, "alt": _TEXT, "caption": _TEXT},
    "button": {"action": _TEXT, "payload": _TEXT, "label": _TEXT, "intent": _enum("ink", "accent", "ghost", "danger"),
               "variant": _enum("solid", "soft", "outline", "ghost"), "disabled": _RAW,
               "block": _BOOL, "fullWidth": Attr("bool", alias="block"), "size": Attr("enum", _SIZES),
               "toggle": _TEXT, "set": _TEXT, "value": _RAW, "copy": _TEXT, "href": _TEXT,
               "submit": _BOOL, "type": Attr("enum", ("button", "submit"), alias="submit")},
    "follow-up": {"query": _TEXT},
    "input": {**_CONTROL_ATTRS, "placeholder": _TEXT,
              "inputType": _enum("text", "email", "tel", "url", "number", "password")},
    "textarea": {**_CONTROL_ATTRS, "placeholder": _TEXT, "rows": Attr("int", low=2, high=12)},
    "date-picker": {**_CONTROL_ATTRS, "placeholder": _TEXT, "min": _TEXT, "max": _TEXT},
    "select": {**_CONTROL_ATTRS, **_OPTION_ATTRS},
    "option": {"value": _TEXT, "label": _TEXT, "disabled": _BOOL},
    "checkbox": {**_CONTROL_ATTRS, "lineThrough": _BOOL},
    "radio-group": {**_CONTROL_ATTRS, "options": _TEXT, "direction": _enum("column", "row", drawn=False)},
    "radio": {"value": _TEXT, "label": _TEXT, "disabled": _BOOL},
    "segmented-control": {**_CONTROL_ATTRS, "options": _TEXT, "default": Attr("int", low=0, high=MAX_SEGMENTS - 1)},
    "segment": {"label": _TEXT, "selected": _BOOL},
    # LPSlider has no `required`: a slider always holds a value.
    "slider": {**{k: v for k, v in _CONTROL_ATTRS.items() if k != "required"}, "min": _NUM, "max": _NUM,
               "step": _NUM, "marks": _TEXT},
    "form": {"action": _TEXT, "payload": _TEXT, "submitLabel": _TEXT, "title": _TEXT, "disabled": _BOOL,
             "progress": _BOOL},
    "chart": {**_CHART_TEXT, "type": _enum("bar", "line", "area", "scatter"),
              "layout": _enum("horizontal", "vertical"), "stacked": _BOOL, "xAxisLabel": _TEXT},
    "pie-chart": {**_CHART_TEXT, "donut": _BOOL},
    "download": {"data": _TEXT, "format": _enum(*DOWNLOAD_FORMATS), "filename": _TEXT, "label": _TEXT,
                 "columns": _TEXT},
    "map": {"data": _TEXT, "title": _TEXT, "caption": _TEXT},
    "script-block": {"fallback": _TEXT, "maxHeight": Attr("int", low=120, high=4000),
                     "title": _TEXT, "chrome": _enum("default", "none")},
    # Every attribute of an svg is the drawing's own: it is read with the markup, not here.
    "svg": {},
}
for _name in BLOCK_TAGS - _NOT_COMPONENTS - {"svg", "follow-up"}:
    TAG_ATTRS[_name]["visible"] = _RAW
_CARD_TONES = {"surface": "default", "muted": "tonal", "accent": "accent", "info": "info", "positive": "positive",
               "success": "positive", "warning": "warning", "danger": "danger"}
_CARD_PADDING = {"sm": "compact", "md": "standard", "lg": "spacious"}
_CHIP_TONES = {"default": "default", "secondary": "default", "accent": "accent", "info": "info",
               "positive": "positive", "success": "positive", "warning": "warning", "danger": "danger"}
_ICON_TONES = {**_CHIP_TONES, "muted": "muted", "secondary": "muted"}
_TEXT_TONES = {**_ICON_TONES}
_STACK_BACKGROUNDS = {"success": "positive"}
_BUTTON_VARIANTS = {"solid": "accent", "soft": "ink", "outline": "ink", "ghost": "ghost"}
_INPUT_VALIDATION = {"text": "none", "email": "email", "tel": "phone-e164", "url": "url", "number": "number",
                     "password": "none"}

_REASONS = {
    "unknown_tag": "is not an LP-MDX tag; its text is shown instead",
    "invalid_attribute": "has an attribute that is not supported here or a value outside its tokens; its text is shown instead",
    "expression_attribute": "uses a {…} expression, which LP-MDX never runs; its text is shown instead",
    "ignored_attribute": "has an attribute the renderers do not draw yet; it was ignored",
    "unclosed_tag": "is never closed; the tag is dropped and its content kept",
    "misnested_tag": "is still open when its parent closes; the tag is dropped and its content kept",
    "stray_close_tag": "closes a tag that is not open; it was dropped",
    "truncated_tag": "is cut off before it ends; it was dropped",
    "misplaced_tag": "is not allowed in this place; its text is shown instead",
    "undeclared_action": "names an action the request does not declare; its text is shown instead",
    "invalid_payload": "has a payload its action's payload_schema refuses; its text is shown instead",
    "unsafe_image": "needs an HTTP, HTTPS, or image data URL; its alt text is shown instead",
    "image_source_not_allowed": "refers to an image data path that did not resolve to a string; its alt text is shown instead",
    "too_large": "holds more than its component can; its text is shown instead",
    "invalid_table_span": "has a cell whose rowSpan or colSpan overlaps another cell or runs past its header, section or footer; its text is shown instead",
    "unsupported_syntax": "is an import or export, which LP-MDX does not run; it is shown as text",
    "invalid_path": "names a data path that is not a JSON Pointer below /data/; its text is shown instead",
    "undeclared_path": "names a data path that neither the request's data nor a control in the answer declares; its text is shown instead",
    "unsafe_link": "needs a valid absolute link target; its text is shown instead",
    "tap_not_allowed": "can be tapped only as a repeated list row, which an answer does not have; its text is shown instead",
    "invalid_chart_data": "points at chart data its component cannot draw; its text is shown instead",
    "export_not_allowed": "offers a data path for download that the request's exports do not list; its text is shown instead",
    "invalid_download_data": "points at data that cannot be saved as a CSV or JSON file; its text is shown instead",
    "invalid_map_data": "points at map place data its component cannot draw; its text is shown instead",
    "invalid_file_list_data": "points at file-list data its component cannot draw; its text is shown instead",
    "invalid_follow_up": "needs a nonempty query and plain text; its text is shown without an action",
    "follow_up_limit": f"is past the limit of {MAX_FOLLOW_UPS} suggestions; its label is shown without an action",
    "invalid_video_data": "points at missing or invalid video metadata",
    "conflicting_path": "binds a data path that overlaps a path bound earlier in the answer or runs through a value in data that is not an object; its text is shown instead",
    "script_invalid": "holds a program or drawing the Aegis checker refuses; its fallback text is shown instead",
    "script_timeout": "was not checked in time; its fallback text is shown instead",
    "script_unavailable": "could not be checked because the Aegis checker is not available; its fallback text is shown instead",
    "script_limit": "is over a script-block limit; its fallback text is shown instead",
    "unknown_source": "names a source id the request does not provide; that id is dropped",
    "unknown_entity": "names an entity id the request does not provide; its fallback text is shown instead",
}


@lru_cache(maxsize=1)
def icon_names() -> frozenset[str]:
    """The icon names ``LPIcon_Default`` accepts, from the packaged catalog."""

    for component in base_catalog_manifest().components:
        if component.wire_name == ICON:
            return frozenset(component.props_schema["properties"]["name"]["enum"])
    return frozenset()


# ---------------------------------------------------------------------------------------------
# Scanning: where the tags are.


@dataclass
class Text:
    start: int
    end: int


@dataclass
class Tag:
    kind: str  # "open", "close" or "self" (self-closing)
    name: str
    start: int
    end: int
    attrs: dict[str, str | bool] = field(default_factory=dict)
    #: (code, attribute) for what the scanner already knows is wrong: an expression, a
    #: duplicate or an unquoted value.
    problems: list[tuple[str, str]] = field(default_factory=list)
    line_start: bool = False


_OK, _PARTIAL, _INVALID = "ok", "partial", "invalid"


def _skip_space(text: str, index: int) -> int:
    while index < len(text) and text[index] in _SPACE:
        index += 1
    return index


def _skip_expression(text: str, index: int) -> tuple[str, int]:
    """Past a ``{…}`` expression starting at ``index``, counting nested braces and quotes."""

    depth = 0
    quote = ""
    position = index
    while position < len(text):
        char = text[position]
        if position - index > MAX_TAG_LENGTH:
            return _INVALID, position
        if quote:
            if char == "\\":
                position += 1
            elif char == quote:
                quote = ""
        elif char in "\"'`":
            quote = char
        elif char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return _OK, position + 1
        elif char == "\n" and _BLANK_LINE.match(text, position):
            return _INVALID, position
        position += 1
    return _PARTIAL, position


def parse_tag(text: str, start: int) -> tuple[str, Tag | None]:
    """Read the tag at ``text[start] == "<"``.

    ``partial`` means the text ends before the tag could end, so more text may still make it a
    tag; ``invalid`` means the ``<`` is ordinary text (``a < b``, ``<https://…>``).
    """

    length = len(text)
    position = start + 1
    closing = position < length and text[position] == "/"
    if closing:
        position += 1
    if position >= length:
        return _PARTIAL, None
    name_match = _NAME.match(text, position)
    if name_match is None:
        return _INVALID, None
    name = name_match.group()
    position = name_match.end()
    if position >= length:
        return _PARTIAL, None
    if closing:
        position = _skip_space(text, position)
        if position >= length:
            return _PARTIAL, None
        if text[position] != ">":
            return _INVALID, None
        return _OK, Tag("close", name, start, position + 1)
    tag = Tag("open", name, start, start)
    while True:
        spaced = position
        position = _skip_space(text, position)
        if position - start > MAX_TAG_LENGTH or _BLANK_LINE.search(text, spaced, position):
            return _INVALID, None
        if position >= length:
            return _PARTIAL, None
        char = text[position]
        if char == ">":
            tag.end = position + 1
            return _OK, tag
        if char == "/":
            if position + 1 >= length:
                return _PARTIAL, None
            if text[position + 1] != ">":
                return _INVALID, None
            tag.kind = "self"
            tag.end = position + 2
            return _OK, tag
        if position == spaced:
            # `<a@b.com>`, `<https://…>`: a name runs straight into something a tag cannot hold.
            return _INVALID, None
        if char == "{":
            status, position = _skip_expression(text, position)
            if status != _OK:
                return status, None
            tag.problems.append(("expression_attribute", "{…}"))
            continue
        attr_match = _ATTR_NAME.match(text, position)
        if attr_match is None:
            return _INVALID, None
        attr = attr_match.group()
        position = attr_match.end()
        after = position
        position = _skip_space(text, position)
        if position >= length:
            return _PARTIAL, None
        value: str | bool = True
        if text[position] != "=":
            position = after
        else:
            position = _skip_space(text, position + 1)
            if position >= length:
                return _PARTIAL, None
            quote = text[position]
            if quote in "\"'":
                # A value runs at most to the tag's length limit, so a stray quote costs little.
                limit = start + MAX_TAG_LENGTH
                close = text.find(quote, position + 1, limit)
                if close == -1:
                    if length <= limit and not _BLANK_LINE.search(text, position):
                        return _PARTIAL, None
                    return _INVALID, None
                value = text[position + 1:close]
                if _BLANK_LINE.search(value) or close - start > MAX_TAG_LENGTH:
                    return _INVALID, None
                position = close + 1
            elif quote == "{":
                status, position = _skip_expression(text, position)
                if status != _OK:
                    return status, None
                tag.problems.append(("expression_attribute", attr))
                value = ""
            else:
                unquoted = _UNQUOTED.match(text, position)
                if unquoted is None:
                    return _INVALID, None
                tag.problems.append(("invalid_attribute", attr))
                value = unquoted.group()
                position = unquoted.end()
        if attr in tag.attrs:
            tag.problems.append(("invalid_attribute", attr))
        tag.attrs[attr] = value


@dataclass
class Scan:
    items: list[Text | Tag]
    #: Where an unfinished tag starts at the very end of the text, if one does.
    partial: int | None
    #: Offsets of top-of-line ``import`` / ``export`` statements outside code.
    esm: list[int]
    #: A raw tag (``script-block``, ``svg``) whose closing tag has not arrived, starting at ``partial``.
    raw_unclosed: Tag | None = None


def scan(text: str, *, final: bool = False) -> Scan:
    """Split ``text`` into plain text and tags, skipping code fences, inline code and escapes.

    ``final`` says no more text will come: an svg whose quotes never balance is then read in
    recovery mode (see ``_raw_end``) instead of waiting for more.
    """

    items: list[Text | Tag] = []
    esm: list[int] = []
    length = len(text)
    index = 0
    text_start = 0
    partial: int | None = None
    raw_unclosed: Tag | None = None
    writing: Tag | None = None
    spans = _CodeSpans(text)
    while index < length:
        if index == 0 or text[index - 1] == "\n":
            fence = _FENCE.match(text, index)
            if fence is not None:
                marker = fence.group(1)
                line_end = text.find("\n", fence.end())
                info = text[fence.end():length if line_end == -1 else line_end]
                if not (marker[0] == "`" and "`" in info):
                    index = _fence_end(text, line_end, marker)
                    continue
            if writing is None and _ESM.match(text, index):
                esm.append(index)
        char = text[index]
        if char == "\\":
            index += 2
        elif char == "`":
            index = spans.end(index)
        elif char == "<" and (index + 1 >= length or text[index + 1] == "/" or text[index + 1].isascii()
                              and text[index + 1].isalpha()):
            # A writing block is Markdown. Only its own end tag has meaning here.
            if writing is not None and not text.startswith("</writing-block", index):
                index += 1
                continue
            status, tag = parse_tag(text, index)
            if writing is not None and (tag is None or tag.name != WRITING_BLOCK or tag.kind != "close"):
                index += 1
                continue
            if status == _OK and tag is not None:
                raw = _raw_end(text, tag) if tag.kind == "open" and tag.name in RAW_TAGS else None
                if raw == _PARTIAL and final and tag.name == "svg":
                    raw = _raw_end(text, tag, recover=True)
                    if not isinstance(raw, Tag):
                        raw = _PARTIAL
                if raw == _PARTIAL:
                    # A program or drawing is read only once it is whole: until its closing tag
                    # arrives, it and everything after it are its source.
                    partial = index
                    raw_unclosed = tag
                    break
                if text_start < index:
                    items.append(Text(text_start, index))
                line_begin = text.rfind("\n", 0, index) + 1
                tag.line_start = not text[line_begin:index].strip()
                items.append(tag)
                index = text_start = tag.end
                if tag.name == WRITING_BLOCK:
                    writing = tag if tag.kind == "open" else None
                if isinstance(raw, Tag):
                    if tag.end < raw.start:
                        items.append(Text(tag.end, raw.start))
                    items.append(raw)
                    index = text_start = raw.end
            elif status == _PARTIAL:
                partial = index
                break
            else:
                index += 1
        else:
            index += 1
    if writing is not None and not final:
        # The opening tag is the last item. Keep the preceding answer while the draft arrives.
        items.pop()
        partial = writing.start
    end = length if partial is None else partial
    if text_start < end:
        items.append(Text(text_start, end))
    return Scan(items, partial, esm, raw_unclosed)


_SCRIPT_CLOSE = re.compile(r"</script-block[ \t\r\n]*>")
_XML_NAME = re.compile(r"[A-Za-z_:][A-Za-z0-9_:.-]*")
_CLOSE_END = re.compile(r"[ \t\r\n]*>")


def _raw_end(text: str, tag: Tag, *, recover: bool = False) -> Tag | str:
    """The closing tag of the raw element ``tag`` opens, or ``partial`` while it has not arrived.

    A program is read verbatim up to the first ``</script-block>``: it is JavaScript, whose
    strings and comments only a JavaScript parser could tell apart. An svg is read as XML up to
    the ``</svg>`` that closes it: nested ``<svg>`` elements are counted, and nothing inside a
    comment, a CDATA section, a declaration or a quoted attribute value is taken for a tag.

    Quotes are honoured, so ``data-x="</svg>"`` does not end the drawing, and while the answer
    streams this strict reading alone decides. When the answer is done and quotes still never
    balanced (an attribute missing its closing quote), the caller reads the drawing again in
    ``recover`` mode, where a quote still open at a ``<`` is broken: XML allows no ``<`` in a
    value, so the tag ends there. The final compile is the same however the text arrived.
    """

    if tag.name == "script-block":
        match = _SCRIPT_CLOSE.search(text, tag.end)
        return _PARTIAL if match is None else Tag("close", tag.name, match.start(), match.end())
    depth = 1
    position = tag.end
    while True:
        start = text.find("<", position)
        if start == -1:
            return _PARTIAL
        if text.startswith("<!--", start):
            end = text.find("-->", start + 4)
            if end == -1:
                return _PARTIAL
            position = end + 3
        elif text.startswith("<![CDATA[", start):
            end = text.find("]]>", start + 9)
            if end == -1:
                return _PARTIAL
            position = end + 3
        elif text.startswith(("<!", "<?"), start):
            # A declaration or processing instruction (refused when the svg is read).
            end = _markup_end(text, start + 2, recover=recover)
            if end == -1:
                return _PARTIAL
            position = end
        elif text.startswith("</", start):
            name = _XML_NAME.match(text, start + 2)
            if name is None:
                position = start + 2
                continue
            close = _CLOSE_END.match(text, name.end())
            if close is None:
                if not text[name.end():].strip():
                    return _PARTIAL
                position = name.end()
                continue
            if name.group() == "svg":
                depth -= 1
                if depth == 0:
                    return Tag("close", tag.name, start, close.end())
            position = close.end()
        else:
            name = _XML_NAME.match(text, start + 1)
            if name is None:
                position = start + 1  # a lone `<` in text
                continue
            end = _markup_end(text, name.end(), recover=recover)
            if end == -1:
                return _PARTIAL
            # A tag cut short by a broken quote (it ends at a `<`) opens nothing it could close.
            if name.group() == "svg" and text[end - 1] == ">" and text[end - 2] != "/":
                depth += 1
            position = end


def _markup_end(text: str, position: int, *, recover: bool = False) -> int:
    """Just past the ``>`` that ends a tag or declaration, outside quoted values; -1 if not yet.

    In ``recover`` mode a quote still open at a ``<`` was never closed (XML allows no ``<`` in a
    value): the tag ends just before that ``<``, which is read as the next tag.
    """

    quote = ""
    while position < len(text):
        char = text[position]
        if quote:
            if char == quote:
                quote = ""
            elif recover and char == "<":
                return position
        elif char in "\"'":
            quote = char
        elif char == ">":
            return position + 1
        position += 1
    return -1


def _fence_end(text: str, line_end: int, marker: str) -> int:
    """Where a fenced code block that opens on the line ending at ``line_end`` ends."""

    if line_end == -1:
        return len(text)
    closing = re.compile(rf"[ \t]*{re.escape(marker[0])}{{{len(marker)},}}[ \t]*(?:\n|$)")
    position = line_end + 1
    while position < len(text):
        match = closing.match(text, position)
        if match is not None:
            return match.end()
        next_line = text.find("\n", position)
        position = len(text) if next_line == -1 else next_line + 1
    return len(text)


class _CodeSpans:
    """Finds where inline code spans end, in linear time over a whole answer.

    A span closes at the next run of exactly as many backticks within its paragraph. Once a
    search for ``n`` backticks fails up to a paragraph's end, every later run of ``n`` in that
    paragraph fails too, so the answer is remembered instead of searched again.
    """

    def __init__(self, text: str) -> None:
        self.text = text
        self.blanks = [match.start() for match in _BLANK_LINE.finditer(text)]
        self.failed: dict[int, int] = {}

    def end(self, start: int) -> int:
        """Past the code span opening at ``start``, or past its backticks when it never closes."""

        text = self.text
        run_end = start
        while run_end < len(text) and text[run_end] == "`":
            run_end += 1
        size = run_end - start
        index = bisect.bisect_left(self.blanks, run_end)
        limit = self.blanks[index] if index < len(self.blanks) else len(text)
        if self.failed.get(size) == limit:
            return run_end
        position = run_end
        while True:
            found = text.find("`", position, limit)
            if found == -1:
                self.failed[size] = limit
                return run_end
            end = found
            while end < len(text) and text[end] == "`":
                end += 1
            if end - found == size:
                return end
            position = end


# ---------------------------------------------------------------------------------------------
# The tag tree.


@dataclass(eq=False)
class Element:
    tag: Tag
    children: list[Node] = field(default_factory=list)
    close: Tag | None = None
    #: ``unclosed_tag`` or ``misnested_tag`` when the element never closed in order.
    broken: str | None = None
    #: A form only: a submit button inside it never closed in order and was dropped.
    lost_submit: bool = False

    @property
    def name(self) -> str:
        return self.tag.name

    @property
    def is_block(self) -> bool:
        """Starts its own line and is not an inline tag: it is a block, not part of a paragraph."""

        return self.tag.line_start and self.name not in INLINE_TAGS

    @property
    def phrasing(self) -> bool:
        """Ends at a blank line if still open: an inline tag, or an unknown tag inside a line."""

        return self.name in INLINE_TAGS or (not self.tag.line_start and self.name not in BLOCK_TAGS)

    @property
    def separate(self) -> bool:
        """Its words form their own paragraph when its parent falls back to text."""

        return self.is_block or self.name in BLOCK_TAGS - PHRASE_TAGS


Node = Text | Element


@dataclass
class Tree:
    nodes: list[Node]
    #: Elements still open where the text ends, outermost first.
    open_at_end: list[Element]
    stray: list[Tag]


def build_tree(text: str, items: Sequence[Text | Tag]) -> Tree:
    """Nest the scanned tags; an inline tag never spans a blank line."""

    root: list[Node] = []
    stack: list[Element] = []
    stray: list[Tag] = []

    def siblings() -> list[Node]:
        return stack[-1].children if stack else root

    for item in items:
        if isinstance(item, Text):
            start = item.start
            while stack and stack[-1].phrasing:
                blank = _BLANK_LINE.search(text, start, item.end)
                if blank is None:
                    break
                if start < blank.start():
                    siblings().append(Text(start, blank.start()))
                while stack and stack[-1].phrasing:
                    stack.pop().broken = "unclosed_tag"
                start = blank.start()
            if start < item.end:
                siblings().append(Text(start, item.end))
        elif item.kind == "open":
            element = Element(item)
            siblings().append(element)
            stack.append(element)
        elif item.kind == "self":
            siblings().append(Element(item, close=item))
        else:
            match = next((index for index in range(len(stack) - 1, -1, -1) if stack[index].name == item.name), None)
            if match is None:
                stray.append(item)
                continue
            while len(stack) - 1 > match:
                stack.pop().broken = "misnested_tag"
            stack.pop().close = item
    for element in stack:
        element.broken = "unclosed_tag"
    return Tree(root, list(stack), stray)


def _splice(nodes: list[Node], broken: list[Element], follow_ups: set[int],
            form: Element | None = None) -> list[Node]:
    """Replace every element that never closed in order with its own content.

    A submit button dropped this way still says the form meant to submit with it, so its form
    (the nearest one around it) is told, and falls back rather than submit without it.
    """

    out: list[Node] = []
    for node in nodes:
        if isinstance(node, Element):
            if node.name == "follow-up":
                if node.broken is not None or node.tag.start not in follow_ups:
                    node.broken = node.broken or "misplaced_tag"
                    broken.append(node)
                out.append(node)
                continue
            node.children = _splice(node.children, broken, follow_ups, node if node.name == "form" else form)
            if node.broken is not None:
                if form is not None and _is_submit(node):
                    form.lost_submit = True
                broken.append(node)
                out.extend(node.children)
                continue
        out.append(node)
    return out


# ---------------------------------------------------------------------------------------------
# Compiling the tree.


class _Degrade(Exception):
    """This element is drawn as plain text; ``code`` and ``attr`` say why.

    ``attr`` and ``detail`` name an attribute, a tag or a rule, never a value from the answer:
    they end up in diagnostics the Host logs.
    """

    def __init__(self, code: str, attr: str = "", detail: str = "") -> None:
        super().__init__(code)
        self.code = code
        self.attr = attr
        self.detail = detail


@dataclass
class _Note:
    code: str
    offset: int
    name: str
    detail: str = ""


@dataclass
class _Snapshot:
    components: int
    top: int
    uses: int
    journal: int
    form: tuple[Any, int, str | None, bool] | None


@dataclass
class _Form:
    """The form whose content is being compiled: its fields and submit button so far."""

    fields: list[tuple[str, str]] = field(default_factory=list)
    submit_label: str | None = None
    submit_disabled: bool = False
    #: A submit button in the form fell back; the form cannot be drawn without it.
    submit_failed: bool = False


class _MdxBuilder(_Builder):
    def __init__(self, out: Compiled, text: str, *, final: bool, actions: Mapping[str, AnswerAction],
                 data: Mapping[str, Any] | None, open_tail: Callable[[str], str],
                 declared: Mapping[str, Any], conflicts: frozenset[int] = frozenset(),
                 own: Mapping[int, Any] | None = None, reserving: frozenset[int] | None = None,
                 lenient: bool = False, scripts: CheckSession | None = None,
                 exports: Sequence[str] = (),
                 sources: Mapping[str, AnswerSource] | None = None,
                 entities: Mapping[str, AnswerEntity] | None = None) -> None:
        self.tag_list: list[InlineTag] = []
        super().__init__(out, self.tag_list, math=True)
        self.text = text
        self.final = final
        self.actions = actions
        self.data = data or {}
        #: The ``/data/`` paths the Host lets a ``<download>`` save, apart from what it may read.
        self.exports = tuple(exports)
        self.sources_by_id = sources or {}
        self.entities_by_id = entities or {}
        self.open_tail = open_tail
        self.notes: list[_Note] = []
        #: Paths only a control declares (not in ``data``), with the value they start at.
        self.declared = declared
        #: Where control tags start whose bind clashes with an earlier control or with ``data``.
        self.conflicts = conflicts
        #: Each control tag's own start value, by where it starts: a control that reserves no
        #: path (it is known to fall back) still reads its own, so it falls back for its reason.
        self.own = own or {}
        #: Where the control tags start whose paths are reserved in this compile (``None``: all).
        self.reserving = reserving
        #: Compile as if every path the answer names were declared with a fitting value: what
        #: still falls back then falls back on its own (see compile_lpmdx).
        self.lenient = lenient
        #: Controls an earlier compile of this answer found failing on a path: they stay text,
        #: with the reason they failed for.
        self.removed: Mapping[int, tuple[str, str]] = {}
        #: Why each control that fell back in this compile did, directly or with a tag around it.
        self.failures: dict[int, tuple[str, str]] = {}
        #: Where each control tag that was drawn starts, and its component.
        self.drawn_controls: dict[int, str] = {}
        #: How to undo every change to the tables a checkpoint cannot measure by length (ids,
        #: drawn controls, stored addresses and choices), newest last: a fallback undoes its own.
        self.journal: list[tuple[Any, ...]] = []
        #: Every ``/data/`` path a drawn component reads or writes, in order.
        self.uses: list[str] = []
        #: Normalized values to apply onto copied ``/data/`` paths.
        self.normalized_paths: dict[str, Any] = {}
        self.form: _Form | None = None
        self.in_popover = False
        #: Checks script blocks, each program once per compile.
        self.scripts = scripts or CheckSession()
        #: Script blocks drawn so far, as the renderers count them (each drawn instance).
        self.aegis_count = 0
        #: Each checked program's bytes by asset key; the drawn blocks pick theirs at the end.
        self.assets: dict[str, bytes] = {}
        #: The carousel whose items are being compiled: its items belong only there.
        self.carousel: str | None = None
        #: How many carousels the tag being compiled is inside; no carousel goes inside another.
        self.carousel_depth = 0
        #: The cell tag (``grid-item``) the block content being compiled may hold, if any.
        self.item_tag: str | None = None
        #: How each cell drawn from a ``grid-item`` or ``flow-item`` is laid out, by component id: a
        #: grid cell's ``columns`` and ``rows``, a flow item's ``fullWidth`` and ``aspectRatio``.
        self.cell_layouts: dict[str, dict[str, Any]] = {}
        self.follow_up_count = 0
        self.first_follow_up: str | None = None

    # -- notes -----------------------------------------------------------------------------------

    def note(self, code: str, offset: int, name: str, detail: str = "") -> None:
        self.notes.append(_Note(code, offset, name, detail))

    # -- block content ---------------------------------------------------------------------------

    def block_content(self, nodes: Sequence[Node], parent: str | None, *, tail: bool = False) -> list[str]:
        """Blocks for ``nodes``: block tags become components, everything else Markdown."""

        ids: list[str] = []
        run: list[Node] = []
        last_from_run = False
        for node in nodes:
            # At the top a block tag starts its own line; inside a container every non-inline tag
            # is a block, so `<row><badge>A</badge><badge>B</badge></row>` is two chips.
            if isinstance(node, Element) and node.name not in INLINE_TAGS and (node.tag.line_start or parent is not None):
                ids.extend(self.run(run, parent))
                run = []
                ids.extend(self.element(node, parent))
                last_from_run = False
            else:
                run.append(node)
        if run:
            produced = self.run(run, parent, tail=tail)
            ids.extend(produced)
            last_from_run = bool(produced)
        if parent is None:
            self.out.open_last = last_from_run
        return ids

    def run(self, nodes: Sequence[Node], parent: str | None, *, tail: bool = False) -> list[str]:
        """One stretch of Markdown, with its inline tags."""

        return self.markdown(self.inline_source(nodes), parent, tail=tail)

    def markdown(self, source: str, parent: str | None, *, tail: bool = False) -> list[str]:
        if not source.strip():
            return []
        if tail:
            source = self.open_tail(source)
        tokens = _MDX.parse(source)
        return self.blocks(tokens, 0, len(tokens), parent)

    def inline_source(self, nodes: Sequence[Node], *, strip: bool = False) -> str:
        """Markdown source for ``nodes``: inline tags as sentinels, every other tag left out.

        With ``strip`` no tag is kept at all; a block tag's text is set apart by blank lines so
        two tags' words do not run into one sentence.
        """

        parts: list[str] = []
        for node in nodes:
            if isinstance(node, Text):
                parts.append(self.text[node.start:node.end])
                continue
            if node.name == "follow-up":
                parts.append(_plain_text(self.plain(node.children)))
                continue
            if node.name in RAW_TAGS:
                # A program or drawing reads as its fallback text, never as its source.
                if not strip and node.close is not None:
                    self.note("misplaced_tag", node.tag.start, node.name)
                words = _plain_text(self.raw_fallback(node))
                parts.append(f"\n\n{words}\n\n" if (node.separate if strip else node.is_block) else words)
                continue
            inner = self.inline_source(node.children, strip=strip)
            if node.name in ("table-cell", *OPTION_TAGS.values()) and inner and not inner[-1].isspace():
                inner += " "
            if strip:
                if node.name == ENTITY_TAG:
                    raw_id = node.tag.attrs.get("id")
                    if isinstance(raw_id, str) and raw_id in self.entities_by_id:
                        parts.append(self.entities_by_id[raw_id].name)
                        continue
                if node.name == CITE_TAG:
                    parts.append(inner)
                    continue
                inner = inner if inner.strip() else _attribute_text(node)
                parts.append(f"\n\n{inner}\n\n" if node.separate else inner)
                continue
            if node.name == CITE_TAG:
                parts.append(self._inline_cite(node) + inner)
                continue
            if node.name == ENTITY_TAG:
                parts.append(self._inline_entity(node, inner))
                continue
            marks = self.inline_marks(node)
            if marks is None:
                inner = inner if inner.strip() else _attribute_text(node)
                parts.append(f"\n\n{inner}\n\n" if node.is_block else inner)
            else:
                parts.append(self.sentinel(marks[0]) + inner + self.sentinel(marks[1]))
        return "".join(parts)

    def sentinel(self, tag: InlineTag) -> str:
        self.tag_list.append(tag)
        return f"{SENTINEL_OPEN}{len(self.tag_list) - 1}{SENTINEL_CLOSE}"

    def _inline_cite(self, node: Element) -> str:
        open_source = self.text[node.tag.start:node.tag.end]
        try:
            values = self.attributes(node)
        except _Degrade as reason:
            self.note(reason.code, node.tag.start, node.name, reason.attr)
            return ""
        raw = values.get("source")
        if not isinstance(raw, str) or not raw.strip():
            self.note("invalid_attribute", node.tag.start, node.name, "source")
            return ""
        ids = [part.strip() for part in raw.split(",") if part.strip()]
        if not ids:
            self.note("invalid_attribute", node.tag.start, node.name, "source")
            return ""
        emitted: list[str] = []
        seen_in_tag: set[str] = set()
        for sid in ids:
            if sid in seen_in_tag:
                continue
            seen_in_tag.add(sid)
            if sid not in self.sources_by_id:
                self.note("unknown_source", node.tag.start, node.name, sid)
                continue
            payload = json.dumps({"sourceId": sid, "index": 1}, ensure_ascii=False)
            emitted.append(self.sentinel(InlineTag("cite", payload, open_source)))
        return "".join(emitted)

    def _inline_entity(self, node: Element, inner: str) -> str:
        open_source = self.text[node.tag.start:node.tag.end]
        try:
            values = self.attributes(node)
        except _Degrade as reason:
            self.note(reason.code, node.tag.start, node.name, reason.attr)
            return inner
        eid = values.get("id")
        if not isinstance(eid, str) or not eid.strip():
            self.note("invalid_attribute", node.tag.start, node.name, "id")
            return inner
        eid = eid.strip()
        entity = self.entities_by_id.get(eid)
        if entity is None:
            self.note("unknown_entity", node.tag.start, node.name, eid)
            return inner
        payload = json.dumps({"entityId": eid, "name": entity.name}, ensure_ascii=False)
        return self.sentinel(InlineTag("entity", payload, open_source))

    def inline_marks(self, node: Element) -> tuple[InlineTag, InlineTag] | None:
        """The opening and closing effect of an inline tag, or ``None`` when it is dropped."""

        close_source = self.text[node.close.start:node.close.end] if node.close is not None else ""
        open_source = self.text[node.tag.start:node.tag.end]
        if node.name not in INLINE_TAGS:
            self.note("misplaced_tag" if node.name in BLOCK_TAGS else "unknown_tag", node.tag.start, node.name)
            return None
        try:
            values = self.attributes(node)
        except _Degrade as reason:
            self.note(reason.code, node.tag.start, node.name, reason.attr)
            return None
        if node.name == LINK_TAG:
            href = values.get("url", values.get("href"))
            if not isinstance(href, str) or not href:
                self.note("invalid_attribute", node.tag.start, node.name, "url")
                return None
            target = link_target(href)
            return InlineTag("link+", target, open_source), InlineTag("link-", None, close_source)
        mark = MARK_TAGS[node.name]
        return InlineTag("mark+", mark, open_source), InlineTag("mark-", mark, close_source)

    def inline_content(self, nodes: Sequence[Node]) -> list[dict[str, Any]]:
        """Spans for the content of a text tag."""

        source = self.inline_source(nodes).strip()
        if not source:
            return []
        tokens = _MDX.parseInline(source)
        return self.spans(tokens[0].children or []) if tokens else []

    def plain(self, nodes: Sequence[Node]) -> str:
        """The words of ``nodes`` with no tags and no marks, on one line."""

        spans = self.inline_content(nodes)
        return " ".join("".join(str(span["text"]) for span in spans).split())

    # -- data paths ------------------------------------------------------------------------------

    def read_path(self, attr: str, raw: Any, *, own: int | None = None, assume: Any = MISSING) -> Any:
        """The value at a ``/data/`` path the answer names, which must be declared.

        Raises ``invalid_path`` for anything but a JSON Pointer below ``/data/`` and
        ``undeclared_path`` when neither ``data`` nor a control in the answer declares it.
        """

        if not isinstance(raw, str) or _data_segments(raw) is None:
            raise _Degrade("invalid_path", attr)
        value = resolve_pointer(self.data, raw[len(DATA_PREFIX) - 1:])
        if value is MISSING and self.lenient:
            # No other tag decides anything here: a control reads its own start value, and any
            # other reader the value it needs (``assume``), or ``ASSUMED`` for chart rows.
            value = self.own[own] if own is not None and own in self.own else (ASSUMED if assume is MISSING else assume)
        elif value is MISSING:
            if raw in self.declared:
                value = self.declared[raw]
            elif own is not None and own in self.own:
                # A control that reserves nothing reads its own start value, so it still falls
                # back for its own reason, and never joins the data model (see compile_lpmdx).
                value = self.own[own]
            else:
                # Above or below a path a control declares, the data model holds another shape.
                raise _Degrade("conflicting_path" if _overlaps(raw, self.declared) else "undeclared_path", attr)
        self.uses.append(raw)
        return value

    def flag(self, attr: str, raw: Any) -> bool | dict[str, str]:
        """A boolean written literally (``true``, ``false``, a bare name) or as a ``/data/`` path."""

        if raw is True or raw == "true":
            return True
        if raw == "false":
            return False
        if isinstance(raw, str) and raw.startswith("/"):
            if not isinstance(self.read_path(attr, raw, assume=False), bool):
                raise _Degrade("invalid_attribute", attr)
            return {"path": raw}
        raise _Degrade("invalid_attribute", attr)

    def data_slice(self) -> dict[str, Any]:
        """What of ``data`` the drawn components use, plus the values controls declare.

        Each top-level key of ``data`` a path names is copied whole, so every binding below it
        reads what the Host sent; a path only a control declares starts at its default.
        """

        out: dict[str, Any] = {}
        for path in self.uses:
            key = (_data_segments(path) or [""])[0]
            if key in self.data and key not in out:
                out[key] = copy.deepcopy(self.data[key])
        for path in self.uses:
            if path in self.declared and resolve_pointer(self.data, path[len(DATA_PREFIX) - 1:]) is MISSING:
                _put_missing(out, _data_segments(path) or [], self.declared[path])
        for path, value in self.normalized_paths.items():
            segments = _data_segments(path)
            if segments:
                _set_existing_pointer(out, segments, copy.deepcopy(value))
        return out

    # -- elements --------------------------------------------------------------------------------

    def attributes(self, node: Element) -> dict[str, Any]:
        """The element's attributes, checked against its tag; raises ``_Degrade`` on a bad one."""

        for code, attr in node.tag.problems:
            raise _Degrade(code, attr)
        spec = TAG_ATTRS.get(node.name, {})
        values: dict[str, Any] = {}
        for attr, raw in node.tag.attrs.items():
            rule = spec.get(attr)
            if rule is None:
                raise _Degrade("invalid_attribute", attr)
            value = _attribute_value(rule, raw)
            if value is None:
                raise _Degrade("invalid_attribute", attr)
            if not rule.drawn:
                self.note("ignored_attribute", node.tag.start, node.name, attr)
                continue
            values[attr] = value
        return values

    def element(self, node: Element, parent: str | None) -> list[str]:
        """Components for one block tag, or its text when it cannot be drawn as written."""

        if node.name == "follow-up":
            return self.follow_up(node, parent)
        if node.name in RAW_TAGS and node.close is None:
            # Never closed (noted where the answer ended): its fallback text, and nothing of it run.
            return self.fallback(node, parent)
        snapshot = self.checkpoint()
        uses = snapshot.uses
        # A cell tag belongs directly in its layout tag; nothing inside this element inherits that.
        allowed, self.item_tag = self.item_tag, None
        try:
            if node.tag.start in self.removed and _is_binding_control(node.tag):
                raise _Degrade(*self.removed[node.tag.start])
            if node.name not in KNOWN_TAGS:
                raise _Degrade("unknown_tag")
            if node.name in _TAPPABLE_LOOKING:
                tap = next((attr for attr in TAP_ATTRIBUTES if attr in node.tag.attrs), None)
                if tap is not None:
                    raise _Degrade("tap_not_allowed", tap)
            if node.name == "svg":
                # The drawing's attributes are read with its markup; only a `{…}` or an unquoted
                # value is wrong here.
                for code, attr in node.tag.problems:
                    raise _Degrade(code, attr)
            values = {} if node.name == "svg" else self.attributes(node)
            if node.name in ("list-item", *_NOT_COMPONENTS) or (node.name in ITEM_TAGS.values() and node.name != allowed):
                # These belong in a list, table, row, select, radio group or grid, which read them.
                raise _Degrade("misplaced_tag")
            if node.name in CAROUSEL_ITEMS and (self.carousel is None or parent != self.carousel):
                raise _Degrade("misplaced_tag")
            visible = self.flag("visible", values.pop("visible")) if "visible" in values else None
            ids = self.draw(node, values, parent)
            if not ids:
                # A tag that draws nothing (an empty box, a submit button) reads nothing either.
                del self.uses[uses:]
            elif visible is not None:
                for block_id in ids:
                    self.out.components[block_id]["visible"] = visible
            return ids
        except _Degrade as reason:
            # Nothing the tag did stays: the answer goes on as if it had been its text, ids
            # included. Only that a submit button failed reaches its form, which then fails too.
            self.roll_back(snapshot)
            if self.form is not None and _is_submit(node):
                self.form.submit_failed = True
            self.note(reason.code, node.tag.start, node.name, reason.attr or reason.detail)
            for start in _control_starts(node):
                self.failures.setdefault(start, (reason.code, reason.attr or reason.detail))
            return self.fallback(node, parent)
        finally:
            self.item_tag = allowed

    def drawn(self) -> set[int]:
        """Where the control tags start whose component is still in the answer."""

        return {start for start, block_id in self.drawn_controls.items() if block_id in self.out.components}

    def _id(self, parent: str | None, kind: str) -> str:
        key = "/" if parent is None else f"{parent}/{kind}"
        self.journal.append(("count", key, self.counts.get(key)))
        return super()._id(parent, kind)

    def store(self, group: str, key: str, value: Any) -> None:
        """Keep an image address or written-out choices at ``/answer/<group>/<key>``."""

        if IMAGE_DATA_KEY not in self.out.data:
            self.journal.append(("answer",))
            self.out.data[IMAGE_DATA_KEY] = {}
        groups = self.out.data[IMAGE_DATA_KEY]
        if group not in groups:
            self.journal.append(("group", group))
            groups[group] = {}
        self.journal.append(("stored", group, key))
        groups[group][key] = value

    def checkpoint(self) -> _Snapshot:
        """Where everything a tag may change stands before it is compiled: the length of each
        table that only grows, and the journal position for the rest. O(1)."""

        form = self.form
        return _Snapshot(
            components=len(self.out.components), top=len(self.out.top), uses=len(self.uses),
            journal=len(self.journal),
            form=None if form is None else (form, len(form.fields), form.submit_label, form.submit_disabled),
        )

    def roll_back(self, snapshot: _Snapshot) -> None:
        """Put the compiler back as it was before the tag: its components, the ids they took,
        the paths they read, the controls they drew, the addresses and choices they stored, and
        what they told the form around them. Notes stay: they say why the tag fell back. Costs
        what the tag added, not what the answer holds."""

        for _ in range(len(self.out.components) - snapshot.components):
            del self.out.components[next(reversed(self.out.components))]
        del self.out.top[snapshot.top:]
        del self.uses[snapshot.uses:]
        while len(self.journal) > snapshot.journal:
            entry = self.journal.pop()
            if entry[0] == "count":
                _, key, previous = entry
                if previous is None:
                    self.counts.pop(key, None)
                else:
                    self.counts[key] = previous
            elif entry[0] == "drawn":
                _, start, previous = entry
                if previous is None:
                    self.drawn_controls.pop(start, None)
                else:
                    self.drawn_controls[start] = previous
            elif entry[0] == "stored":
                self.out.data[IMAGE_DATA_KEY][entry[1]].pop(entry[2], None)
            elif entry[0] == "group":
                self.out.data[IMAGE_DATA_KEY].pop(entry[1], None)
            elif entry[0] == "aegis":
                self.aegis_count -= 1
            elif entry[0] == "cell":
                self.cell_layouts.pop(entry[1], None)
            elif entry[0] == "normalized_path":
                _, path, previous = entry
                if previous is MISSING:
                    self.normalized_paths.pop(path, None)
                else:
                    self.normalized_paths[path] = previous
            else:
                self.out.data.pop(IMAGE_DATA_KEY, None)
        if snapshot.form is not None:
            form, fields, label, disabled = snapshot.form
            del form.fields[fields:]
            form.submit_label, form.submit_disabled = label, disabled

    def fallback(self, node: Element, parent: str | None) -> list[str]:
        if node.name in RAW_TAGS:
            return self.markdown(_plain_text(self.raw_fallback(node)), parent)
        source = self.inline_source(node.children, strip=True)
        if not source.strip():
            source = _attribute_text(node)
        return self.markdown(source, parent)

    def draw(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        name = node.name
        if name in TEXT_TAGS:
            return self.text_block(node, values, parent)
        if name == "blockquote":
            return self.container(node, parent, "q", {"component": BLOCKQUOTE})
        if name == "badge":
            return self.badge(node, values, parent)
        if name == "icon":
            return self.icon(node, values, parent)
        if name in ("box", "row", "col"):
            return self.stack(node, values, parent)
        if name == "spacer":
            # Only a row reads its spacers (see ``spaced_row``); anywhere else one has nothing to push.
            return []
        if name == "divider":
            divider = {"id": self._id(parent, "d"), "component": DIVIDER, "emphasis": values.get("emphasis", "normal")}
            if "spacing" in values:
                divider["spacing"] = values["spacing"]
            return [self._add(parent, divider)]
        if name == "card":
            return self.card(node, values, parent, node.children)
        if name == WRITING_BLOCK:
            return self.writing_block(node, values, parent)
        if name == "grid":
            return self.grid(node, values, parent)
        if name == "flow":
            return self.flow(node, values, parent)
        if name in ITEM_TAGS.values():
            return self.cell(node, values, parent)
        if name == "popover":
            return self.popover_block(node, values, parent)
        if name == "segmented-control":
            return self.segmented_control(node, values, parent)
        if name == "list":
            return self.bullet_list(node, values, parent)
        if name == "file-list":
            return self.file_list_block(node, values, parent)
        if name == "table":
            return self.table(node, parent)
        if name == "image":
            return self.image(node, values, parent)
        if name == "image-group":
            return self.image_group(node, values, parent)
        if name == "video":
            return self.video(node, values, parent)
        if name == "carousel":
            return self.carousel_block(node, values, parent)
        if name == "carousel-item":
            return self.carousel_item(node, parent)
        if name == "carousel-media-item":
            # Every photo of a media carousel opens in the preview, as ChatGPT's media items do.
            return self.image(node, {**values, "ratio": "feature", "preview": True}, parent)
        if name == "button":
            return self.button(node, values, parent)
        if name in CONTROL_TAGS:
            return self.control(node, values, parent)
        if name == "form":
            return self.form_block(node, values, parent)
        if name in ("chart", "pie-chart"):
            return self.chart(node, values, parent)
        if name == "download":
            return self.download(node, values, parent)
        if name == "map":
            return self.map_block(node, values, parent)
        if name == "script-block":
            return self.script_block(node, values, parent)
        if name == "svg":
            return self.svg_block(node, parent)
        raise _Degrade("misplaced_tag")

    def text_block(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        role, level, kind = "body", None, "p"
        if node.name == "text":
            role = {"xs": "caption", "sm": "caption", "md": "body", "lg": "heading"}[values.get("size", "md")]
        elif node.name == "title":
            role = {"sm": "heading", "md": "heading", "lg": "title", "xl": "display"}[values.get("size", "md")]
            level, kind = (2 if role == "heading" else 1), "h"
        else:
            role = "caption"
        look: dict[str, Any] = {}
        if "color" in values:
            look["tone"] = _TEXT_TONES[values["color"]]
        align = values.get("align", values.get("textAlign"))
        if align is not None:
            look["align"] = align
        spans = self.inline_content(node.children)
        ids = []
        for start in range(0, len(spans), MAX_SPANS):
            component: dict[str, Any] = {"id": self._id(parent, kind), "component": RICH_TEXT, "role": role, **look,
                                         "content": spans[start:start + MAX_SPANS]}
            if level is not None:
                component["headingLevel"] = level
            ids.append(self._add(parent, component))
        return ids

    def container(self, node: Element, parent: str | None, kind: str, props: dict[str, Any],
                  children: Sequence[Node] | None = None, *, item_tag: str | None = None) -> list[str]:
        """A component whose children are the tag's block content; dropped when it has none.

        ``item_tag`` is the cell tag its content may hold directly (``grid-item`` in a grid).
        """

        block_id = self._id(parent, kind)
        component: dict[str, Any] = {"id": block_id, **props, "children": []}
        self._add(parent, component)
        outer, self.item_tag = self.item_tag, item_tag
        try:
            component["children"] = self.block_content(node.children if children is None else children, block_id)
        finally:
            self.item_tag = outer
        if not component["children"]:
            self._drop(parent, block_id)
            return []
        return [block_id]

    def stack(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        horizontal = node.name == "row" or (node.name == "box" and values.get("direction") == "row")
        props = {"component": STACK, "axis": "horizontal" if horizontal else "vertical",
                 "gap": values.get("gap", "sm" if horizontal else "md"),
                 "align": values.get("align", "center" if horizontal else "stretch"),
                 "justify": values.get("justify", "start"), "wrap": values.get("wrap", False)}
        for key in ("padding", "border", "radius"):
            if key in values:
                props[key] = values[key]
        if "background" in values:
            props["background"] = _STACK_BACKGROUNDS.get(values["background"], values["background"])
        if horizontal and any(isinstance(child, Element) and child.name == "spacer" for child in node.children):
            return self.spaced_row(node, props, parent)
        return self.container(node, parent, "s", props)

    def spaced_row(self, node: Element, props: dict[str, Any], parent: str | None) -> list[str]:
        """A row with spacers: the blocks between spacers are groups, pushed apart by the free space.

        Spacers that split the row lay its groups out with ``justify="between"``, which shares the
        free space equally between groups, as equal flexible spacers would; a group of more than one
        block becomes a row of its own with the row's look. A spacer's ``minSize`` is the least
        space between groups, the outer row's gap. Spacers only before or after everything push it
        to the end or the centre. A spacer draws nothing and can never take focus.
        """

        groups: list[list[Node]] = [[]]
        least: str | None = None
        for child in node.children:
            if not (isinstance(child, Element) and child.name == "spacer"):
                groups[-1].append(child)
                continue
            try:
                size = self.attributes(child).get("minSize")
            except _Degrade as reason:
                self.note(reason.code, child.tag.start, child.name, reason.attr)
                size = None
            if size is not None and (least is None or _GAPS.index(size) > _GAPS.index(least)):
                least = size
            groups.append([])

        block_id = self._id(parent, "s")
        component: dict[str, Any] = {"id": block_id, **props, "children": []}
        self._add(parent, component)
        drawn = []
        for index, group in enumerate(groups):
            ids = self.block_content(group, block_id)
            if ids:
                drawn.append((index, ids))

        if not drawn:
            self._drop(parent, block_id)
            return []
        if len(drawn) > 1:
            component["justify"] = "between"
            if least is not None:
                component["gap"] = least
        else:
            index = drawn[0][0]
            before, after = index > 0, index < len(groups) - 1
            component["justify"] = "center" if before and after else "end" if before else "start"

        for order, (_, ids) in enumerate(drawn):
            if len(ids) > 1 and len(drawn) > 1:
                # Keep the group together: its blocks share one slot of the outer row, and lean to
                # the side the slot sits on, for a renderer that gives each slot an equal share.
                group_id = self._id(block_id, "s")
                inner = {key: value for key, value in props.items() if key not in ("padding", "background", "border", "radius")}
                side = "start" if order == 0 else "end" if order == len(drawn) - 1 else "center"
                self.out.components[group_id] = {"id": group_id, **inner, "justify": side, "children": ids}
                ids = [group_id]
            component["children"].extend(ids)
        return [block_id]

    def grid(self, node: Element, values: dict[str, Any], parent: str | None,
             *, min_item_width: str = "medium") -> list[str]:
        columns = values.get("columns", 2)
        ids = self.container(node, parent, "g", {
            "component": GRID, "columns": columns, "gap": values.get("gap", "md"), "minItemWidth": min_item_width},
            item_tag="grid-item")
        if ids:
            grid = self.out.components[ids[0]]
            # A cell never spans more columns than the grid has; the renderers also cut a span
            # to the columns a narrow screen leaves.
            spans = [self.cell_layouts.get(child, {}) for child in grid["children"]]
            if any(spans):
                grid["itemSpans"] = [
                    {**({"columns": min(span["columns"], columns)} if min(span.get("columns", 1), columns) > 1 else {}),
                     **({"rows": span["rows"]} if span.get("rows", 1) > 1 else {})}
                    for span in spans]
        return ids

    def flow(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        ids = self.container(node, parent, "f", {
            "component": FLOW, "columns": values.get("columns", 2), "gap": values.get("gap", "md"),
            "minItemWidth": "medium"}, item_tag="flow-item")
        if ids:
            flow = self.out.components[ids[0]]
            layouts = [self.cell_layouts.get(child, {}) for child in flow["children"]]
            if any(layouts):
                flow["itemLayouts"] = layouts
        return ids

    def cell(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        """One grid cell or flow item: its only block as it is, or its blocks stacked in a column."""

        ids = self.container(node, parent, "s", {"component": STACK, "axis": "vertical", "gap": "md",
                                                  "align": "stretch", "justify": "start", "wrap": False})
        if not ids:
            return []
        cell = self.out.components[ids[0]]
        if len(cell["children"]) == 1:
            child = self.out.components[cell["children"][0]]
            # Keep both conditions when the cell and its only block control visibility.
            if "visible" not in node.tag.attrs or "visible" not in child:
                self._drop(parent, cell["id"])
                ids = list(cell["children"])
        layout: dict[str, Any] = {}
        if node.name == "grid-item":
            layout = {key: values[attr] for key, attr in (("columns", "span"), ("rows", "rowSpan"))
                      if values.get(attr, 1) > 1}
        else:
            if values.get("span", 1) > 1:
                layout["fullWidth"] = True
            if "aspectRatio" in values:
                layout["aspectRatio"] = values["aspectRatio"]
        if layout:
            self.journal.append(("cell", ids[0]))
            self.cell_layouts[ids[0]] = layout
        return ids

    def card_props(self, node: Element, values: dict[str, Any]) -> dict[str, Any]:
        background = values.get("background", "surface")
        props = {"component": CARD, "tone": _CARD_TONES[background],
                 "padding": _CARD_PADDING[values.get("padding", "md")]}
        for key in ("variant", "radius"):
            if key in values:
                props[key] = values[key]
        return props

    def card(self, node: Element, values: dict[str, Any], parent: str | None, children: Sequence[Node]) -> list[str]:
        return self.container(node, parent, "k", self.card_props(node, values), children)

    def _subtree_components(self, root_ids: Sequence[str]) -> list[dict[str, Any]]:
        found: list[dict[str, Any]] = []
        pending = list(root_ids)
        seen: set[str] = set()
        while pending:
            cid = pending.pop()
            if cid in seen or cid not in self.out.components:
                continue
            seen.add(cid)
            comp = self.out.components[cid]
            found.append(comp)
            children = comp.get("children")
            if isinstance(children, list):
                pending.extend(child for child in children if isinstance(child, str))
        return found

    def _has_interactive_trigger_content(self, root_ids: Sequence[str]) -> bool:
        """Whether any component in a popover trigger subtree is itself interactive (nested button,
        link, tab/segmented switcher, control, form, code copy block, or script block)."""

        interactive_components = frozenset({
            BUTTON, POPOVER, FORM, TABS, AEGIS, "LPCodeBlock_Default", *CONTROL_COMPONENTS,
        })
        action_keys = ("tapAction", "action", "itemAction", "submitAction")
        for comp in self._subtree_components(root_ids):
            if comp.get("component") in interactive_components:
                return True
            if any(key in comp for key in action_keys):
                return True
            if comp.get("component") == RICH_TEXT:
                for span in comp.get("content", ()):
                    if isinstance(span, dict) and "action" in span:
                        return True
            elif comp.get("component") == TABLE:
                for group in (comp.get("header", ()), comp.get("rows", ())):
                    for row in group:
                        if not isinstance(row, list):
                            continue
                        for cell in row:
                            if not isinstance(cell, dict):
                                continue
                            for span in cell.get("content", ()):
                                if isinstance(span, dict) and "action" in span:
                                    return True
        return False

    def popover_block(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        """An anchored, dismissible popover: one ``popover-trigger`` and one ``popover-content``."""

        if self.in_popover:
            raise _Degrade("misplaced_tag", detail="popover")
        trigger_node: Element | None = None
        content_node: Element | None = None
        for entry in node.children:
            if isinstance(entry, Text):
                if self.text[entry.start:entry.end].strip():
                    raise _Degrade("misplaced_tag", detail="text")
            elif entry.name == "popover-trigger":
                if trigger_node is not None:
                    raise _Degrade("misplaced_tag", detail="popover-trigger")
                trigger_node = entry
            elif entry.name == "popover-content":
                if content_node is not None:
                    raise _Degrade("misplaced_tag", detail="popover-content")
                content_node = entry
            else:
                raise _Degrade("misplaced_tag", detail=entry.name)
        if trigger_node is None:
            raise _Degrade("misplaced_tag", detail="popover-trigger")
        if content_node is None:
            raise _Degrade("misplaced_tag", detail="popover-content")
        self.attributes(trigger_node)
        self.attributes(content_node)
        label = values.get("label")
        if label is not None:
            label = label.strip()
            if not label or len(label) > MAX_POPOVER_LABEL:
                raise _Degrade("invalid_attribute", "label")
        close_label = values.get("closeLabel")
        if close_label is not None:
            close_label = close_label.strip()
            if not close_label or len(close_label) > MAX_POPOVER_CLOSE_LABEL:
                raise _Degrade("invalid_attribute", "closeLabel")

        block_id = self._id(parent, "c")
        component: dict[str, Any] = {"id": block_id, "component": POPOVER, "children": []}
        if "placement" in values:
            component["placement"] = values["placement"]
        if label is not None:
            component["label"] = label
        if close_label is not None:
            component["closeLabel"] = close_label
        self._add(parent, component)

        self.in_popover = True
        try:
            # Unwrap a plain action-less `<button>` inside `<popover-trigger>` so Web never nests `<button>`.
            non_ws = [
                child for child in trigger_node.children
                if not (isinstance(child, Text) and not self.text[child.start:child.end].strip())
            ]
            if len(non_ws) == 1 and isinstance(non_ws[0], Element) and non_ws[0].name == "button":
                btn_node = non_ws[0]
                btn_values = self.attributes(btn_node)
                forbidden = next(
                    (attr for attr in (*TAP_ATTRIBUTES, "submit", "type", "payload", "value",
                                       "disabled", "visible", "block", "fullWidth")
                     if attr in btn_values),
                    None,
                )
                if forbidden is not None:
                    raise _Degrade("invalid_attribute", forbidden)
                btn_label = btn_values.get("label") or self.plain(btn_node.children)
                if not btn_label:
                    raise _Degrade("invalid_attribute", "label")
                if "variant" in btn_values:
                    component["triggerVariant"] = btn_values["variant"]
                if "intent" in btn_values:
                    component["triggerIntent"] = btn_values["intent"]
                if "size" in btn_values:
                    component["triggerSize"] = btn_values["size"]
                trigger_id = self._id(block_id, "p")
                self._add(block_id, {"id": trigger_id, "component": RICH_TEXT, "role": "body",
                                     "content": [{"text": btn_label[:4000]}]})
            else:
                trigger_ids = self.block_content(trigger_node.children, block_id)
                if not trigger_ids:
                    raise _Degrade("misplaced_tag", detail="popover-trigger")
                if self._has_interactive_trigger_content(trigger_ids):
                    raise _Degrade("misplaced_tag", detail="popover-trigger")
                if len(trigger_ids) == 1:
                    trigger_id = trigger_ids[0]
                else:
                    trigger_id = self._id(block_id, "s")
                    self._add(block_id, {
                        "id": trigger_id, "component": STACK, "axis": "horizontal",
                        "gap": "xs", "align": "center", "justify": "start", "wrap": True,
                        "children": trigger_ids,
                    })

            fields_before = len(self.form.fields) if self.form is not None else 0
            submit_before = self.form.submit_label if self.form is not None else None
            content_ids = self.block_content(content_node.children, block_id)
            if not content_ids:
                raise _Degrade("misplaced_tag", detail="popover-content")
            if self.form is not None and (
                len(self.form.fields) > fields_before
                or self.form.submit_label != submit_before
                or self.form.submit_failed
            ):
                raise _Degrade("misplaced_tag", detail="popover")
            if len(content_ids) == 1:
                content_id = content_ids[0]
            else:
                content_id = self._id(block_id, "s")
                self._add(block_id, {
                    "id": content_id, "component": STACK, "axis": "vertical",
                    "gap": "sm", "align": "stretch", "justify": "start", "wrap": False,
                    "children": content_ids,
                })
        finally:
            self.in_popover = False

        component["children"] = [trigger_id, content_id]
        return [block_id]

    def segmented_control(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        """A segmented pill-track control: bound choice group (``bind``) or ``<segment>`` content switcher."""

        if "bind" in values:
            if "default" in values:
                raise _Degrade("invalid_attribute", "default")
            return self.control(node, values, parent)
        for attr in ("label", "name", "required", "disabled", "options"):
            if attr in values:
                raise _Degrade("invalid_attribute", attr)
        segments = self.only(node, "segment")
        if not segments:
            raise _Degrade("misplaced_tag", detail="segment")
        if len(segments) > MAX_SEGMENTS:
            raise _Degrade("too_large")
        block_id = self._id(parent, "w")
        component: dict[str, Any] = {
            "id": block_id, "component": TABS, "labels": [], "children": [],
            "initialIndex": 0, "variant": "segmented",
        }
        self._add(parent, component)
        labels: list[str] = []
        children: list[str] = []
        selected_index: int | None = None
        for index, seg in enumerate(segments):
            seg_values = self.attributes(seg)
            seg_label = (seg_values.get("label") or "").strip()
            if not seg_label:
                raise _Degrade("invalid_attribute", "label")
            if seg_values.get("selected"):
                if selected_index is not None:
                    raise _Degrade("invalid_attribute", "selected")
                if "default" in values:
                    raise _Degrade("invalid_attribute", "default")
                selected_index = index
            panel_ids = self.block_content(seg.children, block_id)
            if not panel_ids:
                raise _Degrade("misplaced_tag", detail="segment")
            if len(panel_ids) == 1:
                child_id = panel_ids[0]
            else:
                stack_id = self._id(block_id, "s")
                self._add(block_id, {
                    "id": stack_id, "component": STACK, "axis": "vertical",
                    "gap": "md", "align": "stretch", "justify": "start", "wrap": False,
                    "children": panel_ids,
                })
                child_id = stack_id
            labels.append(seg_label)
            children.append(child_id)
        initial_index = selected_index if selected_index is not None else values.get("default", 0)
        if initial_index >= len(children):
            raise _Degrade("invalid_attribute", "default")
        component["labels"] = labels
        component["children"] = children
        component["initialIndex"] = initial_index
        return [block_id]

    def badge(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        label = values.get("label") or self.plain(node.children)
        if not label:
            return []
        chip = {"id": self._id(parent, "x"), "component": CHIP, "label": label,
                "tone": _CHIP_TONES[values.get("color", "default")]}
        for key in ("variant", "size"):
            if key in values:
                chip[key] = values[key]
        return [self._add(parent, chip)]

    def icon(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        name = values.get("name")
        if not isinstance(name, str) or name not in icon_names():
            raise _Degrade("invalid_attribute", "name")
        component: dict[str, Any] = {"id": self._id(parent, "n"), "component": ICON, "name": name,
                                     "size": values.get("size", "md"),
                                     "tone": _ICON_TONES[values.get("color", "default")],
                                     "decorative": "label" not in values}
        if "label" in values:
            component["label"] = values["label"]
        return [self._add(parent, component)]

    def bullet_list(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        items = self.only(node, "list-item")
        if len(items) > MAX_LIST_ITEMS:
            raise _Degrade("too_large")
        if not items:
            return []
        ordered = bool(values.get("ordered")) or values.get("marker") == "number"
        block_id = self._id(parent, "l")
        component: dict[str, Any] = {"id": block_id, "component": LIST, "ordered": ordered, "children": []}
        if ordered:
            component["start"] = values.get("start", 1)
        self._add(parent, component)
        for item in items:
            component["children"].append(self.list_item(item, block_id))
        return [block_id]

    def list_item(self, item: Element, parent: str) -> str:
        item_id = self._id(parent, "i")
        component: dict[str, Any] = {"id": item_id, "component": LIST_ITEM, "children": []}
        self._add(parent, component)
        uses = len(self.uses)
        try:
            values = self.attributes(item)
            if "visible" in values:
                component["visible"] = self.flag("visible", values.pop("visible"))
        except _Degrade as reason:
            del self.uses[uses:]
            component.pop("visible", None)
            self.note(reason.code, item.tag.start, item.name, reason.attr)
            component["children"] = self.fallback(item, item_id)
        else:
            if "checked" in values:
                component["checked"] = values["checked"]
            children: list[str] = []
            for key, role in (("label", "body"), ("description", "caption")):
                if values.get(key):
                    children.append(self._add(item_id, {"id": self._id(item_id, "p"), "component": RICH_TEXT,
                                                        "role": role, "content": [{"text": values[key][:4000]}]}))
            children.extend(self.block_content(item.children, item_id))
            component["children"] = children
        if not component["children"]:
            # An empty item still shows its marker, as an empty Markdown item does.
            text_id = self._id(item_id, "p")
            self._add(item_id, {"id": text_id, "component": RICH_TEXT, "role": "body", "content": [{"text": " "}]})
            component["children"] = [text_id]
        return item_id

    def only(self, node: Element, *children: str) -> list[Element]:
        """The element's ``children`` tags; anything else in it besides spacing is misplaced."""

        found: list[Element] = []
        for entry in node.children:
            if isinstance(entry, Text):
                if self.text[entry.start:entry.end].strip():
                    raise _Degrade("misplaced_tag", detail="text")
            elif entry.name not in children:
                raise _Degrade("misplaced_tag", detail=entry.name)
            else:
                found.append(entry)
        return found

    def table_row(self, row: Element) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        """A ``table-row``'s attributes and cells."""

        values = self.attributes(row)
        if values.get("header") and values.get("footer"):
            raise _Degrade("invalid_attribute", "footer")
        cells: list[dict[str, Any]] = []
        for cell in self.only(row, "table-cell"):
            cell_values = self.attributes(cell)
            content = self.inline_content(cell.children)
            if len(content) > MAX_CELL_SPANS:
                raise _Degrade("too_large")
            entry: dict[str, Any] = {"content": content}
            for span in ("colSpan", "rowSpan"):
                if cell_values.get(span, 1) > 1:
                    entry[span] = cell_values[span]
            if "align" in cell_values:
                entry["align"] = cell_values["align"]
            cells.append(entry)
        return values, cells

    def table(self, node: Element, parent: str | None) -> list[str]:
        """An ``LPTable_Default``. Header rows (``table-row header`` or ``table-section header``)
        go first and footer rows (``footer``) last, wherever they are written. A labelled
        ``table-section`` becomes a row of one cell across every column that heads its rows
        (``sectionRows``); once one is written, every body row belongs to a labelled section,
        since a renderer draws each section down to the next one. A ``rowSpan`` stays inside its
        header, section (or run of rows) or footer and never overlaps another cell."""

        header: list[list[dict[str, Any]]] = []
        footer: list[list[dict[str, Any]]] = []
        #: The body in groups, each with its section label (``None`` for none).
        groups: list[tuple[str | None, list[list[dict[str, Any]]]]] = []
        labelled = False
        #: Whether the last group is a run of rows written outside any section, which goes on.
        run = False
        for child in self.only(node, "table-row", "table-section"):
            if child.name == "table-row":
                values, cells = self.table_row(child)
                # An empty row is kept where a span from above may cover it (see `_reached`);
                # one that would start a group of its own covers nothing.
                # Header and footer rows move to the top and the bottom wherever they are written,
                # so only an ordinary body row is held to the sections.
                edge = values.get("header") or values.get("footer")
                if not cells and not edge and (labelled or not run):
                    continue
                if values.get("header"):
                    header.append(cells)
                elif values.get("footer"):
                    footer.append(cells)
                elif labelled:
                    raise _Degrade("misplaced_tag", detail="table-row")
                elif run:
                    groups[-1][1].append(cells)
                else:
                    groups.append((None, [cells]))
                    run = True
                continue
            section = self.attributes(child)
            label = section.get("label")
            if section.get("header") and section.get("footer"):
                raise _Degrade("invalid_attribute", "footer")
            kind = "header" if section.get("header") else "footer" if section.get("footer") else None
            if label is not None and (kind or not label.strip()):
                raise _Degrade("invalid_attribute", "label")
            rows: list[list[dict[str, Any]]] = []
            for row in self.only(child, "table-row"):
                values, cells = self.table_row(row)
                if values.get("header") or values.get("footer"):
                    # A row's place comes from its section.
                    raise _Degrade("misplaced_tag", detail="table-row")
                rows.append(cells)
            if kind == "header":
                header.extend(rows)
            elif kind == "footer":
                footer.extend(rows)
            elif label is None and labelled and any(rows):
                raise _Degrade("misplaced_tag", detail="table-section")
            else:
                labelled = labelled or label is not None
                groups.append((label, rows))
                run = False
        # An empty row stays only where a span from above covers some of its columns: it gives
        # that span its rows, and its free columns are filled below like a short row's.
        for rows in (header, *(rows for _, rows in groups), footer):
            rows[:] = _reached(rows)
        plain = sum(len(rows) for _, rows in groups)
        sections = sum(1 for label, _ in groups if label is not None)
        if not plain:
            raise _Degrade("misplaced_tag", detail="table-row")
        if (len(header) > MAX_HEADER_ROWS or len(footer) > MAX_FOOTER_ROWS
                or plain + sections + len(footer) > MAX_TABLE_ROWS):
            raise _Degrade("too_large")
        placed = [_place_cells(rows) for rows in (header, *(rows for _, rows in groups), footer)]
        columns = max((width for widths in placed for width, _ in widths), default=0)
        if columns > MAX_TABLE_COLUMNS:
            raise _Degrade("too_large")
        for rows, widths in zip((header, *(rows for _, rows in groups), footer), placed):
            for line, (_, taken) in zip(rows, widths):
                # A short row is filled with empty cells, as a GFM table is.
                line.extend({"content": []} for _ in range(columns - taken))
        lines: list[list[dict[str, Any]]] = []
        section_rows: list[int] = []
        for label, rows in groups:
            if label is not None:
                section_rows.append(len(lines))
                cell: dict[str, Any] = {"content": [{"text": label.strip()}]}
                if columns > 1:
                    cell["colSpan"] = columns
                lines.append([cell])
            lines.extend(rows)
        lines.extend(footer)
        component: dict[str, Any] = {"id": self._id(parent, "t"), "component": TABLE,
                                     "columns": [{"align": "start"} for _ in range(columns)], "rows": lines}
        if header:
            component["header"] = header
        if section_rows:
            component["sectionRows"] = section_rows
        if footer:
            component["footerRows"] = len(footer)
        return [self._add(parent, component)]

    def video(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        data_path = values.get("data")
        if data_path is None:
            raise _Degrade("invalid_attribute", "data")
        video = self.read_path("data", data_path)
        if video is not ASSUMED:
            if (not isinstance(video, dict) or stable_id(video.get("id")) is None
                    or display_text(video.get("title"), max_len=200) is None):
                raise _Degrade("invalid_video_data", "data")
            normalized = dict(video)
            for key, validate in (("poster", image_reference), ("url", link_reference)):
                address = video.get(key)
                if address is None:
                    continue
                url = validate(address)
                if url is None:
                    self.note("invalid_video_data", node.tag.start, node.name, key)
                    normalized.pop(key)
                else:
                    normalized[key] = url
            if normalized != video:
                previous = self.normalized_paths.get(data_path, MISSING)
                self.journal.append(("normalized_path", data_path, previous))
                self.normalized_paths[data_path] = normalized
        return [self._add(parent, {
            "id": self._id(parent, "v"), "component": MEDIA_FRAME,
            "media": {"path": f"{data_path}/poster"},
            "title": {"path": f"{data_path}/title"},
            "fallbackUrl": {"path": f"{data_path}/url"},
            "tapAction": {"event": {"name": "playVideo", "context": {
                "id": {"path": f"{data_path}/id"},
                "_littlepress": {"handler": "host", "risk": "low", "loadingBehavior": "component", "invokesModel": False},
            }}},
        })]

    def image(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        # A leading slash stays a JSON Pointer. The Host decides whether to load
        # the resolved image reference.
        source = values.get("src")
        if isinstance(source, str) and source.startswith("/"):
            pointer = source
            if source.startswith(DATA_PREFIX) and DATA_KEY not in self.data:
                pointer = source[len(DATA_PREFIX) - 1:]
            source = resolve_pointer(self.data, pointer)
            if source is MISSING or not isinstance(source, str):
                raise _Degrade("image_source_not_allowed", "src")
        source = image_reference(source)
        if source is None:
            raise _Degrade("unsafe_image", "src")
        # A tap does one thing: open the renderer's own preview, or send a declared Host event
        # (the Host opens its own viewer or page). Nothing else can be tapped on an image.
        tap: dict[str, Any] | None = None
        if "action" in values:
            if values.get("preview"):
                raise _Degrade("invalid_attribute", "preview")
            if not (values.get("alt", "").strip() or values.get("caption", "").strip()):
                # A button needs a name: the image's alt text, or else its caption.
                raise _Degrade("invalid_attribute", "alt")
            tap = self.host_event(values)
        elif "payload" in values:
            raise _Degrade("invalid_attribute", "payload")
        block_id = self._id(parent, "v")
        self.store("images", block_id, source)
        component: dict[str, Any] = {"id": block_id, "component": IMAGE,
                                     "source": {"path": f"/{IMAGE_DATA_KEY}/images/{block_id}"},
                                     "alt": values.get("alt", ""), "ratio": values.get("ratio", "wide")}
        if values.get("caption"):
            component["caption"] = values["caption"]
        if values.get("preview"):
            component["preview"] = True
        if tap is not None:
            # While the answer streams, the renderers ignore every tap, so it is sent as is.
            component["tapAction"] = tap
        return [self._add(parent, component)]

    # -- carousels -------------------------------------------------------------------------------

    def media_items(self, node: Element, names: frozenset[str]) -> list[Element]:
        items: list[Element] = []
        for entry in node.children:
            if isinstance(entry, Text):
                if self.text[entry.start:entry.end].strip():
                    raise _Degrade("misplaced_tag", detail="text")
            elif entry.name not in names:
                raise _Degrade("misplaced_tag", detail=entry.name)
            else:
                items.append(entry)
        if len(items) > MAX_CAROUSEL_ITEMS:
            raise _Degrade("too_large")
        return items

    def image_group(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        """Lay out ordinary images with the existing carousel or grid."""
        carousel = values.get("layout") == "carousel"
        ratio = values.get("ratio", "feature" if carousel else "wide")
        images = []
        for item in self.media_items(node, frozenset({"image"})):
            attrs = {"ratio": ratio, **item.tag.attrs}
            if carousel and "action" not in attrs:
                attrs.setdefault("preview", True)
            images.append(replace(item, tag=replace(item.tag, attrs=attrs)))
        if carousel:
            return self.carousel_block(node, {}, parent, items=images)
        return self.grid(replace(node, children=list(images)), {}, parent, min_item_width="compact")

    def carousel_block(self, node: Element, values: dict[str, Any], parent: str | None,
                       *, items: list[Element] | None = None) -> list[str]:
        """A row of items that swipes sideways: ``LPPager_Default``, one child per item."""

        if self.carousel_depth:
            # A carousel inside a carousel's item would swipe inside a swipe.
            raise _Degrade("misplaced_tag", detail="carousel")
        if items is None:
            items = self.media_items(node, CAROUSEL_ITEMS)
        label = values.get("label", "")
        if len(label) > MAX_CAROUSEL_LABEL:
            raise _Degrade("invalid_attribute", "label")
        block_id = self._id(parent, "w")
        component: dict[str, Any] = {"id": block_id, "component": PAGER, "children": []}
        if label.strip():
            component["label"] = " ".join(label.split())
        for key in ("gap", "visibleItems", "showArrows"):
            if key in values:
                component[key] = values[key]
        self._add(parent, component)
        self.carousel, self.carousel_depth = block_id, self.carousel_depth + 1
        try:
            # An item that cannot be drawn shows its words in its place, as an item of its own.
            for item in items:
                component["children"].extend(self.element(item, block_id))
        finally:
            self.carousel, self.carousel_depth = None, self.carousel_depth - 1
        if not component["children"]:
            self._drop(parent, block_id)
            return []
        return [block_id]

    def carousel_item(self, node: Element, parent: str | None) -> list[str]:
        """One item of blocks (cards, text, images, buttons), stacked in one column."""

        carousel, self.carousel = self.carousel, None
        try:
            return self.container(node, parent, "s", {
                "component": STACK, "axis": "vertical", "gap": "sm", "align": "stretch", "justify": "start",
                "wrap": False})
        finally:
            self.carousel = carousel

    # -- writing blocks --------------------------------------------------------------------------

    def writing_block(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        """Lay out Markdown and a local copy button using existing Answer components."""

        source = textwrap.dedent(self.raw_source(node))
        tokens = _MDX.parse(source)
        for token in tokens:
            for span in token.children or []:
                if span.type == "softbreak":
                    span.type = "hardbreak"

        block_id = self._id(parent, "w")
        card: dict[str, Any] = {
            "id": block_id, "component": CARD, "tone": "default", "padding": "standard", "children": [],
        }
        self._add(parent, card)
        children = self.blocks(tokens, 0, len(tokens), block_id)
        body_text = self.writing_text(children)
        if not body_text.strip():
            self._drop(parent, block_id)
            return []

        subject = " ".join(values.get("subject", "").split())
        if subject:
            subject_id = self._id(block_id, "h")
            card["children"].append(self._add(block_id, {
                "id": subject_id, "component": RICH_TEXT, "role": "heading", "content": [{"text": subject}],
            }))
        if subject and values.get("variant") == "email":
            divider = self._id(block_id, "d")
            card["children"].append(self._add(block_id, {"id": divider, "component": DIVIDER, "emphasis": "normal"}))
        card["children"].extend(children)

        copy_text = f"{subject}\n\n{body_text}" if subject else body_text
        button_id = self._id(block_id, "u")
        self.store("writing", button_id, copy_text)
        card["children"].append(self._add(block_id, {
            "id": button_id, "component": BUTTON, "intent": "ghost", "label": "Copy",
        }))
        return [block_id]

    def writing_text(self, ids: Sequence[str]) -> str:
        """Read the text from the same blocks the renderers display."""

        parts: list[str] = []
        for block_id in ids:
            component = self.out.components[block_id]
            kind = component["component"]
            if kind == RICH_TEXT:
                parts.append(plain_text(component))
            elif kind == CODE_BLOCK:
                parts.append(component["code"].rstrip("\n"))
            elif kind == MATH:
                parts.append(component["tex"])
            elif kind == TABLE:
                rows = [*component.get("header", []), *component["rows"]]
                parts.append("\n".join("\t".join(plain_text(cell) for cell in row) for row in rows))
            elif kind == LIST:
                lines = []
                for index, item_id in enumerate(component["children"]):
                    item = self.out.components[item_id]
                    marker = f"{component.get('start', 1) + index}." if component["ordered"] else "-"
                    if "checked" in item:
                        marker += " [x]" if item["checked"] else " [ ]"
                    content = self.writing_text(item["children"]).replace("\n", "\n" + " " * (len(marker) + 1))
                    lines.append(f"{marker} {content}")
                parts.append("\n".join(lines))
            elif kind == DIVIDER:
                parts.append("—")
            else:
                parts.append(self.writing_text(component.get("children", [])))
        return "\n\n".join(parts).rstrip()

    # -- buttons ---------------------------------------------------------------------------------

    def follow_up(self, node: Element, parent: str | None) -> list[str]:
        body = self.plain(node.children)
        if node.broken is not None:
            return self.markdown(_plain_text(body), parent)
        label = body
        try:
            query = self.attributes(node).get("query", "").strip()
            if not query or any(isinstance(child, Element) for child in node.children):
                raise _Degrade("invalid_follow_up")
            label = body or query
            if self.follow_up_count == MAX_FOLLOW_UPS:
                raise _Degrade("follow_up_limit")
        except _Degrade as reason:
            self.note(reason.code, node.tag.start, node.name, reason.attr)
            return self.markdown(_plain_text(label), parent)
        self.follow_up_count += 1
        block_id = self._id(parent, "u")
        if self.first_follow_up is None:
            self.first_follow_up = block_id
        return [self._add(parent, {
            "id": block_id, "component": BUTTON, "intent": "ghost", "label": label,
            "fullWidth": True,
            "fallback": {"strategy": "hide"},
            "tapAction": {"event": {"name": "followUp", "context": {"query": query, "_littlepress": {
                "handler": "host", "risk": "low", "loadingBehavior": "component", "invokesModel": False,
            }}}},
        })]

    def button(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        kinds = [attr for attr in TAP_ATTRIBUTES if attr in values]
        if values.get("submit") or values.get("type") == "submit":
            return self.submit_button(node, values, kinds)
        if len(kinds) > 1:
            raise _Degrade("invalid_attribute", kinds[1])
        if "value" in values and kinds != ["set"]:
            raise _Degrade("invalid_attribute", "value")
        if "payload" in values and kinds != ["action"]:
            raise _Degrade("invalid_attribute", "payload")
        kind = kinds[0] if kinds else "action"
        tap = self.host_event(values) if kind == "action" else self.local_action(kind, values)
        label = values.get("label") or self.plain(node.children)
        if not label:
            raise _Degrade("invalid_attribute", "label")
        intent = values.get("intent") or _BUTTON_VARIANTS.get(values.get("variant", ""), "accent")
        component: dict[str, Any] = {"id": self._id(parent, "u"), "component": BUTTON, "label": label,
                                     "intent": intent, "tapAction": tap}
        if "disabled" in values:
            component["disabled"] = self.flag("disabled", values["disabled"])
        if "size" in values:
            component["size"] = values["size"]
        if values.get("block") or values.get("fullWidth"):
            component["fullWidth"] = True
        # While the answer streams, the renderers ignore every tap, so the button is sent as is.
        return [self._add(parent, component)]

    def host_event(self, values: dict[str, Any]) -> dict[str, Any]:
        """A Host event for a declared action, its payload checked against the action's schema."""

        name = values.get("action")
        action = self.actions.get(name) if isinstance(name, str) else None
        if action is None:
            raise _Degrade("undeclared_action", "action")
        payload = _payload(values.get("payload", "{}"))
        if payload is None:
            raise _Degrade("invalid_payload", "payload")
        _check_payload(action.payload_schema, payload)
        return {"event": {"name": action.name, "context": {**_event_metadata(action), **payload}}}

    def local_action(self, kind: str, values: dict[str, Any]) -> dict[str, Any]:
        """A renderer-local ``functionCall``: toggle, set, copy or open an address."""

        raw = values[kind]
        if kind == "href":
            target = link_target(raw)
            if target is None:
                raise _Degrade("unsafe_link", "href")
            return _call("openUrl", url=target)
        if kind == "copy":
            if raw.startswith(DATA_PREFIX):
                text = self.read_path("copy", raw, assume="")
                if not isinstance(text, str):
                    raise _Degrade("invalid_attribute", "copy")
                return _call("copyText", text={"path": raw})
            if not 1 <= len(raw) <= MAX_COPY_LENGTH:
                raise _Degrade("invalid_attribute", "copy")
            return _call("copyText", text=raw)
        current = self.read_path(kind, raw, assume=False if kind == "toggle" else "")
        if kind == "toggle":
            if not isinstance(current, bool):
                raise _Degrade("invalid_attribute", "toggle")
            return _call("toggleLocalFlag", path=raw)
        if "value" not in values:
            raise _Degrade("invalid_attribute", "value")
        value = _coerce(values["value"], current)
        if value is MISSING:
            raise _Degrade("invalid_attribute", "value")
        return _call("setValue", path=raw, value=value)

    def submit_button(self, node: Element, values: dict[str, Any], kinds: list[str]) -> list[str]:
        """A form's submit button: its words become the form's ``submitLabel``."""

        if self.form is None or self.form.submit_label is not None:
            raise _Degrade("misplaced_tag")
        if kinds or "payload" in values or "value" in values:
            raise _Degrade("invalid_attribute", (kinds or ["payload" if "payload" in values else "value"])[0])
        label = values.get("label") or self.plain(node.children)
        if not label:
            raise _Degrade("invalid_attribute", "label")
        disabled = values.get("disabled", False)
        # The submit button is the form's own; LPForm disables it only as a whole, by a literal.
        if not isinstance(disabled, bool) and disabled not in ("true", "false"):
            raise _Degrade("invalid_attribute", "disabled")
        if node.tag.attrs.get("visible", True) not in (True, "true"):
            # The form draws its submit button and cannot hide it alone.
            raise _Degrade("invalid_attribute", "visible")
        # Only a submit button that is valid as a whole writes the form's label and state.
        for attr in ("intent", "variant", "size", "block", "fullWidth"):
            if attr in node.tag.attrs:
                # The form draws its submit button; it has no property for these.
                self.note("ignored_attribute", node.tag.start, node.name, attr)
        self.form.submit_label = label
        self.form.submit_disabled = disabled in (True, "true")
        return []

    # -- controls --------------------------------------------------------------------------------

    def control(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        name = node.name
        path = values.get("bind")
        if path is None:
            raise _Degrade("invalid_attribute", "bind")
        if node.tag.start in self.conflicts:
            raise _Degrade("conflicting_path", "bind")
        current = self.read_path("bind", path, own=node.tag.start)
        field_id = self.field_id(values, path)
        if name in OPTION_TAGS:
            label = values.get("label") or values.get("placeholder") or ""
        else:
            label = values.get("label") or values.get("placeholder") or self.plain(node.children)
        if not label:
            raise _Degrade("invalid_attribute", "label")
        # While the answer streams the renderers hold every control, so it is sent as written.
        base: dict[str, Any] = {"fieldId": field_id, "valuePath": path, "label": label,
                                "disabled": bool(values.get("disabled"))}
        if name in ("input", "textarea", "date-picker"):
            block_id = self._id(parent, "e")
            component = {"id": block_id, "component": INPUT, **base, **self.input_props(name, values, current)}
        elif name == "checkbox":
            if not isinstance(current, bool):
                raise _Degrade("invalid_attribute", "bind")
            block_id = self._id(parent, "y")
            component = {"id": block_id, "component": CHECKBOX, **base, "required": bool(values.get("required"))}
            if "lineThrough" in values:
                component["lineThrough"] = values["lineThrough"]
        elif name == "slider":
            block_id = self._id(parent, "j")
            component = {"id": block_id, "component": SLIDER, **base, **self.slider_props(values, current)}
        else:
            block_id = self._id(parent, "o" if name == "select" else "r")
            binding, literal = self.options(node, values, block_id, current)
            component = {"id": block_id, "component": SELECT if name == "select" else CHOICE_GROUP, **base,
                         "options": binding, "required": bool(values.get("required"))}
            if name == "select":
                if values.get("placeholder") and values.get("label"):
                    component["placeholder"] = values["placeholder"]
            else:
                component["multiple"] = False
                if name == "segmented-control":
                    component["variant"] = "segmented"
            if literal is not None:
                self.store("options", block_id, literal)
        if self.form is not None:
            self.form.fields.append((field_id, path))
        self.journal.append(("drawn", node.tag.start, self.drawn_controls.get(node.tag.start)))
        self.drawn_controls[node.tag.start] = component["id"]
        return [self._add(parent, component)]

    def field_id(self, values: dict[str, Any], path: str) -> str:
        """The control's ``fieldId``: its ``name``, or one made from the last segment of its path.

        Within a form every field needs its own id and path; a form's payload names its fields.
        """

        name = values.get("name")
        field_id: str
        if name is not None:
            if not isinstance(name, str) or not _FIELD_ID.fullmatch(name):
                raise _Degrade("invalid_attribute", "name")
            field_id = name
        else:
            last = (_data_segments(path) or ["field"])[-1]
            field_id = re.sub(r"[^A-Za-z0-9_.-]", "_", last)
            if not re.match(r"[A-Za-z]", field_id):
                field_id = "f" + field_id
            field_id = field_id[:80]
        if self.form is not None:
            if any(existing == field_id for existing, _ in self.form.fields):
                raise _Degrade("invalid_attribute", "name")
            if any(existing == path for _, existing in self.form.fields):
                raise _Degrade("invalid_attribute", "bind")
        return field_id

    def input_props(self, name: str, values: dict[str, Any], current: Any) -> dict[str, Any]:
        input_type = {"textarea": "textarea", "date-picker": "date"}.get(name) or values.get("inputType", "text")
        numeric = _is_number(current)
        if not isinstance(current, str) and not (numeric and input_type in ("text", "number")):
            raise _Degrade("invalid_attribute", "bind")
        props: dict[str, Any] = {
            "value": {"path": values["bind"]}, "inputType": input_type,
            "validation": "iso-date" if input_type == "date" else _INPUT_VALIDATION.get(input_type, "none"),
            "required": bool(values.get("required"))}
        if values.get("placeholder") and values.get("label"):
            props["placeholder"] = values["placeholder"]
        if input_type == "textarea":
            props["rows"] = values.get("rows", 4)
        if input_type == "date":
            if current != "" and normalize_input_bound(str(current), "date") is None:
                raise _Degrade("invalid_attribute", "bind")
            for key in ("min", "max"):
                if key in values:
                    if normalize_input_bound(values[key], "date") is None:
                        raise _Degrade("invalid_attribute", key)
                    props[key] = values[key]
            if "min" in props and "max" in props and props["min"] > props["max"]:
                raise _Degrade("invalid_attribute", "max")
        return props

    def slider_props(self, values: dict[str, Any], current: Any) -> dict[str, Any]:
        low, high, step = values.get("min", 0), values.get("max", 100), values.get("step", 1)
        if not low < high:
            raise _Degrade("invalid_attribute", "max")
        if not step > 0:
            raise _Degrade("invalid_attribute", "step")
        if not _is_number(current):
            raise _Degrade("invalid_attribute", "bind")
        ticks = (current - low) / step
        if not low <= current <= high or abs(ticks - round(ticks)) > 1e-9:
            raise _Degrade("invalid_attribute", "bind")
        props: dict[str, Any] = {"min": low, "max": high, "step": step}
        if "marks" in values:
            props["marks"] = self.slider_marks(values["marks"], low, high)
        return props

    def slider_marks(self, raw: str, low: float, high: float) -> list[dict[str, Any]]:
        """A slider's labelled stops: a JSON array written in the tag, or a ``/data/`` path to one,
        read now. Each is ``{"value": number, "label"?: text}``, inside ``min``..``max``, at most
        ``MAX_SLIDER_MARKS``, no value twice."""

        if raw.startswith("/"):
            marks = self.read_path("marks", raw, assume=[])
        else:
            try:
                marks = json.loads(raw)
            except ValueError:
                raise _Degrade("invalid_attribute", "marks") from None
        if not isinstance(marks, list) or len(marks) > MAX_SLIDER_MARKS:
            raise _Degrade("invalid_attribute", "marks")
        out: list[dict[str, Any]] = []
        seen: set[float] = set()
        for mark in marks:
            if not isinstance(mark, dict) or not set(mark) <= {"value", "label"} or not _is_number(mark.get("value")):
                raise _Degrade("invalid_attribute", "marks")
            value = mark["value"]
            label = mark.get("label")
            if not low <= value <= high or value in seen or (
                    "label" in mark and (not isinstance(label, str) or not label.strip() or len(label) > MAX_MARK_LABEL)):
                raise _Degrade("invalid_attribute", "marks")
            seen.add(value)
            out.append({"value": value, **({"label": label} if "label" in mark else {})})
        return out

    def options(self, node: Element, values: dict[str, Any], block_id: str,
                current: Any) -> tuple[dict[str, str], list[dict[str, Any]] | None]:
        """The choices of a select or radio group: a ``/data/`` path, or ``option`` / ``radio`` tags.

        Written-out choices go to ``/answer/options/<id>`` in the data model, which the
        component binds to as it binds to choices from ``data``.
        """

        written = self.only(node, OPTION_TAGS[node.name])
        literal: list[dict[str, Any]] | None = None
        if "options" in values:
            if written:
                raise _Degrade("invalid_attribute", "options")
            entries = self.read_path("options", values["options"], assume=[{"value": "assumed", "label": "Assumed"}])
            binding = {"path": values["options"]}
        else:
            entries = literal = [self.option(child) for child in written]
            binding = {"path": f"/{IMAGE_DATA_KEY}/options/{block_id}"}
        if not isinstance(entries, list) or not 1 <= len(entries) <= MAX_OPTIONS:
            raise _Degrade("invalid_attribute", "options")
        seen: set[str] = set()
        for entry in entries:
            if (not isinstance(entry, dict) or not isinstance(entry.get("value"), str) or not entry["value"]
                    or not isinstance(entry.get("label"), str) or not entry["label"]
                    or not isinstance(entry.get("disabled", False), bool) or entry["value"] in seen):
                raise _Degrade("invalid_attribute", "options")
            seen.add(entry["value"])
        if not isinstance(current, str) or (current and current not in seen):
            raise _Degrade("invalid_attribute", "bind")
        return binding, literal

    def option(self, child: Element) -> dict[str, Any]:
        values = self.attributes(child)
        label = values.get("label") or self.plain(child.children)
        if not values.get("value") or not label:
            raise _Degrade("invalid_attribute", "value" if not values.get("value") else "label")
        entry: dict[str, Any] = {"value": values["value"], "label": label}
        if values.get("disabled"):
            entry["disabled"] = True
        return entry

    def form_block(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        """A form posting its fields, named by their ``name``, to a declared Host action."""

        if self.form is not None:
            raise _Degrade("misplaced_tag", detail="form")
        name = values.get("action")
        action = self.actions.get(name) if isinstance(name, str) else None
        if action is None:
            raise _Degrade("undeclared_action", "action")
        literal = _payload(values.get("payload", "{}"))
        if literal is None:
            raise _Degrade("invalid_payload", "payload")
        # The fields start as drafts, so only the literal part is checked here; the Host
        # validates the whole payload it receives.
        _check_payload({key: rule for key, rule in action.payload_schema.items() if key != "required"}, literal)
        block_id = self._id(parent, "f")
        component: dict[str, Any] = {"id": block_id, "component": FORM, "children": [], "submitLabel": "",
                                     "submitAction": {}, "disabled": bool(values.get("disabled"))}
        if values.get("title"):
            component["title"] = values["title"]
        if values.get("progress"):
            # The renderers count the required fields done above the controls.
            component["progress"] = True
        self._add(parent, component)
        self.form = scope = _Form()
        try:
            component["children"] = self.block_content(node.children, block_id)
        finally:
            self.form = None
        if not component["children"]:
            raise _Degrade("misplaced_tag", detail="form")
        if scope.submit_failed or node.lost_submit:
            # A submit button that falls back cannot leave a working form behind it.
            raise _Degrade("invalid_attribute", "submit")
        label = values.get("submitLabel") or scope.submit_label
        if not label:
            raise _Degrade("invalid_attribute", "submitLabel")
        properties = action.payload_schema.get("properties", {})
        fields = {field_id: {"path": path} for field_id, path in scope.fields if field_id in properties}
        context = {**literal, **fields}
        if any(key not in context for key in action.payload_schema.get("required", [])):
            raise _Degrade("invalid_payload", "payload: required")
        component["submitLabel"] = label
        if scope.submit_disabled:
            component["disabled"] = True
        component["submitAction"] = {"event": {"name": action.name, "context": {**_event_metadata(action), **context}}}
        return [block_id]

    # -- script blocks ---------------------------------------------------------------------------

    def raw_source(self, node: Element) -> str:
        """What a raw tag holds, verbatim: everything between its tags. A script block's program
        is that, without a code fence that wraps all of it (``unfenced``)."""

        if node.close is None or node.close is node.tag:
            return ""
        return self.text[node.tag.end:node.close.start]

    def raw_fallback(self, node: Element) -> str:
        """The words a script block or svg shows in place of itself, on one line."""

        if node.name == "svg":
            end = node.close.end if node.close is not None else len(self.text)
            return svg_fallback(self.text[node.tag.start:end])
        value = node.tag.attrs.get("fallback")
        return " ".join(value.split()) if isinstance(value, str) else ""

    def script_block(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        fallback = self.raw_fallback(node)
        if not fallback or len(fallback) > 4096:
            raise _Degrade("invalid_attribute", "fallback")
        program = unfenced(self.raw_source(node))
        if not program.strip():
            raise _Degrade("script_invalid", detail="empty")
        title = display_text(values.get("title"), max_len=120)
        if "title" in values and title is None:
            raise _Degrade("invalid_attribute", "title")
        return self.aegis(program, fallback, values.get("maxHeight"), parent, title=title, chrome=values.get("chrome"))

    def svg_block(self, node: Element, parent: str | None) -> list[str]:
        if not self.raw_source(node).strip():
            raise _Degrade("script_invalid", detail="empty")
        try:
            program, fallback = svg_program(self.text[node.tag.start:node.close.end if node.close else len(self.text)])
        except SvgError as problem:
            raise _Degrade(problem.code, detail=problem.detail) from None
        return self.aegis(program, fallback, None, parent)

    def aegis(self, program: str, fallback: str, max_height: int | None, parent: str | None,
              *, title: str | None = None, chrome: str | None = None) -> list[str]:
        """An ``LPAegisBlock_Default`` running ``program`` once the checker has passed it."""

        if self.aegis_count >= MAX_SCRIPT_BLOCKS:
            raise _Degrade("script_limit", detail=f"more than {MAX_SCRIPT_BLOCKS} script blocks")
        if len(program.encode("utf-8")) > MAX_PROGRAM_BYTES:
            raise _Degrade("script_limit", detail=f"program over {MAX_PROGRAM_BYTES} bytes")
        result = self.scripts.check(program)
        if result.status == "invalid":
            raise _Degrade("script_invalid", detail=result.code)
        if result.status == "timeout":
            raise _Degrade("script_timeout")
        if result.status != "ok" or result.compiled is None or result.runtime is None:
            raise _Degrade("script_unavailable", detail=result.code)
        if len(result.compiled) > MAX_COMPILED_BYTES:
            raise _Degrade("script_limit", detail=f"compiled program over {MAX_COMPILED_BYTES} bytes")
        try:
            manifest = artifact_manifest(result.compiled, result.runtime, fallback)
        except AegisArtifactError:
            raise _Degrade("invalid_attribute", "fallback") from None
        component: dict[str, Any] = {"id": self._id(parent, "z"), "component": AEGIS, "artifact": manifest,
                                     "fallback": {"strategy": "replace_with_text", "text": fallback}}
        if max_height is not None:
            component["maxHeight"] = max_height
        if title is not None:
            component["title"] = title
        if chrome is not None:
            component["chrome"] = chrome
        self.journal.append(("aegis",))
        self.aegis_count += 1
        self.assets[manifest["source"]["asset_key"]] = result.compiled
        return [self._add(parent, component)]

    # -- charts ----------------------------------------------------------------------------------

    def chart(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        """``chart`` and ``pie-chart`` drawn by the InsightChart components, rows from ``data``."""

        kind = "pie" if node.name == "pie-chart" else values.get("type", "bar")
        component_name = CHART_COMPONENTS[kind]
        shapes = catalog_data_shapes(component_name)
        if "data" not in values:
            raise _Degrade("invalid_attribute", "data")
        rows = self.read_path("data", values["data"])
        if rows is ASSUMED:
            # Rows another tag would have to supply: in a lenient compile the chart is drawn.
            return [self._add(parent, {"id": self._id(parent, "a"), "component": component_name})]
        items = shapes.get("items", {})
        if (not isinstance(rows, list) or not items.get("minItems", 1) <= len(rows) <= items.get("maxItems", 20)
                or not all(isinstance(row, dict) for row in rows)):
            raise _Degrade("invalid_chart_data", "data")
        label_field = values.get("xAxis", "label")
        if not _FIELD_NAME.fullmatch(label_field):
            raise _Degrade("invalid_attribute", "xAxis")
        # A scatter's x is a value on an axis; every other chart's is a category name.
        if not all(_is_number(row.get(label_field)) or kind != "scatter" and isinstance(row.get(label_field), str)
                   and row[label_field] for row in rows):
            raise _Degrade("invalid_chart_data", "xAxis")
        if "series" in values:
            series = [entry.strip() for entry in values["series"].split(",")]
            if any(not _FIELD_NAME.fullmatch(entry) for entry in series) or len(set(series)) != len(series):
                raise _Degrade("invalid_attribute", "series")
        elif kind == "scatter":
            # Rows may hold a number for some series only, so every row says which fields are numbers.
            series = list(dict.fromkeys(key for row in rows for key, value in row.items()
                                        if key != label_field and _is_number(value)))
        else:
            series = [key for key, value in rows[0].items() if key != label_field and _is_number(value)]
        if not 1 <= len(series) <= shapes.get("seriesFields", {}).get("maxItems", 1):
            raise _Degrade("invalid_chart_data", "series")
        if kind == "scatter":
            # A row is a point per series it has a number for: a missing (or null) value is no
            # point, a value of any other kind is bad data, and every series needs a point.
            numbers = [row[entry] for row in rows for entry in series if row.get(entry) is not None]
            if not all(any(_is_number(row.get(entry)) for row in rows) for entry in series):
                raise _Degrade("invalid_chart_data", "series")
            # Values too large for the axes to span: the renderers would draw the fallback.
            if any(abs(row[label_field]) >= MAX_SCATTER_MAGNITUDE for row in rows):
                raise _Degrade("invalid_chart_data", "xAxis")
            if any(_is_number(number) and abs(number) >= MAX_SCATTER_MAGNITUDE for number in numbers):
                raise _Degrade("invalid_chart_data", "series")
        else:
            numbers = [row.get(entry) for row in rows for entry in series]
        if not all(_is_number(number) for number in numbers):
            raise _Degrade("invalid_chart_data", "series")
        component: dict[str, Any] = {"id": self._id(parent, "a"), "component": component_name,
                                     "items": {"path": values["data"]}, "labelField": label_field,
                                     "seriesFields": series}
        if "seriesLabels" in values:
            labels = [entry.strip() for entry in values["seriesLabels"].split(",")]
            if len(labels) != len(series) or not all(labels):
                raise _Degrade("invalid_attribute", "seriesLabels")
            component["seriesLabels"] = labels
        if "layout" in values and kind != "bar":
            raise _Degrade("invalid_attribute", "layout")
        if "stacked" in values and kind not in ("bar", "area"):
            raise _Degrade("invalid_attribute", "stacked")
        if "xAxisLabel" in values and kind != "scatter":
            raise _Degrade("invalid_attribute", "xAxisLabel")
        stacked = bool(values.get("stacked"))
        if kind == "bar":
            # As in Recharts, `layout="vertical"` lays the bars out horizontally.
            component["orientation"] = "horizontal" if values.get("layout") == "vertical" else "vertical"
            component["variant"] = "stacked" if stacked else "grouped"
        elif kind == "area":
            component["variant"] = "stacked" if stacked else "overlay"
        elif kind == "pie":
            component["variant"] = "donut" if values.get("donut") else "pie"
        if (kind in ("pie", "area") or stacked) and any(number < 0 for number in numbers):
            raise _Degrade("invalid_chart_data", "series")
        if kind == "pie" and not any(number > 0 for number in numbers):
            raise _Degrade("invalid_chart_data", "series")
        for key in ("title", "caption", "unit", "summary", "xAxisLabel"):
            if values.get(key):
                component[key] = values[key]
        return [self._add(parent, component)]

    # -- downloads -------------------------------------------------------------------------------

    def download(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        """``download``: a button that saves the value at a ``/data/`` path as a CSV or JSON file.

        Only a path the request's ``exports`` lists, or one below it, may be saved; reading a path
        is not enough. The value must be a list of flat objects (then ``columns`` gives the header
        order: object keys have no order every platform keeps) or a 2-D list whose first row is
        the header. The renderers write the file; nothing is stored on a server.
        """

        path = values.get("data")
        if path is None:
            raise _Degrade("invalid_attribute", "data")
        if not isinstance(path, str) or _data_segments(path) is None:
            raise _Degrade("invalid_path", "data")
        if not exported(path, self.exports):
            raise _Degrade("export_not_allowed", "data")
        format = values.get("format", "csv")
        columns: list[str] | None = None
        if "columns" in values:
            columns = [entry.strip() for entry in values["columns"].split(",")]
            if (not 1 <= len(columns) <= MAX_DOWNLOAD_COLUMNS or len(set(columns)) != len(columns)
                    or any(not entry or len(entry) > MAX_COLUMN_NAME for entry in columns)):
                raise _Degrade("invalid_attribute", "columns")
            if unicode_clash((), columns) is not None:
                # Two columns that are one name in two Unicode forms: platforms tell them apart differently.
                raise _Degrade("invalid_attribute", "columns")
        label = values.get("label") or self.plain(node.children) or f"Download {format.upper()}"
        if len(label) > MAX_DOWNLOAD_LABEL:
            raise _Degrade("too_large", "label")
        rows = self.read_path("data", path)
        if rows is not ASSUMED:
            shape = table_shape(rows)
            if shape is None:
                raise _Degrade("invalid_download_data", "data")
            if shape == "objects" and rows and columns is None:
                raise _Degrade("invalid_download_data", "columns")
            if shape == "objects" and rows and columns is not None:
                clash = unicode_clash(rows, columns)
                if clash is not None:
                    # Keys that are one name in two Unicode forms: Swift would keep one value of the
                    # two, or fill another column than Web and Kotlin, so no file is offered.
                    raise _Degrade("invalid_download_data", f"unicode-{clash}")
            if leading_bom(rows, columns or ()):
                # Swift drops a leading U+FEFF when it decodes a string; Web and Kotlin keep it.
                raise _Degrade("invalid_download_data", "leading-bom")
            if shape == "rows" and rows and columns is not None:
                # A 2-D list's first row is its header; `columns` would be a second one.
                raise _Degrade("invalid_attribute", "columns")
        component: dict[str, Any] = {"id": self._id(parent, "o"), "component": DOWNLOAD, "data": {"path": path},
                                     "format": format, "filename": safe_filename(values.get("filename", ""), format),
                                     "label": label}
        if columns is not None:
            component["columns"] = columns
        # While the answer streams, the renderers keep the button disabled, so it is sent as is.
        return [self._add(parent, component)]

    # -- maps ------------------------------------------------------------------------------------

    def map_block(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        """``map`` drawn by ``LPMap_Default``, reading validated places from ``data``."""

        if "data" not in values:
            raise _Degrade("invalid_attribute", "data")
        title = values.get("title")
        if title is not None and display_text(title, max_len=200) is None:
            raise _Degrade("invalid_attribute", "title")
        caption = values.get("caption")
        if caption is not None and display_text(caption, max_len=500) is None:
            raise _Degrade("invalid_attribute", "caption")
        places = self.read_path("data", values["data"])
        if places is ASSUMED:
            return [self._add(parent, {"id": self._id(parent, "m"), "component": MAP,
                                       "places": {"path": values["data"]}})]
        has_order, normalized_places = _validate_map_places(places)
        if normalized_places is not None:
            path = values["data"]
            previous = self.normalized_paths.get(path, MISSING)
            self.journal.append(("normalized_path", path, previous))
            self.normalized_paths[path] = normalized_places
        component: dict[str, Any] = {
            "id": self._id(parent, "m"),
            "component": MAP,
            "places": {"path": values["data"]},
        }
        if title:
            component["title"] = title
        if caption:
            component["caption"] = caption
        if has_order:
            component["connectRoute"] = True
        return [self._add(parent, component)]

    # -- file lists ------------------------------------------------------------------------------

    def file_list_block(self, node: Element, values: dict[str, Any], parent: str | None) -> list[str]:
        """``file-list`` drawn as a stack of ``LPListRow_Default`` rows from ``data``."""

        if "data" not in values:
            raise _Degrade("invalid_attribute", "data")
        data_path = values["data"]
        files = self.read_path("data", data_path)
        stack_id = self._id(parent, "fl")
        if files is ASSUMED:
            return [self._add(parent, {
                "id": stack_id, "component": STACK, "axis": "vertical", "gap": "xs",
                "align": "stretch", "justify": "start", "wrap": False, "children": [],
            })]
        validated, normalized_files = _validate_file_list(files)
        if normalized_files is not None:
            previous = self.normalized_paths.get(data_path, MISSING)
            self.journal.append(("normalized_path", data_path, previous))
            self.normalized_paths[data_path] = normalized_files
        row_ids: list[str] = []
        for index, entry in enumerate(normalized_files or validated):
            row_id = self._id(stack_id, "r")
            kind = entry.get("kind")
            icon_name = FILE_LIST_KIND_ICONS.get(kind, "file") if isinstance(kind, str) else "file"
            row: dict[str, Any] = {
                "id": row_id,
                "component": LIST_ROW,
                "itemId": {"path": f"{data_path}/{index}/id"},
                "title": {"path": f"{data_path}/{index}/name"},
                "leadingIcon": icon_name,
            }
            if "subtitle" in entry:
                row["subtitle"] = {"path": f"{data_path}/{index}/subtitle"}
            if "url" in entry:
                row["tapAction"] = _call("openUrl", url={"path": f"{data_path}/{index}/url"})
            elif "url" not in validated[index]:
                row["tapAction"] = {
                    "event": {
                        "name": "openFile",
                        "context": {
                            "id": {"path": f"{data_path}/{index}/id"},
                            "_littlepress": {
                                "handler": "host",
                                "risk": "low",
                                "loadingBehavior": "component",
                                "invokesModel": False,
                            },
                        },
                    }
                }
            row_ids.append(self._add(stack_id, row))
        return [self._add(parent, {
            "id": stack_id,
            "component": STACK,
            "axis": "vertical",
            "gap": "xs",
            "align": "stretch",
            "justify": "start",
            "wrap": False,
            "children": row_ids,
        })]


#: Attributes that hold a tag's own words, in the order a fallback looks for them. When a tag
#: with no content (``<badge label="New"/>``) falls back to text, the first of these is what
#: the reader sees; no other attribute value is ever shown.
TEXT_ATTRIBUTES = ("label", "alt", "title", "text")
_MARKDOWN_PUNCTUATION = re.compile(r"([!-/:-@\[-`{-~])")


def _attribute_text(node: Element) -> str:
    """The tag's own words from its first text attribute, escaped to read as plain Markdown text."""

    for name in TEXT_ATTRIBUTES:
        value = node.tag.attrs.get(name)
        if isinstance(value, str) and value.strip():
            return _plain_text(value)
    return ""


def _plain_text(value: str) -> str:
    """``value`` on one line, escaped so Markdown reads it as the words it is."""

    return _MARKDOWN_PUNCTUATION.sub(r"\\\1", " ".join(value.split()))


def _reached(rows: list[list[dict[str, Any]]]) -> list[list[dict[str, Any]]]:
    """``rows`` without the empty rows no ``rowSpan`` above reaches."""

    kept: list[list[dict[str, Any]]] = []
    #: How many kept rows the spans so far reach down to.
    reach = 0
    for row in rows:
        if not row and len(kept) >= reach:
            continue
        kept.append(row)
        for cell in row:
            reach = max(reach, len(kept) - 1 + cell.get("rowSpan", 1))
    return kept


def _place_cells(rows: list[list[dict[str, Any]]]) -> list[tuple[int, int]]:
    """Each row's width and the columns it takes once its cells are placed, as HTML places
    them: each cell in the next column a ``rowSpan`` above has not taken. Raises
    ``invalid_table_span`` when a cell would cover a taken column or span past the last row."""

    taken: set[tuple[int, int]] = set()
    for at, row in enumerate(rows):
        column = 0
        for cell in row:
            while (at, column) in taken:
                column += 1
            wide, tall = cell.get("colSpan", 1), cell.get("rowSpan", 1)
            if at + tall > len(rows):
                raise _Degrade("invalid_table_span", "rowSpan")
            if any((at, column + step) in taken for step in range(wide)):
                raise _Degrade("invalid_table_span", "colSpan")
            taken.update((at + down, column + across) for down in range(tall) for across in range(wide))
            column += wide
    return [(max((column + 1 for row, column in taken if row == at), default=0),
             sum(1 for row, _ in taken if row == at)) for at in range(len(rows))]


def _attribute_value(rule: Attr, raw: str | bool) -> Any:
    """``raw`` read as ``rule`` says, or ``None`` when it does not fit."""

    if rule.kind == "raw":
        return raw
    if rule.kind == "bool":
        return raw if isinstance(raw, bool) else {"true": True, "false": False}.get(raw)
    if isinstance(raw, bool):
        return None
    if rule.kind == "text":
        return raw
    if rule.kind == "enum":
        return raw if raw in rule.values else None
    if rule.kind == "int":
        if not re.fullmatch(r"[0-9]{1,7}", raw):
            return None
        number = int(raw)
        return number if rule.low <= number <= rule.high else None
    if rule.kind == "number":
        if not _NUMBER.fullmatch(raw):
            return None
        parsed = float(raw)
        return int(parsed) if parsed.is_integer() else parsed
    return None


def _payload(raw: Any) -> dict[str, Any] | None:
    """A button payload: a JSON object of strings, numbers, booleans and nulls."""

    if not isinstance(raw, str):
        return None
    try:
        value = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(value, dict) or "_littlepress" in value:
        return None
    if not all(item is None or isinstance(item, (str, bool, int, float)) for item in value.values()):
        return None
    return value


def _is_binding_control(tag: Tag) -> bool:
    """Whether ``tag`` is a control that binds a ``/data/`` path (excludes panel-switching segmented-control)."""

    return tag.name in CONTROL_TAGS and (tag.name != "segmented-control" or "bind" in tag.attrs)


_MAP_PLACE_KEYS = frozenset({"id", "name", "lat", "lng", "address", "day", "order", "url"})
_FILE_LIST_KEYS = frozenset({"id", "name", "subtitle", "kind", "url"})


def _set_existing_pointer(root: dict[str, Any], segments: Sequence[str], value: Any) -> None:
    """Replace the value at ``segments`` inside a deep-copied ``/data/`` slice."""
    cursor: Any = root
    for segment in segments[:-1]:
        if isinstance(cursor, dict) and segment in cursor:
            cursor = cursor[segment]
        elif isinstance(cursor, list) and segment.isdigit() and int(segment) < len(cursor):
            cursor = cursor[int(segment)]
        else:
            return
    leaf = segments[-1]
    if isinstance(cursor, dict) and leaf in cursor:
        cursor[leaf] = value
    elif isinstance(cursor, list) and leaf.isdigit() and int(leaf) < len(cursor):
        cursor[int(leaf)] = value


def _validate_map_places(places: Any) -> tuple[bool, list[dict[str, Any]] | None]:
    """Validate ``places`` for ``LPMap_Default`` and normalize any Unicode-domain URLs.

    Returns ``(has_order, normalized_places)`` where ``normalized_places`` is a shallow copy with
    normalized absolute links and omits invalid optional URLs, or is ``None`` when no URL changes.
    Uses shared ``host_values`` helpers so URL, display text, stable ID, Unicode scalar length,
    and NFC canonical-equivalence rules match Web, Compose, and SwiftUI.
    """

    if not isinstance(places, list) or not 1 <= len(places) <= MAX_MAP_PLACES:
        raise _Degrade("invalid_map_data", "data")
    seen_nfc_ids: set[str] = set()
    has_order = False
    url_changed = False
    normalized_entries: list[dict[str, Any]] = []
    for entry in places:
        if not isinstance(entry, dict) or not set(entry) <= _MAP_PLACE_KEYS:
            raise _Degrade("invalid_map_data", "data")
        place_id = stable_id(entry.get("id"), max_len=120)
        if place_id is None:
            raise _Degrade("invalid_map_data", "data")
        key = nfc_key(place_id)
        if key in seen_nfc_ids:
            raise _Degrade("invalid_map_data", "data")
        seen_nfc_ids.add(key)
        if display_text(entry.get("name"), max_len=200) is None:
            raise _Degrade("invalid_map_data", "data")
        lat = entry.get("lat")
        lng = entry.get("lng")
        if not _is_number(lat) or not -90 <= lat <= 90:
            raise _Degrade("invalid_map_data", "data")
        if not _is_number(lng) or not -180 <= lng <= 180:
            raise _Degrade("invalid_map_data", "data")
        if "address" in entry and display_text(entry["address"], max_len=300) is None:
            raise _Degrade("invalid_map_data", "data")
        if "day" in entry:
            day = entry["day"]
            valid_int_day = isinstance(day, int) and not isinstance(day, bool) and 1 <= day <= 365
            valid_str_day = display_text(day, max_len=80) is not None
            if not (valid_int_day or valid_str_day):
                raise _Degrade("invalid_map_data", "data")
        if "order" in entry:
            order = entry["order"]
            if not isinstance(order, int) or isinstance(order, bool) or not 1 <= order <= 1000:
                raise _Degrade("invalid_map_data", "data")
            has_order = True
        if "url" in entry:
            norm_url = link_reference(entry["url"])
            if norm_url is None or norm_url != entry["url"]:
                url_changed = True
                updated = dict(entry)
                if norm_url is None:
                    updated.pop("url")
                else:
                    updated["url"] = norm_url
                normalized_entries.append(updated)
            else:
                normalized_entries.append(entry)
        else:
            normalized_entries.append(entry)
    return has_order, (normalized_entries if url_changed else None)


def _validate_file_list(files: Any) -> tuple[list[dict[str, Any]], list[dict[str, Any]] | None]:
    """Validate ``files`` for ``<file-list>`` using shared ``host_values`` helpers.

    Returns ``(validated_entries, normalized_entries)`` where ``normalized_entries`` holds copies
    with normalized absolute links and without invalid optional URLs, or is ``None`` when no URL changes.
    """

    if not isinstance(files, list) or not 1 <= len(files) <= MAX_FILE_LIST_ITEMS:
        raise _Degrade("invalid_file_list_data", "data")
    seen_nfc_ids: set[str] = set()
    validated: list[dict[str, Any]] = []
    normalized_entries: list[dict[str, Any]] = []
    url_changed = False
    for entry in files:
        if not isinstance(entry, dict) or not set(entry) <= _FILE_LIST_KEYS:
            raise _Degrade("invalid_file_list_data", "data")
        file_id = stable_id(entry.get("id"), max_len=120)
        if file_id is None:
            raise _Degrade("invalid_file_list_data", "data")
        key = nfc_key(file_id)
        if key in seen_nfc_ids:
            raise _Degrade("invalid_file_list_data", "data")
        seen_nfc_ids.add(key)
        if display_text(entry.get("name"), max_len=200) is None:
            raise _Degrade("invalid_file_list_data", "data")
        if "subtitle" in entry and display_text(entry["subtitle"], max_len=300) is None:
            raise _Degrade("invalid_file_list_data", "data")
        if "url" in entry:
            norm_url = link_reference(entry["url"])
            if norm_url is None or norm_url != entry["url"]:
                url_changed = True
                updated = dict(entry)
                if norm_url is None:
                    updated.pop("url")
                else:
                    updated["url"] = norm_url
                normalized_entries.append(updated)
            else:
                normalized_entries.append(entry)
        else:
            normalized_entries.append(entry)
        validated.append(entry)
    return validated, (normalized_entries if url_changed else None)


def _control_starts(node: Element) -> list[int]:
    """Where the control tags in ``node``, itself included, start."""

    starts: list[int] = []
    pending = [node]
    while pending:
        element = pending.pop()
        if _is_binding_control(element.tag):
            starts.append(element.tag.start)
        pending.extend(child for child in element.children if isinstance(child, Element))
    return starts


def _tag_attributes_ok(tag: Tag) -> bool:
    spec = TAG_ATTRS.get(tag.name, {})
    return not tag.problems and all(attr in spec and _attribute_value(spec[attr], raw) is not None
                                    for attr, raw in tag.attrs.items())


def _is_submit(node: Element) -> bool:
    attrs = node.tag.attrs
    return node.name == "button" and (attrs.get("submit") not in (None, "false") or attrs.get("type") == "submit")


def _call(name: str, **args: Any) -> dict[str, Any]:
    return {"functionCall": {"call": name, "args": args}}


def _event_metadata(action: AnswerAction) -> dict[str, Any]:
    return {"_littlepress": {"handler": "host", "risk": action.risk, "loadingBehavior": action.loading_behavior,
                             "invokesModel": action.invokes_model}}


def _check_payload(schema: Mapping[str, Any], payload: dict[str, Any]) -> None:
    """Raise ``invalid_payload`` naming only the rule the payload broke, never its values."""

    try:
        issue = validate_payload_instance(dict(schema), payload)
    except UnusablePayloadSchema:
        raise _Degrade("invalid_payload", "payload") from None
    if issue is not None:
        raise _Degrade("invalid_payload", f"payload: {issue.rule}")


def _is_number(value: Any) -> TypeGuard[int | float]:
    """A JSON number every renderer reads as one: finite, and not a bool. An integer too large for
    a float (``10**401`` parses from JSON) is not one, and is refused without raising."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def _coerce(raw: Any, current: Any) -> Any:
    """A ``set`` button's ``value``, read as the type the target path holds now."""

    if isinstance(current, bool):
        if isinstance(raw, bool):
            return raw
        return {"true": True, "false": False}[raw] if raw in ("true", "false") else MISSING
    if isinstance(raw, bool):
        return MISSING
    if _is_number(current):
        if not _NUMBER.fullmatch(raw):
            return MISSING
        parsed = float(raw)
        return int(parsed) if parsed.is_integer() else parsed
    if current is None or isinstance(current, str):
        return raw
    return MISSING


def _data_segments(path: str) -> list[str] | None:
    """The segments below ``/data/`` of a JSON Pointer, or ``None`` when it is not one."""

    if not path.startswith(DATA_PREFIX) or len(path) > MAX_PATH_LENGTH:
        return None
    segments: list[str] = []
    for part in path[len(DATA_PREFIX):].split("/"):
        if not part or re.search(r"~(?![01])", part):
            return None
        segments.append(part.replace("~1", "/").replace("~0", "~"))
    return segments


def _escape(segment: str) -> str:
    return segment.replace("~", "~0").replace("/", "~1")


def _can_declare(data: Mapping[str, Any], segments: Sequence[str]) -> bool:
    """Whether a control may start a value at ``segments``: every part that exists is an object
    (or a list item on the way), and what is missing is created as objects."""

    current: Any = data
    for index, segment in enumerate(segments):
        if isinstance(current, dict):
            if segment not in current:
                return True
            current = current[segment]
        elif (isinstance(current, list) and segment.isdigit() and int(segment) < len(current)
              and index < len(segments) - 1):
            current = current[int(segment)]
        else:
            return False
    return False


def _put_missing(document: dict[str, Any], segments: Sequence[str], value: Any) -> None:
    """Write ``value`` at ``segments`` unless something is there; missing objects are created."""

    current: Any = document
    for segment in segments[:-1]:
        if isinstance(current, dict):
            current = current.setdefault(segment, {})
        elif isinstance(current, list) and segment.isdigit() and int(segment) < len(current):
            current = current[int(segment)]
        else:
            return
    if isinstance(current, dict) and segments:
        current.setdefault(segments[-1], copy.deepcopy(value))


def _control_default(tag: Tag) -> Any:
    """The value a path only a control declares starts at."""

    if tag.name == "checkbox":
        return False
    if tag.name == "slider":
        low = tag.attrs.get("min", "0")
        if isinstance(low, str) and _NUMBER.fullmatch(low):
            parsed = float(low)
            return int(parsed) if parsed.is_integer() else parsed
        return 0
    return ""


def declared_paths(items: Sequence[Text | Tag], data: Mapping[str, Any]) -> tuple[dict[str, Any], frozenset[int]]:
    """Paths the answer's controls bind that ``data`` does not hold, with their start values,
    and where the control tags whose bind conflicts start.

    Read from every complete control tag in the text, so a toggle or ``visible`` before the
    control that declares its path still finds it. The data model holds one shape at a path,
    so a bind that ``data`` does not hold conflicts when a path an earlier control declared lies
    above or below it, when an earlier control declared the same path with a value of another
    kind, or when it runs through a value in ``data`` that is not an object.
    """

    declared: dict[str, Any] = {}
    conflicts: set[int] = set()
    for item in items:
        if not isinstance(item, Tag) or item.kind == "close" or not _is_binding_control(item):
            continue
        path = item.attrs.get("bind")
        if not isinstance(path, str):
            continue
        segments = _data_segments(path)
        if segments is None:
            continue
        if resolve_pointer(data, path[len(DATA_PREFIX) - 1:]) is not MISSING:
            # Already in data, so one shape; each control checks the value's type itself.
            continue
        if path in declared:
            if _kind(declared[path]) != _kind(_control_default(item)):
                conflicts.add(item.start)
        elif not _can_declare(data, segments) or _overlaps(path, declared):
            conflicts.add(item.start)
        else:
            declared[path] = _control_default(item)
    return declared, frozenset(conflicts)


def _kind(value: Any) -> str:
    return "boolean" if isinstance(value, bool) else "number" if _is_number(value) else "string"


def _overlaps(path: str, paths: Iterable[str]) -> bool:
    """Whether another of ``paths`` lies above or below ``path``."""

    return any(path.startswith(other + "/") or other.startswith(path + "/") for other in paths)


def data_writes(data: Mapping[str, Any]) -> list[tuple[str, Any]]:
    """The data model an LP-MDX answer writes, as ``(path, value)`` pairs a stream sends.

    Image addresses and written-out options go one by one (``/answer/images/<id>``), and each
    top-level key of the Host's data as a whole (``/data/<key>``).
    """

    writes: list[tuple[str, Any]] = []
    for group, entries in data.get(IMAGE_DATA_KEY, {}).items():
        if isinstance(entries, dict):
            for key, value in entries.items():
                writes.append((f"/{IMAGE_DATA_KEY}/{group}/{key}", value))
        else:
            writes.append((f"/{IMAGE_DATA_KEY}/{group}", entries))
    for key, value in data.get(DATA_KEY, {}).items():
        writes.append((f"/{DATA_KEY}/{_escape(key)}", value))
    return writes


def _diagnostic(text: str, note: _Note) -> dict[str, str]:
    line = text.count("\n", 0, note.offset) + 1
    column = note.offset - (text.rfind("\n", 0, note.offset) + 1) + 1
    name = note.name[:40]
    subject = f"<{name}>" if note.code != "stray_close_tag" else f"</{name}>"
    if note.code == "unsupported_syntax":
        subject = "statement"
    reason = _REASONS[note.code]
    if note.code == "unclosed_tag" and note.name in RAW_TAGS:
        reason = "is never closed, so nothing of it is run; its fallback text is shown instead"
    if note.name == "follow-up" and note.code in {
        "invalid_attribute", "expression_attribute", "unclosed_tag", "misnested_tag", "misplaced_tag",
    }:
        reason = reason.split(";", 1)[0] + "; its label is shown without an action"
    detail = f" ({note.detail[:80]})" if note.detail else ""
    return {"code": note.code, "path": "/answer", "message": f"line {line}, column {column}: {subject} {reason}{detail}"}


def _finalize_sources_and_entities(
    compiled: Compiled,
    sources_by_id: Mapping[str, AnswerSource],
    entities_by_id: Mapping[str, AnswerEntity],
    *,
    first_follow_up: str | None,
) -> None:
    """Collect cited sources (deduplicated in first-cited visual order) and referenced entities from
    the final settled component tree, populate ``/answer/sources`` & ``/answer/entities``, and
    insert a ``SourcesPanel_Default`` before any follow-up buttons when at least one valid source was cited.
    """

    cited_order: dict[str, int] = {}
    used_entities: list[str] = []
    seen_entities: set[str] = set()
    visited: set[str] = set()

    def scan_spans(spans: Any) -> None:
        if not isinstance(spans, list):
            return
        for span in spans:
            if not isinstance(span, dict):
                continue
            cite = span.get("cite")
            if isinstance(cite, dict):
                sid = cite.get("sourceId")
                if isinstance(sid, str) and sid in sources_by_id:
                    idx = cited_order.setdefault(sid, len(cited_order) + 1)
                    cite["index"] = idx
                    span["text"] = f"[{idx}]"
            ent = span.get("entity")
            if isinstance(ent, dict):
                eid = ent.get("entityId")
                if isinstance(eid, str) and eid in entities_by_id and eid not in seen_entities:
                    seen_entities.add(eid)
                    used_entities.append(eid)

    def walk(component_id: str) -> None:
        if component_id in visited:
            return
        visited.add(component_id)
        comp = compiled.components.get(component_id)
        if not comp:
            return
        kind = comp.get("component")
        if kind == RICH_TEXT:
            scan_spans(comp.get("content"))
        elif kind == TABLE:
            for section in ("header", "rows"):
                for row in comp.get(section) or []:
                    if isinstance(row, list):
                        for cell in row:
                            if isinstance(cell, dict):
                                scan_spans(cell.get("content"))
        children = comp.get("children")
        if isinstance(children, list):
            for child_id in children:
                if isinstance(child_id, str):
                    walk(child_id)

    for top_id in list(compiled.top):
        walk(top_id)

    if cited_order:
        cited_list: list[dict[str, Any]] = []
        for sid, idx in cited_order.items():
            s = sources_by_id[sid]
            entry: dict[str, Any] = {
                "id": s.id,
                "kind": s.kind,
                "index": idx,
                "title": s.title,
            }
            if s.url:
                entry["url"] = link_reference(s.url)
            if s.site:
                entry["site"] = s.site
            if s.favicon_url:
                entry["faviconUrl"] = image_reference(s.favicon_url)
            if s.excerpt:
                entry["excerpt"] = s.excerpt
            if s.path:
                entry["path"] = s.path
            if s.line_start is not None:
                entry["lineStart"] = s.line_start
            if s.line_end is not None:
                entry["lineEnd"] = s.line_end
            if s.preview is not None:
                entry["preview"] = s.preview
                entry["previewStartLine"] = s.preview_start_line
            if s.file_name:
                entry["fileName"] = s.file_name
            cited_list.append(entry)
        compiled.data.setdefault(IMAGE_DATA_KEY, {})["sources"] = cited_list
        panel_id = "sources"
        compiled.components[panel_id] = {
            "id": panel_id,
            "component": SOURCES_PANEL,
            "items": {"path": "/answer/sources"},
            "itemAction": {"functionCall": {"call": "openUrl", "args": {"url": {"path": "url"}}}},
        }
        index = compiled.top.index(first_follow_up) if first_follow_up else len(compiled.top)
        compiled.top.insert(index, panel_id)

    if used_entities:
        entity_map: dict[str, dict[str, Any]] = {}
        for eid in used_entities:
            e = entities_by_id[eid]
            entry = {
                "id": e.id,
                "name": e.name,
                "category": e.category,
            }
            if e.image_url:
                entry["imageUrl"] = image_reference(e.image_url)
            if e.subtitle:
                entry["subtitle"] = e.subtitle
            if e.fields:
                entry["fields"] = [{"label": f.label, "value": f.value} for f in e.fields]
            if e.url:
                entry["url"] = link_reference(e.url)
            entity_map[eid] = entry
        compiled.data.setdefault(IMAGE_DATA_KEY, {})["entities"] = entity_map


def compile_lpmdx(text: str, *, final: bool, actions: Sequence[AnswerAction] = (),
                  data: Mapping[str, Any] | None = None,
                  sources: Sequence[AnswerSource] = (),
                  entities: Sequence[AnswerEntity] = (),
                  open_tail: Callable[[str], str] = lambda source: source,
                  scripts: ScriptChecker | None = None, typesetter: MathTypesetter | None = None,
                  exports: Sequence[str] = ()) -> Compiled:
    """Compile an LP-MDX answer so far; ``final`` once the model has finished.

    While not ``final``, the text is cut where an unfinished block tag begins (or a tag is
    still being written), so a component is shown only once complete; ``open_tail`` prepares
    the trailing Markdown the same way a Markdown answer's open block is prepared. ``scripts``
    checks script blocks (the process default when ``None``); ``Compiled.scripts`` holds the
    compiled program of each drawn block. ``typesetter`` typesets formulas whose closing
    delimiter has arrived (the process default when ``None``; see ``typeset.py``). ``exports``
    are the ``/data/`` paths a ``<download>`` may save.
    """

    text = text.replace(SENTINEL_OPEN, "\ufffd").replace(SENTINEL_CLOSE, "\ufffd")
    scanned = scan(text, final=final)
    # Every complete control tag received so far, past the cut below too, so a toggle or
    # `visible` before the control that declares its path still finds it while streaming.
    controls = [item for item in scanned.items
                if isinstance(item, Tag) and item.kind != "close" and _is_binding_control(item)]
    own = {tag.start: _control_default(tag) for tag in controls}
    tree = build_tree(text, scanned.items)
    while not final:
        # Hide a tag still being written and a block tag not closed yet; each cut is shorter.
        open_block = next((element for element in tree.open_at_end if element.is_block), None)
        cuts = [cut for cut in (scanned.partial, open_block.tag.start if open_block else None) if cut is not None]
        if not cuts:
            break
        text = text[:min(cuts)]
        scanned = scan(text)
        tree = build_tree(text, scanned.items)
    # The first blocks are checked side by side; any later one only if it is still needed.
    session = CheckSession(scripts)
    session.prefetch(_programs(text, scanned)[:MAX_SCRIPT_BLOCKS])
    # Which controls reserve a path is settled in two steps, so the answer compiles exactly
    # as it would with every tag that falls back on its own written as its text:
    # 1. A control that falls back on its own, or inside a tag that does, reserves nothing.
    #    That is decided by the same code, compiling with every path assumed declared.
    # 2. The rest declare their paths in document order (of two that conflict, the earlier keeps
    #    its path; a tag may read a path a later control declares). A control that still fails,
    #    because of a path, becomes text for good and the answer is compiled again from scratch,
    #    until every reserving control is drawn. Controls past the streaming cut reserve their
    #    paths unless their own attributes are wrong, so a toggle before its checkbox works
    #    while streaming.
    # Step 1 is the same compile, run leniently: no path is undeclared and nothing conflicts,
    # so a control it does not draw falls back on its own, for the reasons step 2 has too.
    sources_by_id = {source.id: source for source in sources}
    entities_by_id = {entity.id: entity for entity in entities}
    excluded: set[int] = set()
    if any(tag.start < len(text) for tag in controls):
        _, alone = _compile_text(text, scanned, final=final, actions=actions, data=data, open_tail=open_tail,
                                 declared={}, conflicts=frozenset(), own=own, reserving=frozenset(),
                                 removed={}, lenient=True, scripts=session, exports=exports,
                                 sources=sources_by_id, entities=entities_by_id)
        excluded = {tag.start for tag in controls if tag.start < len(text)} - alone.drawn()
    beyond_ok = {tag.start for tag in controls if tag.start >= len(text) and _tag_attributes_ok(tag)}
    reserving = [tag for tag in controls if tag.start in beyond_ok or tag.start < len(text) and tag.start not in excluded]
    removed: dict[int, tuple[str, str]] = {}
    for _ in range(len(controls) + 1):
        declared, conflicts = declared_paths(reserving, data or {})
        compiled, builder = _compile_text(text, scanned, final=final, actions=actions, data=data,
                                          open_tail=open_tail, declared=declared, conflicts=conflicts, own=own,
                                          reserving=frozenset(tag.start for tag in reserving), removed=removed,
                                          scripts=session, exports=exports,
                                          sources=sources_by_id, entities=entities_by_id)
        drawn = builder.drawn()
        failed = [tag.start for tag in reserving
                  if tag.start < len(text) and tag.start not in conflicts and tag.start not in drawn]
        if not failed:
            break
        for start in failed:
            removed[start] = builder.failures.get(start, ("undeclared_path", "bind"))
        reserving = [tag for tag in reserving if tag.start not in removed]
    _finalize_sources_and_entities(compiled, sources_by_id, entities_by_id, first_follow_up=builder.first_follow_up)
    asset_keys = [component["artifact"]["source"]["asset_key"] for component in compiled.components.values()
                  if component["component"] == AEGIS]
    compiled.scripts = {key: builder.assets[key] for key in dict.fromkeys(asset_keys)}
    # Formulas are typeset once the answer's components are settled, in document order, so the
    # answer's limits count exactly the formulas it shows.
    math_notes = typeset_formulas(compiled, typesetter if typesetter is not None else default_typesetter())
    notes = sorted(builder.notes, key=lambda note: note.offset)
    seen: set[str] = set()
    for diagnostic in [*(_diagnostic(text, note) for note in notes), *map(math_diagnostic, math_notes)]:
        key = json.dumps(diagnostic, sort_keys=True)
        if key not in seen and len(compiled.diagnostics) < MAX_DIAGNOSTICS:
            seen.add(key)
            compiled.diagnostics.append(diagnostic)
    return compiled


def _programs(text: str, scanned: Scan) -> list[str]:
    """The program of each complete script block and svg in ``text``, in order, as they will be
    checked; a block that falls back before it is checked is left out."""

    programs: list[str] = []
    items = scanned.items
    for index, item in enumerate(items):
        if not isinstance(item, Tag) or item.kind != "open" or item.name not in RAW_TAGS:
            continue
        close = next((later for later in items[index + 1:index + 3]
                      if isinstance(later, Tag) and later.kind == "close" and later.name == item.name), None)
        if close is None:
            continue
        if item.name == "svg":
            if item.problems:
                continue
            try:
                program = svg_program(text[item.start:close.end])[0]
            except SvgError:
                continue
        else:
            program = unfenced(text[item.end:close.start])
            fallback = item.attrs.get("fallback")
            if not _tag_attributes_ok(item) or not isinstance(fallback, str) or not fallback.strip() or not program.strip():
                continue
        if len(program.encode("utf-8")) <= MAX_PROGRAM_BYTES:
            programs.append(program)
    return programs


def _bind_writing_copies(compiled: Compiled, local: dict[str, Any]) -> None:
    """Store the finished draft under a free local key for the renderer's existing Copy action."""

    generated = compiled.data.get(IMAGE_DATA_KEY, {})
    drafts = generated.pop("writing", {})
    if not drafts:
        return
    if not generated:
        del compiled.data[IMAGE_DATA_KEY]

    # Copy accepts a /data/ binding. Allocating it after resolving Host and control paths lets
    # a long draft use the normal answer budget while leaving every user path intact.
    key = "__lp_writing"
    while key in local:
        key += "_"
    local[key] = drafts
    for button_id in drafts:
        compiled.components[button_id]["tapAction"] = _call("copyText", text={"path": f"/data/{key}/{button_id}"})


def _compile_text(text: str, scanned: Scan, *, final: bool, actions: Sequence[AnswerAction],
                  data: Mapping[str, Any] | None, open_tail: Callable[[str], str], declared: Mapping[str, Any],
                  conflicts: frozenset[int], own: Mapping[int, Any], reserving: frozenset[int],
                  removed: Mapping[int, tuple[str, str]], lenient: bool = False,
                  scripts: CheckSession | None = None, exports: Sequence[str] = (),
                  sources: Mapping[str, AnswerSource] | None = None,
                  entities: Mapping[str, AnswerEntity] | None = None) -> tuple[Compiled, _MdxBuilder]:
    """One compile of the (cut) text with these path reservations."""

    tree = build_tree(text, scanned.items)
    compiled = Compiled()
    builder = _MdxBuilder(compiled, text, final=final, actions={action.name: action for action in actions},
                          data=data, open_tail=open_tail, declared=declared, conflicts=conflicts, own=own,
                          reserving=reserving, lenient=lenient, scripts=scripts, exports=exports,
                          sources=sources, entities=entities)
    builder.removed = removed
    broken: list[Element] = []
    if final and scanned.raw_unclosed is not None:
        # A program or drawing whose closing tag never came: its fallback text, and none of the
        # rest, which may be half a program.
        tag = scanned.raw_unclosed
        builder.note("unclosed_tag", tag.start, tag.name)
        tree.nodes.append(Element(tag))
    elif final and scanned.partial is not None:
        rest = text[scanned.partial:]
        name = _NAME.match(rest, 2 if rest.startswith("</") else 1)
        if name is not None and any(known.startswith(name.group()) for known in KNOWN_TAGS):
            builder.note("truncated_tag", scanned.partial, name.group())
        else:
            tree.nodes.append(Text(scanned.partial, len(text)))
    follow_ups: set[int] = set()
    for node in reversed(tree.nodes):
        if isinstance(node, Text) and not text[node.start:node.end].strip():
            continue
        if not isinstance(node, Element) or node.name != "follow-up":
            break
        if node.tag.line_start:
            follow_ups.add(node.tag.start)
    nodes = _splice(tree.nodes, broken, follow_ups)
    builder.block_content(nodes, None, tail=not final)
    local = builder.data_slice()
    _bind_writing_copies(compiled, local)
    if local:
        compiled.data[DATA_KEY] = local
    for element in broken:
        if final or element.broken != "unclosed_tag" or all(element is not other for other in tree.open_at_end):
            builder.note(element.broken or "unclosed_tag", element.tag.start, element.name)
    for tag in tree.stray:
        builder.note("stray_close_tag", tag.start, tag.name)
    for offset in scanned.esm:
        builder.note("unsupported_syntax", offset, "")
    return compiled, builder
