"""The LP-MDX authoring guide: what a model reads before it writes an LP-MDX answer.

The tag reference is rendered from ``mdx.TAG_ATTRS``, the list the compiler checks every tag
against, so the guide and the compiler cannot disagree: a tag or attribute added there appears
here. Attributes the compiler accepts but does not draw (``Attr.drawn`` false, or an ``enum``
value in ``Attr.ignored``) are left out, since writing them only adds an ``ignored_attribute``
note, and so is an ``Attr.alias``, another spelling of an attribute the guide teaches.
``visible`` is described once in the rules instead of on every tag.

The guide is static: it names no Host action and no data key. The Host appends its own section
below it (its instructions, the actions an answer may name and the keys of ``data``); the Host
SDKs render that section.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from functools import lru_cache
from typing import Any, cast

from ._core import rust_core
from .mdx import (
    KNOWN_TAGS,
    MAX_CAROUSEL_ITEMS,
    MAX_FILE_LIST_ITEMS,
    MAX_MAP_PLACES,
    MAX_FOLLOW_UPS,
    MAX_OPTIONS,
    MAX_SEGMENTS,
    MAX_SLIDER_MARKS,
    TAG_ATTRS,
    TONES,
    Attr,
)

@dataclass(frozen=True)
class Section:
    """One group of the tag reference. With ``shared``, the attributes every tag in it takes
    are listed once on the group's own line."""

    title: str
    tags: tuple[str, ...]
    shared: bool = False


#: The tag reference's groups, in order. Every tag the compiler knows is in exactly one.
SECTIONS: tuple[Section, ...] = (
    Section("Text blocks", ("text", "title", "caption", "label"), shared=True),
    Section("Text", ("blockquote", "badge", "icon")),
    Section("Inline", ("bold", "italic", "underline", "strikethrough", "code", "Link", "cite", "entity")),
    Section("Stacks (`row` horizontal, `col` vertical, `box` either)", ("row", "col", "box"), shared=True),
    Section("Layout", ("card", "grid", "grid-item", "flow", "flow-item", "spacer", "divider",
                       "writing-block", "popover", "popover-trigger", "popover-content")),
    Section("Lists and tables", ("list", "list-item", "file-list", "table", "table-section", "table-row", "table-cell")),
    Section("Media", ("image", "image-group", "video", "carousel", "carousel-item", "carousel-media-item", "download")),
    Section("Buttons and forms", ("button", "form", "follow-up")),
    Section("Controls", ("input", "textarea", "date-picker", "select", "checkbox", "radio-group",
                         "segmented-control", "slider"), shared=True),
    Section("Choices", ("option", "radio", "segment")),
    Section("Charts", ("chart", "pie-chart"), shared=True),
    Section("Maps", ("map",)),
    Section("Programs", ("script-block", "svg")),
)

#: What a tag is for, where the attributes alone do not say it.
TAG_NOTES: dict[str, str] = {
    "badge": "a short chip",
    "image-group": f"up to {MAX_CAROUSEL_ITEMS} direct `image` children; grid by default; carousel images preview by default",
    "video": "Host data with id, title, optional image poster and absolute url; plays through the Host, or opens url",
    "carousel": f"up to {MAX_CAROUSEL_ITEMS} items",
    "carousel-item": "inside `carousel`; any blocks",
    "carousel-media-item": "inside `carousel`; enlarges on tap",
    "popover": "anchored panel with trigger and content",
    "popover-trigger": "inside `popover`",
    "popover-content": "inside `popover`",
    "grid-item": "inside `grid`",
    "flow-item": "in `flow`, a masonry; span>1: full width",
    "spacer": "in a row: pushes apart",
    "cite": "Host source IDs, comma-separated; self-closing",
    "entity": "Host entity id; displays Host name, body text only as fallback",
    "writing-block": "a draft with Markdown and Copy; component tags inside are text; email adds a subject divider",
    "list-item": "inside `list`",
    "file-list": f"up to {MAX_FILE_LIST_ITEMS} items of {{id, name, subtitle?, kind?, url?}}; kind is code|doc|pdf|image|spreadsheet|archive|folder|file",
    "table-section": "inside `table`; `label` heads its rows; `header`/`footer` make them header or total rows",
    "table-row": "inside `table` or `table-section`",
    "table-cell": "inside `table-row`; text only; spans stay in their section, never overlapping",
    "option": f"inside `select` or `segmented-control`; up to {MAX_OPTIONS}",
    "radio": "inside `radio-group`",
    "segmented-control": "bound choices or `<segment>` panels without `bind`",
    "segment": f"inside `segmented-control`; up to {MAX_SEGMENTS}",
    "slider": f"`marks` is a JSON list or a `/data/` path, up to {MAX_SLIDER_MARKS}",
    "form": "wraps controls; add `<button submit>Label</button>` or `submitLabel`; `progress` counts required fields done",
    "follow-up": f'`<follow-up query="…">Label</follow-up>` with nonempty `query`; omitting the body uses `query` as the label; '
                 f"up to {MAX_FOLLOW_UPS}, each on its own line at the answer end; "
                 "sends `followUp {query}` to a supporting Host on click",
    "chart": "scatter: `xAxis` is numeric; a row may lack a series",
    "pie-chart": "one series",
    "download": "objects need `columns`",
    "map": f"1 to {MAX_MAP_PLACES} places from `/data/` with id, name, lat, lng and optional address, day, order and an absolute url",
    "svg": "its own SVG attributes",
}

#: How to write a text (or raw) attribute's value, by attribute name, or by ``tag.attribute``.
VALUE_HINTS: dict[str, str] = {
    "bind": '"/data/…"',
    "data": '"/data/rows"',
    "options": '"/data/list of {value, label}"',
    "toggle": '"/data/flag"',
    "set": '"/data/…"',
    "value": '"…"',
    "copy": '"text or /data/…"',
    "href": '"https://…"',
    "url": '"https://…"',
    "src": '"URL or /data/…"',
    "action": '"declared_action"',
    "payload": "'{…}'",
    "marks": "'[{\"value\": 0, \"label\": \"…\"}]'",
    "xAxis": '"field"',
    "columns": '"field,field"',
    "series": '"field,field"',
    "seriesLabels": '"Label,Label"',
    "fallback": '"one sentence"',
    "date-picker.min": '"YYYY-MM-DD"',
    "date-picker.max": '"YYYY-MM-DD"',
    "file-list.data": '"/data/files"',
    "button.disabled": "true|false|/data/flag",
    "icon.name": '"lucide-name"',
    "cite.source": '"s1,s2"',
    "entity.id": '"e1"',
    "map.data": '"/data/places"',
}


_ANY_TEXT = '"…"'


def drawn_attributes(tag: str) -> dict[str, Attr]:
    """The attributes of ``tag`` the guide teaches: accepted and drawn, without ``visible`` and
    without an ``alias`` (another spelling of an attribute it teaches)."""

    return {name: rule for name, rule in TAG_ATTRS[tag].items()
            if rule.drawn and not rule.alias and name != "visible"}


def drawn_values(rule: Attr) -> tuple[str, ...]:
    return tuple(value for value in rule.values if value not in rule.ignored)


#: Written in place of the five tones wherever a value list holds all of them.
TONE = "<tone>"


def _values(rule: Attr) -> str:
    values = drawn_values(rule)
    for at in range(len(values) - len(TONES) + 1):
        if values[at:at + len(TONES)] == TONES:
            values = (*values[:at], TONE, *values[at + len(TONES):])
            break
    return "|".join(values)


def _attribute(tag: str, name: str, rule: Attr) -> str:
    hint = VALUE_HINTS.get(f"{tag}.{name}") or VALUE_HINTS.get(name)
    if rule.kind == "enum":
        return f"{name}={_values(rule)}"
    if rule.kind == "bool":
        return name
    if rule.kind == "int":
        return f"{name}={rule.low}-{rule.high}" if rule.high < 10_000 else f"{name}=N"
    if rule.kind == "number":
        return f"{name}=N"
    return f"{name}={hint or _ANY_TEXT}"


def _parts(tag: str) -> list[str]:
    return [_attribute(tag, name, rule) for name, rule in drawn_attributes(tag).items()]


def _line(label: str, parts: list[str], note: str | None) -> str:
    line = f"- {label}"
    if parts:
        line += ": " + " ".join(parts)
    if note:
        line += f" ({note})"
    return line


def tag_reference() -> str:
    """The tag list: one line per tag, tags with the same attributes sharing a line."""

    lines = [f"{TONE} is {'|'.join(TONES)}. A bare name is a flag; N is a number."]
    for section in SECTIONS:
        common: list[str] = []
        if section.shared:
            others = [set(_parts(tag)) for tag in section.tags[1:]]
            common = [part for part in _parts(section.tags[0]) if all(part in other for other in others)]
            names = ", ".join(section.tags)
            lines.append(f"{section.title}. {names} all take: " + " ".join(common))
        else:
            lines.append(f"{section.title}:")
        groups: list[tuple[list[str], list[str], str | None]] = []
        for tag in section.tags:
            parts = [part for part in _parts(tag) if part not in common]
            note = TAG_NOTES.get(tag)
            if section.shared and not parts and not note:
                continue
            if groups and groups[-1][1] == parts and groups[-1][2] == note:
                groups[-1][0].append(tag)
            else:
                groups.append(([tag], parts, note))
        lines.extend(_line(", ".join(tags), parts, note)
                     for tags, parts, note in groups)
    return "\n".join(lines)


def _visible_tags() -> list[str]:
    return [tag for tag in KNOWN_TAGS if "visible" in TAG_ATTRS[tag]]


@dataclass(frozen=True)
class GuideExample:
    """One example answer, with the Host actions and data it is written for."""

    context: str
    text: str
    actions: list[dict[str, Any]] = field(default_factory=list)
    data: dict[str, Any] = field(default_factory=dict)


def _action(name: str, properties: dict[str, Any]) -> dict[str, Any]:
    return {"name": name, "risk": "low", "loading_behavior": "component", "invokes_model": False,
            "payload_schema": {"type": "object", "additionalProperties": False,
                               "required": sorted(properties), "properties": properties}}


EXAMPLES: tuple[GuideExample, ...] = (
    GuideExample(
        context="Host actions: `choose_plan {plan: string}`. Host data: `/data/sales`: rows of {month, revenue}.",
        text="""Revenue grew **42%** this quarter.

<chart type="bar" data="/data/sales" xAxis="month" series="revenue" title="Revenue by month" unit="k$"/>

<grid columns="2" gap="md">
<card padding="md">
<title size="sm">Plan A</title>
<text color="muted">From $5 a month.</text>
<button action="choose_plan" payload='{"plan": "A"}'>Choose A</button>
</card>
<card padding="md" background="muted">
<title size="sm">Plan B</title>
<text color="muted">From $9 a month, with support.</text>
<button action="choose_plan" payload='{"plan": "B"}' variant="outline">Choose B</button>
</card>
</grid>""",
        actions=[_action("choose_plan", {"plan": {"type": "string"}})],
        data={"sales": [{"month": "Jan", "revenue": 120}, {"month": "Feb", "revenue": 150},
                        {"month": "Mar", "revenue": 170}]},
    ),
    GuideExample(
        context="Host actions: `book_table {date: string, guests: integer}`. No Host data.",
        text="""<form action="book_table" submitLabel="Book">
<date-picker bind="/data/date" name="date" label="Date"/>
<slider bind="/data/guests" name="guests" label="Guests" min="1" max="8"/>
</form>

<checkbox bind="/data/showTips">Show tips</checkbox>

<box visible="/data/showTips" padding="sm" background="muted" radius="md">
<text size="sm">Book a week ahead in summer.</text>
</box>""",
        actions=[_action("book_table", {"date": {"type": "string"}, "guests": {"type": "integer"}})],
    ),
    GuideExample(
        context="No Host actions or data: a program for a calculation tags cannot do.",
        text="""<script-block fallback="A loan calculator: the monthly payment for an amount and a term at 4%.">
function App() {
  const [amount, setAmount] = useState(200000);
  const [years, setYears] = useState(20);
  const rate = 0.04 / 12;
  const monthly = (amount * rate) / (1 - Math.pow(1 + rate, -years * 12));
  return (
    <Column>
      <Slider label="Amount" min={50000} max={500000} step={10000} value={amount} onChange={setAmount} />
      <Slider label="Years" min={5} max={30} value={years} onChange={setYears} />
      <Stat label="Monthly payment" value={monthly.toFixed(0)} />
    </Column>
  );
}
</script-block>""",
    ),
)

#: Components a program may use; each is in the Aegis UI authoring guide's table.
PROGRAM_COMPONENTS = ("Column", "Row", "Grid", "Card", "Text", "Badge", "Stat", "Button", "Slider", "Switch",
                      "Checkbox", "Select", "TextInput", "NumberInput", "Tabs", "Progress", "LineChart",
                      "BarChart", "PieChart", "Canvas")


def _code(names: list[str] | tuple[str, ...]) -> str:
    return ", ".join(f"`{name}`" for name in names)


@lru_cache(maxsize=1)
def authoring_guide() -> str:
    """The guide as Markdown, rendered by the shared Rust core."""
    return cast(str, rust_core.authoring_guide())


def authoring_guide_sha256() -> str:
    return cast(str, rust_core.authoring_guide_sha256())
