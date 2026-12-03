"""Compile an LP-MDX answer: Markdown plus LittlePress component tags.

Backed by the shared Rust compiler core (`_littlepress_answer_core`).
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
import json
from typing import Any, cast

from littlepress_contracts.contracts import AnswerAction, AnswerEntity, AnswerSource

from ._core import (
    MAX_DIAGNOSTICS,
    highlight_callback,
    make_script_callback,
    may_have_script,
    rust_core,
    serialize_lpmdx_options,
    validate_payload_callback,
)
from .markdown import (
    IMAGE,
    Compiled,
    compiled_from_core_json,
)
from .scripts import CheckSession, ScriptChecker
from .typeset import MathTypesetter, default_typesetter, math_diagnostic, typeset_formulas

CARD = "LPCard_Default"
GRID = "LPGrid_Default"
FLOW = "LPFlow_Default"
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

CHART_COMPONENTS = {
    "bar": BAR_CHART,
    "line": LINE_CHART,
    "area": AREA_CHART,
    "scatter": SCATTER_CHART,
    "pie": PIE_CHART,
}
CONTROL_COMPONENTS = frozenset({INPUT, SELECT, CHECKBOX, CHOICE_GROUP, SLIDER})
LPMDX_COMPONENTS = frozenset({
    CARD,
    GRID,
    FLOW,
    CHIP,
    ICON,
    IMAGE,
    MEDIA_FRAME,
    PAGER,
    BUTTON,
    FORM,
    TABS,
    POPOVER,
    MAP,
    LIST_ROW,
    AEGIS,
    DOWNLOAD,
    SOURCES_PANEL,
    *CONTROL_COMPONENTS,
    *CHART_COMPONENTS.values(),
})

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

MARK_TAGS = {
    "bold": "bold",
    "italic": "italic",
    "underline": "underline",
    "strikethrough": "strikethrough",
    "code": "code",
}
LINK_TAG = "Link"
CITE_TAG = "cite"
ENTITY_TAG = "entity"
INLINE_TAGS = frozenset({*MARK_TAGS, LINK_TAG, CITE_TAG, ENTITY_TAG})
TEXT_TAGS = frozenset({"text", "title", "caption", "label"})
CONTROL_TAGS = frozenset({
    "input",
    "textarea",
    "date-picker",
    "select",
    "checkbox",
    "radio-group",
    "slider",
    "segmented-control",
})
OPTION_TAGS = {"select": "option", "radio-group": "radio", "segmented-control": "option"}
CAROUSEL_ITEMS = frozenset({"carousel-item", "carousel-media-item"})
ITEM_TAGS = {"grid": "grid-item", "flow": "flow-item"}
RAW_TAGS = frozenset({"script-block", "svg"})
WRITING_BLOCK = "writing-block"
BLOCK_TAGS = frozenset({
    *TEXT_TAGS,
    "blockquote",
    "badge",
    "icon",
    "box",
    "row",
    "col",
    "divider",
    "spacer",
    "card",
    *ITEM_TAGS,
    *ITEM_TAGS.values(),
    WRITING_BLOCK,
    "popover",
    "popover-trigger",
    "popover-content",
    "segment",
    "list",
    "list-item",
    "file-list",
    "table",
    "table-section",
    "table-row",
    "table-cell",
    "image",
    "image-group",
    "video",
    "carousel",
    *CAROUSEL_ITEMS,
    "button",
    "follow-up",
    *CONTROL_TAGS,
    *OPTION_TAGS.values(),
    "form",
    "chart",
    "pie-chart",
    "download",
    "map",
    *RAW_TAGS,
})
KNOWN_TAGS = INLINE_TAGS | BLOCK_TAGS
TONES = ("info", "positive", "success", "warning", "danger")


@dataclass(frozen=True)
class Attr:
    kind: str
    values: tuple[str, ...] = ()
    low: int = 0
    high: int = 0
    drawn: bool = True
    ignored: frozenset[str] = frozenset()
    alias: str = ""


def _load_tag_attrs() -> dict[str, dict[str, Attr]]:
    raw: dict[str, dict[str, dict[str, Any]]] = json.loads(rust_core.tag_attrs_json())
    return {
        tag: {
            attr_name: Attr(
                kind=str(spec["kind"]),
                values=tuple(spec["values"]),
                low=int(spec["low"]),
                high=int(spec["high"]),
                drawn=bool(spec["drawn"]),
                ignored=frozenset(spec["ignored"]),
                alias=str(spec["alias"]),
            )
            for attr_name, spec in attrs.items()
        }
        for tag, attrs in raw.items()
    }


TAG_ATTRS: dict[str, dict[str, Attr]] = _load_tag_attrs()


def icon_names() -> frozenset[str]:
    return frozenset(cast(list[str], rust_core.icon_names()))


def data_writes(data: Mapping[str, Any]) -> list[tuple[str, Any]]:
    writes: list[tuple[str, Any]] = []
    answer_map = data.get("answer")
    if isinstance(answer_map, Mapping):
        for group, entries in answer_map.items():
            if isinstance(entries, Mapping):
                for key, value in entries.items():
                    writes.append((f"/answer/{group}/{key}", value))
            else:
                writes.append((f"/answer/{group}", entries))
    host_data = data.get("data")
    if isinstance(host_data, Mapping):
        for key, value in host_data.items():
            escaped = str(key).replace("~", "~0").replace("/", "~1")
            writes.append((f"/data/{escaped}", value))
    return writes


def append_math_typeset(compiled: Compiled, typesetter: MathTypesetter | None) -> Compiled:
    math_notes = typeset_formulas(compiled, typesetter if typesetter is not None else default_typesetter())
    if not math_notes:
        return compiled
    seen = {json.dumps(diag, sort_keys=True) for diag in compiled.diagnostics}
    for diagnostic in map(math_diagnostic, math_notes):
        key = json.dumps(diagnostic, sort_keys=True)
        if key not in seen and len(compiled.diagnostics) < MAX_DIAGNOSTICS:
            seen.add(key)
            compiled.diagnostics.append(diagnostic)
    return compiled


def compile_lpmdx(
    text: str,
    *,
    final: bool,
    actions: Sequence[AnswerAction] = (),
    data: Mapping[str, Any] | None = None,
    sources: Sequence[AnswerSource] = (),
    entities: Sequence[AnswerEntity] = (),
    open_tail: Callable[[str], str] = lambda source: source,
    scripts: ScriptChecker | None = None,
    typesetter: MathTypesetter | None = None,
    exports: Sequence[str] = (),
) -> Compiled:
    del open_tail  # `compile_partial` handles streaming `open_tail(lpmdx=True)` inside Rust core.
    script_cb = None
    if may_have_script(text):
        session = CheckSession(scripts)
        programs = rust_core.extract_script_programs(text, final)
        if programs:
            session.prefetch(programs)
        script_cb = make_script_callback(session)
    opts_json = serialize_lpmdx_options(
        final=final,
        actions=actions,
        data=data,
        sources=sources,
        entities=entities,
        exports=exports,
        defer_typeset=True,
    )
    raw = rust_core.compile_lpmdx(
        text,
        opts_json,
        highlight_callback,
        None,
        script_cb,
        validate_payload_callback,
    )
    compiled = compiled_from_core_json(raw)
    if "$" not in text:
        return compiled
    return append_math_typeset(compiled, typesetter)


__all__ = [
    "AEGIS",
    "AREA_CHART",
    "BAR_CHART",
    "BLOCK_TAGS",
    "BUTTON",
    "CARD",
    "CAROUSEL_ITEMS",
    "CHART_COMPONENTS",
    "CHECKBOX",
    "CHIP",
    "CHOICE_GROUP",
    "CONTROL_COMPONENTS",
    "CONTROL_TAGS",
    "DOWNLOAD",
    "FILE_LIST_KIND_ICONS",
    "FLOW",
    "FORM",
    "GRID",
    "ICON",
    "INLINE_TAGS",
    "INPUT",
    "ITEM_TAGS",
    "KNOWN_TAGS",
    "LINE_CHART",
    "LIST_ROW",
    "LPMDX_COMPONENTS",
    "MAP",
    "MAX_DIAGNOSTICS",
    "MAX_FILE_LIST_ITEMS",
    "MAX_MAP_PLACES",
    "MEDIA_FRAME",
    "OPTION_TAGS",
    "PAGER",
    "PIE_CHART",
    "POPOVER",
    "RAW_TAGS",
    "SCATTER_CHART",
    "SELECT",
    "SLIDER",
    "SOURCES_PANEL",
    "TABS",
    "TAG_ATTRS",
    "TEXT_TAGS",
    "TONES",
    "WRITING_BLOCK",
    "Attr",
    "append_math_typeset",
    "compile_lpmdx",
    "data_writes",
    "icon_names",
]
