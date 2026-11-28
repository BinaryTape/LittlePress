"""Read the values a report shows from the Host's request (report input design, section 5.1).

The model never types a number into a component. It says where a value is: a JSON Pointer
into the Host's ``data``, written exactly as a Widget binding is (``{$/sales/total}`` reads
``data.sales.total``). This module reads the values there and
builds the component data the body binds, under ``/views/<id>`` in the body's own data
model. Nothing else of the Host's data reaches the body: a field no component shows never
leaves the request (design section 5, "只下发被选中的值").

What the model may write in a report (none of it reaches a renderer or the catalog):

- ``{$/...}`` on any attribute that takes a binding: the value there, copied.
- A row source on a chart, table, metric group, result list or timeline:
  ``source="{$/...}"`` naming a list of objects, or an object whose values are all
  objects (each key is that row's name), or one ``<data-row path="/..." label? />`` per row,
  named by its label, or, read from an object, by its key (``label-path`` names every row).
- Fields inside a row: a field name or a pointer from the row (``sales``,
  ``/pricing/amount``) in ``label-path``, ``series-paths`` and the ``path`` of ``data-*``
  children. A field that holds an object or a list is refused: it is not one value.
- ``<data-field path label previous? unit? format? />``: one table column (its label is the
  column name, so it is required), or the one value of a metric group whose items are rows.
  Its ``unit`` may be a binding to a text in the data. ``<data-item label path format? />``:
  one metric item read from anywhere in the data. A chart names its series in
  ``series-paths`` and their names in ``series-labels``. ``format="percent"`` also fits a
  ``ui-stat`` that binds its value.
- A calculation instead of ``path``: ``op="difference|change_rate" current="..."
  baseline="..."`` (``format="points"`` for a difference between two 0-1 ratios). Only
  these two, from two values the data carries (decided 2026-10-10: an optional column or
  item; any other number the question needs, the model works out in a sentence).
- A pointer written as a binding (``current="{$/sales}"``) is read as the pointer it holds.
- Row steps, applied in this order: ``<data-filter>`` keeps the rows that pass,
  ``<data-sort>`` orders them, ``<data-limit count="N" />`` keeps the first N. Without a
  limit nothing is cut: a list longer than the component shows is refused, never trimmed
  in silence. ``<data-highlight>`` marks the values that pass a threshold.

Every position handed out is a JSON Pointer into the object it describes, never prefixed
(decided 2026-10-10): where a value was read (a record's ``path``, a need's ``path``) points
into the request's ``data``, written the way the model writes it (``/0/result/total``); where
it is shown (``shown_at``) points into the output's ``data``, the body's data model
(``/views/s1_1/rows/0/cells/1/value``; the compiled body binds the same place under its own
``/data`` root).

An integer past 2^53 - 1 is shown as its exact digits (text), because renderers read JSON
numbers as doubles; a chart cannot draw it and refuses. Fields no component shows are never
checked, so an id in a tool result never refuses a request.

Labels the declarations give readers (column and item names, units) are kept in
``Projection.labels`` so the word checks read them with the body's text.

Missing or null values show as the words for "not provided", never as 0. A calculation that
cannot be worked out (a missing or non-number value, a change rate on a base of 0 or less, a
result that is not a finite number) shows the same words, and its record says why. Numbers
written as text ("¥128,450", "12.5%", "128,450 元") are refused where they would mislead in
silence: a sort would order the text, and a calculation would show "not provided" although the
data has the number.
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Context, Decimal, InvalidOperation, localcontext
import re
import unicodedata
import xml.etree.ElementTree as ET
from typing import Any

from littlepress_foundation.catalog import catalog_data_shapes
from littlepress_generation.json_pointer import MISSING, resolve_pointer
from littlepress_generation.widget.compiler import CHART_COMPONENTS

from .models import (
    MAX_BAR_ROWS,
    MAX_COLUMN_UNIT_CHARS,
    MAX_COMPARISON_COLUMNS,
    MAX_COMPARISON_ROWS,
    MAX_COMPARISON_SOURCES,
    MAX_METRIC_ITEMS,
    ReportCalculation,
    ReportRead,
    ReportRequest,
)

VIEWS_KEY = "views"
# The largest integer a renderer reads exactly from JSON (it reads numbers as doubles).
MAX_EXACT_INTEGER = 2**53 - 1

ROW_TAG = "data-row"
SOURCE_TAG = "data-source"
FIELD_TAG = "data-field"
ITEM_TAG = "data-item"
FILTER_TAG = "data-filter"
OPTION_TAG = "data-option"
SORT_TAG = "data-sort"
LIMIT_TAG = "data-limit"
HIGHLIGHT_TAG = "data-highlight"
DECLARATION_TAGS = frozenset(
    {ROW_TAG, SOURCE_TAG, FIELD_TAG, ITEM_TAG, FILTER_TAG, OPTION_TAG, SORT_TAG, LIMIT_TAG, HIGHLIGHT_TAG}
)

ROW_COMPONENTS = frozenset({"ui-chart", "ui-comparison", "ui-metric-group", "ui-result-list", "ui-timeline"})
OPERATIONS = ("difference", "change_rate")
FILTER_OPS = ("not_null", "in", "not_in", "<", "<=", ">", ">=")
THRESHOLD_OPS = ("<", "<=", ">", ">=")


def _chart_max_rows(kind: str) -> int | None:
    """Rows one chart kind draws: the Atlas data shape the compiler reads, a bar chart the Report's own."""
    if kind == "bar":
        return MAX_BAR_ROWS
    component = CHART_COMPONENTS.get(kind)
    return None if component is None else int(catalog_data_shapes(component)["items"]["maxItems"])

_BINDING = re.compile(r"^\{\$(/[^}]*)\}$")
_INDEX = re.compile(r"0|[1-9][0-9]*")
# "=" with one value is read as in, as meant: Q11 answers wrote it (2026-10-10).
_EQUALS_OPS = {"=": "in"}
_LEADING_NUMBER = re.compile(r"(\()?\s*([\-\u2212])?\s*(\d[\d,]*(?:\.\d+)?)")
# Room for any finite number the Host can send: a double reaches 309 digits before the point.
_WIDE = Context(prec=400, rounding=ROUND_HALF_UP)
_XML_SPACE = " \t\r\n"


def not_provided(locale: str) -> str:
    """The words a missing value is shown as, in the report's language."""
    return "未提供" if locale.lower().startswith("zh") else "Not provided"


def label_text(value: Any) -> str:
    """How a row label reads: booleans in lower case, whole floats without ".0"."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value)


def binding_pointer(raw: str | None) -> str | None:
    """The pointer in a whole-value binding ``{$/...}``, or None."""
    if raw is None:
        return None
    match = _BINDING.match(raw.strip(_XML_SPACE))
    return match.group(1) if match else None


def _number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _writes_a_number(value: Any) -> bool:
    """Text with a number in it ("¥128,450", "HK$9,800", "USD 1,200", "12.5%"): a calculation
    on it would show "not provided" although the data has the number."""
    return isinstance(value, str) and any(char.isdigit() for char in value)


def _text_number(text: str) -> Decimal | None:
    """The first number a text writes: "HK$12,500" is 12500, "(1,234)" is -1234."""
    match = _LEADING_NUMBER.search(unicodedata.normalize("NFKC", text))
    if match is None:
        return None
    number = Decimal(match.group(3).replace(",", ""))
    return -number if match.group(1) or match.group(2) else number


def _text_misorders(values: list[str]) -> bool:
    """Whether sorting these texts orders the numbers they write differently from their size.

    "HK$9,800" sorts after "HK$12,500" as text and is refused; "Q1", "Q2" and "2024年",
    "2025年" sort the same either way and pass (review, 2026-10-10: a currency code before
    the number was missed, and names such as "3M" or "1号店" were refused).
    """
    read = [(value, number) for value in values if (number := _text_number(value)) is not None]
    if len(read) < 2:
        return False
    by_text = [value for value, _number in sorted(read, key=lambda pair: pair[0])]
    by_size = [value for value, _number in sorted(read, key=lambda pair: (pair[1], pair[0]))]
    return by_text != by_size


def _bound_label(where: str, tag: str) -> str:
    return f"{where}: a <{tag}> label is the name readers see, written in the report's language; it cannot be a binding."


def _number_text_error(where: str, path: str) -> str:
    return (
        f'{where}: "{path}" holds numbers written as text (with a currency sign, separators or a unit), '
        "which LittlePress cannot calculate with; show the values as they are and state the change in a sentence."
    )


def _unwrapped(raw: str | None) -> str | None:
    """A pointer written as a binding (``{$/sales}``) read as the pointer it holds."""
    pointer = binding_pointer(raw)
    return raw if pointer is None else pointer


def _calls(data: Any) -> list[tuple[int, str]]:
    """(position, tool name) of each tool call when ``data`` is a list of them, else []."""
    if not isinstance(data, list):
        return []
    # A call has a result: a plain list whose items have a "tool" field (a product's name) is
    # data, and naming its values in an error would repeat the Host's data (review, 2026-10-10).
    return [
        (index, item["tool"])
        for index, item in enumerate(data)
        if isinstance(item, dict) and isinstance(item.get("tool"), str) and "result" in item
    ]


def canonical_pointer(data: Any, pointer: str) -> tuple[str, str | None]:
    """Use Foundation's shared tool-name resolver without changing Report fallback rules."""
    from littlepress_generation.lpml import canonical_pointer as foundation_pointer
    return foundation_pointer(data, pointer)


def _escape(token: str) -> str:
    return token.replace("~", "~0").replace("/", "~1")


def _relative(path: str) -> str:
    """A field name or a pointer from the row, as a pointer: ``sales`` -> ``/sales``."""
    path = path.strip(_XML_SPACE)
    return path if path.startswith("/") else "/" + _escape(path)


class ProjectionError(ValueError):
    """A declaration the model can fix; the message is repair input."""


@dataclass
class _Row:
    """One row a component reads: the object, its pointer and, from a map, its key."""

    value: dict[str, Any]
    pointer: str
    key: str | None = None
    # Joined rows keep the original pointers; absent sides point at their collection.
    origins: dict[str, str] | None = None
    absent: frozenset[str] = frozenset()

    def source_path(self, path: str) -> str:
        relative = _relative(path)
        if self.origins is None:
            return self.pointer + relative
        side, _, rest = relative[1:].partition("/")
        return self.origins[side] + ("/" + rest if rest and side not in self.absent else "")


@dataclass
class CheckTable:
    """The rows one component compares, for the ranking check in ``narrative.py``.

    Every row the source holds after the filter and before sort and limit, so "the highest"
    is checked against all of them, not only the rows the table happens to show.
    """

    name: str
    label: str
    rows: list[dict[str, Any]]
    numbers: list[str]


@dataclass
class Projection:
    """The body after its data was read: markup to compile and the data model it binds."""

    root: ET.Element
    data: dict[str, Any]
    calculations: list[ReportCalculation]
    reads: list[ReportRead]
    tables: list[CheckTable]
    errors: list[str] = field(default_factory=list)
    # (where, text) for every column, item and unit name a declaration gives readers; the
    # words checks read them with the body's own text.
    labels: list[tuple[str, str]] = field(default_factory=list)


class _Projector:
    def __init__(self, request: ReportRequest, title: str) -> None:
        self.request = request
        self.locale = request.locale
        self.rewritten: set[tuple[int, str]] = set()
        self.missing = not_provided(request.locale)
        self.views: dict[str, Any] = {}
        self.calculations: list[ReportCalculation] = []
        self.reads: list[ReportRead] = []
        self.tables: list[CheckTable] = []
        self.errors: list[str] = []
        self.labels: list[tuple[str, str]] = []
        self.title = title

    # --- pointers -----------------------------------------------------------------

    def absolute(self, raw: str | None, where: str, what: str) -> str | None:
        """A JSON Pointer into the Host's data, checked to start with "/"; None after an error."""
        if raw is None or not raw.strip(_XML_SPACE):
            self.errors.append(f"{where}: {what} needs a JSON Pointer into the data, such as /sales/total.")
            return None
        pointer = raw.strip(_XML_SPACE)
        if not pointer.startswith("/"):
            self.errors.append(
                f'{where}: {what} "{pointer}" must be a JSON Pointer into the data, starting with "/", '
                "such as /sales/total."
            )
            return None
        canonical, problem = canonical_pointer(self.request.data, pointer)
        if problem is not None:
            self.errors.append(f"{where}: {what} {self.repeated_tool(pointer) or problem}")
            return None
        return canonical

    def repeated_tool(self, pointer: str) -> str:
        """What to write instead of a pointer that names a tool called more than once.

        The Report's own wording, not the resolver's: on the 2026-10-13 live run "point at one
        call by its number" was read as ``/tool/<n>/result``, and a repair kept the name. So
        this names the exact replacements and says the name has no place in such a pointer.
        Positions and the model's own path only, never a value from the Host's data. Empty
        when the pointer does not name a tool called more than once.
        """
        tokens = pointer.split("/")
        if len(tokens) < 2:
            return ""
        name = tokens[1].replace("~1", "/").replace("~0", "~")
        places = [index for index, tool in _calls(self.request.data) if tool == name]
        if len(places) < 2:
            return ""
        rest = tokens[2:]
        # "/tool/0/result": a call has no field "0", so the number counts the tool's calls.
        counted = bool(rest) and re.fullmatch(r"-?[0-9]+", rest[0]) is not None
        written = "/" + "/".join(tokens[1:3] if counted else tokens[1:2])
        tail = "".join("/" + token for token in (rest[1:] if counted else rest))
        options = " or ".join(f"/{index}{tail}" for index in places[:6]) + (" or another of its calls" if len(places) > 6 else "")
        return (
            f'"{pointer}" names the tool "{name}", which was called {len(places)} times. Replace "{written}" '
            f"with the number of the call you mean, as the list of tool calls in the request shows: {options}. "
            "A pointer to a tool called more than once never contains the tool's name."
        )

    def which_call(self, pointer: str) -> str:
        """For a pointer that starts at a tool call's number: which tool that call is.

        A miscounted position reads a call of another tool, whose result has the wrong shape;
        naming the tool shows the miscount (Gemini wrote /3/result for the call at /4,
        2026-10-13). Empty when ``data`` is not a list of tool calls.
        """
        tokens = pointer.split("/")
        if len(tokens) < 2 or not _INDEX.fullmatch(tokens[1]):
            return ""
        tool = next((name for index, name in _calls(self.request.data) if index == int(tokens[1])), None)
        return "" if tool is None else f" /{tokens[1]} is the {tool} call."

    def read(self, pointer: str) -> Any:
        return resolve_pointer(self.request.data, canonical_pointer(self.request.data, pointer)[0])

    def place(self, index: int, tool: str, rest: str) -> str:
        """A tool call's ``rest`` written as a model writes it: by name, or by number when the
        tool was called more than once."""
        times = sum(1 for _index, name in _calls(self.request.data) if name == tool)
        return "{$/" + (_by_name(tool, times) or str(index)) + rest + "}"

    def elsewhere(self, pointer: str) -> str:
        """For a pointer that reads nothing: where another tool call has the rest of it.

        A hint for the repair, naming positions and never values; empty unless ``data`` is a
        list of tool calls.
        """
        calls = _calls(self.request.data)
        tokens = pointer.split("/")
        if not calls or len(tokens) < 3:
            return ""
        rest = "/" + "/".join(tokens[2:])
        found = [(index, tool) for index, tool in calls if resolve_pointer(self.request.data[index], rest) is not MISSING]
        if found:
            places = ", ".join(self.place(index, tool, rest) for index, tool in found[:3])
            return f" {rest} is in {places}: point there instead."
        return " The tool calls in data are " + ", ".join(tool for _index, tool in calls[:20]) + "."

    def rows_elsewhere(self, rows: list[_Row], field: str) -> str:
        """For rows from one tool call that lack ``field``: the calls whose rows have it."""
        calls = _calls(self.request.data)
        tokens = rows[0].pointer.split("/") if rows else []
        if not calls or len(tokens) < 4:
            return ""
        rest = "/" + "/".join(tokens[2:-1])
        target = _relative(field)
        if rows and rows[0].origins is not None:
            _side, _, inner = target[1:].partition("/")
            target = "/" + inner if inner else target
        found = []
        for index, tool in calls:
            listed = resolve_pointer(self.request.data[index], rest)
            if isinstance(listed, list) and any(
                isinstance(row, dict) and resolve_pointer(row, target) is not MISSING for row in listed
            ):
                found.append((index, tool))
        if not found:
            return ""
        return f' Rows with "{field}" are in ' + ", ".join(self.place(index, tool, rest) for index, tool in found[:3]) + "."

    def trace(self, location: str, pointer: str) -> None:
        """Remember that the value at ``location`` in the views shows ``pointer`` (into data)."""
        self.reads.append(ReportRead(shown_at=_shown_at(location), path=pointer))

    def set_binding(self, element: ET.Element, name: str, pointer: str) -> None:
        """Point an attribute at the body's own data model, and remember it was rewritten."""
        element.set(name, f"{{$/{VIEWS_KEY}/{pointer}}}")
        self.rewritten.add((id(element), name))

    # --- values bound in attributes -------------------------------------------------

    def stat_format(self, element: ET.Element, where: str) -> str | None:
        """A ui-stat's ``format``, taken off the element: the compiler has no such attribute."""
        fmt = (element.attrib.pop("format", None) or "").strip(_XML_SPACE) or None
        if fmt not in (None, "percent"):
            self.errors.append(
                f'{where}: <ui-stat format="{fmt}">; only format="percent" (a 0-1 ratio shown as a percent) '
                "fits a value read as it is."
            )
            return None
        return fmt

    def scalars(self, element: ET.Element, next_id: Any, where: str) -> None:
        """Copy every remaining ``{$/...}`` value the model bound into the view model."""
        fmt = self.stat_format(element, where) if element.tag == "ui-stat" else None
        for name, raw in list(element.attrib.items()):
            pointer = binding_pointer(raw)
            if pointer is None or (id(element), name) in self.rewritten:
                continue
            checked = self.absolute(pointer, f"{where}: <{element.tag} {name}>", "the binding")
            if checked is None:
                continue
            value = self.read(checked)
            if value is MISSING:
                self.errors.append(
                    f'{where}: <{element.tag} {name}="{raw}"> points at nothing in the request; '
                    "use a pointer to a value the data carries." + self.elsewhere(checked)
                )
                continue
            if element.tag == "ui-chart" and name == "series-labels":
                if not (isinstance(value, list) and all(isinstance(item, str) for item in value)):
                    self.errors.append(
                        f'{where}: <ui-chart series-labels="{raw}"> must point at a list of names.'
                    )
                    continue
            elif isinstance(value, (dict, list)):
                self.errors.append(
                    f'{where}: <{element.tag} {name}="{raw}"> points at a whole '
                    f"{'object' if isinstance(value, dict) else 'list'}; point at one value, or show "
                    "a list with source on a chart, table, metric group, list or timeline." + self.which_call(checked)
                )
                continue
            view = next_id()
            if value is None:
                self.views[view] = self.missing
            else:
                self.views[view] = _shown(value, fmt, self.locale) if fmt and name == "value" else _exact(value)
            self.trace(view, checked)
            self.set_binding(element, name, view)

    # --- row components -----------------------------------------------------------

    def rows(self, element: ET.Element, where: str, *, allow_empty: bool = False) -> list[_Row] | None:
        declared = [child for child in element if child.tag == ROW_TAG]
        raw_source = element.attrib.pop("source", None)
        if declared and raw_source is not None:
            self.errors.append(f"{where}: give rows either with source or with <{ROW_TAG}> elements, not both.")
            return None
        if declared:
            rows: list[_Row] = []
            for child in declared:
                pointer = self.absolute(_unwrapped(child.get("path")), where, f"<{ROW_TAG}> path")
                if pointer is None:
                    return None
                value = self.read(pointer)
                if not isinstance(value, dict):
                    self.errors.append(
                        f'{where}: <{ROW_TAG} path="{pointer}"> must point at an object (one row); '
                        f"it points at {_kind(value)}."
                        + (self.elsewhere(pointer) if value is MISSING else self.which_call(pointer))
                    )
                    return None
                # A row is named by its label, or, read from an object, by its key, as the rows
                # of a source object are.
                label = (child.get("label") or "").strip(_XML_SPACE) or None
                if binding_pointer(label) is not None:
                    self.errors.append(_bound_label(where, ROW_TAG))
                    return None
                if label is not None:
                    self.labels.append((where, label))
                elif isinstance(self.read(pointer.rsplit("/", 1)[0]), dict):
                    label = _last_token(pointer)
                rows.append(_Row(value, pointer, label))
            return rows
        if raw_source is None:
            self.errors.append(
                f"{where}: say which rows to show: source=\"{{$/...}}\" naming a list of objects in the data, "
                f"or one <{ROW_TAG} path=\"/...\" /> per row."
            )
            return None
        pointer = binding_pointer(raw_source)
        if pointer is None:
            self.errors.append(f'{where}: source="{raw_source}" must be one binding such as {{$/orders}}.')
            return None
        checked = self.absolute(pointer, where, "source")
        if checked is None:
            return None
        value = self.read(checked)
        if isinstance(value, list):
            if not value and not allow_empty:
                self.errors.append(
                    f"{where}: source {checked} is an empty list; say in a ui-text that there were "
                    "no rows instead." + self.which_call(checked)
                )
                return None
            if not all(isinstance(item, dict) for item in value):
                self.errors.append(
                    f"{where}: source {checked} must be a list of objects (one per row); it holds "
                    f"{_kind(next(item for item in value if not isinstance(item, dict)))}." + self.which_call(checked)
                )
                return None
            return [_Row(item, f"{checked}/{index}") for index, item in enumerate(value)]
        if isinstance(value, dict) and value and all(isinstance(item, dict) for item in value.values()):
            return [_Row(item, f"{checked}/{_escape(key)}", key) for key, item in value.items()]
        self.errors.append(
            f"{where}: source {checked} must be a list of objects, or an object whose values are "
            f"all objects (one row each); it is {_kind(value)}."
            + (self.elsewhere(checked) if value is MISSING else self.which_call(checked))
        )
        return None

    def paired_rows(self, element: ET.Element, where: str) -> list[_Row] | None:
        """Full outer match across 2-10 sources by an explicit identity, never by array position or label guesswork."""
        declared_sources = [child for child in element if child.tag == SOURCE_TAG]
        baseline_source = element.attrib.pop("baseline-source", None)
        match_path = (element.attrib.pop("match-path", None) or "").strip(_XML_SPACE)
        label_path = (element.attrib.pop("label-path", None) or "").strip(_XML_SPACE) or None
        specs: list[_PeriodSource] = []
        if declared_sources:
            if (
                "source" in element.attrib
                or baseline_source is not None
                or any(child.tag == ROW_TAG for child in element)
            ):
                element.attrib.pop("source", None)
                self.errors.append(
                    f"{where}: give matched sources either with <{SOURCE_TAG}> children or with source and baseline-source, not both."
                )
                return None
            if len(declared_sources) < 2:
                self.errors.append(
                    f"{where}: a matched table needs 2-{MAX_COMPARISON_SOURCES} <{SOURCE_TAG}> children; "
                    f'for one source, put source="{{$/...}}" on <ui-comparison>.'
                )
                return None
            if len(declared_sources) > MAX_COMPARISON_SOURCES:
                self.errors.append(
                    f"{where}: a matched table compares at most {MAX_COMPARISON_SOURCES} sources, not {len(declared_sources)}."
                )
                return None
            seen_names: set[str] = set()
            known_attrs = {"name", "source", "label", "match-path", "label-path"}
            for child in declared_sources:
                unknown = sorted(set(child.attrib) - known_attrs)
                if unknown:
                    self.errors.append(f"{where}: <{SOURCE_TAG}> takes no {', '.join(unknown)}.")
                    return None
                name = (child.get("name") or "").strip(_XML_SPACE)
                if not name or "/" in name or "~" in name or any(ch in name for ch in _XML_SPACE):
                    self.errors.append(
                        f'{where}: each <{SOURCE_TAG}> needs a unique name without "/", "~", or spaces, such as name="w1".'
                    )
                    return None
                if name in seen_names:
                    self.errors.append(f'{where}: <{SOURCE_TAG} name="{name}"> is repeated; each source needs its own name.')
                    return None
                seen_names.add(name)
                custom_label = (child.get("label") or "").strip(_XML_SPACE) or None
                if binding_pointer(custom_label) is not None:
                    self.errors.append(_bound_label(where, SOURCE_TAG))
                    return None
                if custom_label is not None:
                    self.labels.append((where, custom_label))
                raw_src = child.get("source")
                pointer = binding_pointer(raw_src)
                if raw_src is None or pointer is None:
                    self.errors.append(f'{where}: <{SOURCE_TAG} name="{name}"> needs source="{{$/...}}".')
                    return None
                src_match = (child.get("match-path") or match_path).strip(_XML_SPACE)
                if not src_match:
                    self.errors.append(
                        f"{where}: a matched table needs match-path naming the unique key field in each source."
                    )
                    return None
                src_label = (child.get("label-path") or "").strip(_XML_SPACE) or label_path
                specs.append(
                    _PeriodSource(
                        name=name,
                        raw_source=raw_src,
                        root=canonical_pointer(self.request.data, pointer)[0],
                        match_path=src_match,
                        label_path=src_label,
                        custom_label=custom_label,
                    )
                )
        else:
            if baseline_source is None or not match_path or binding_pointer(baseline_source) is None:
                self.errors.append(
                    f'{where}: a two-period table needs baseline-source="{{$/...}}" and '
                    "match-path naming the same unique key in both sources."
                )
                return None
            raw_current = element.attrib.pop("source", None)
            current_source = binding_pointer(raw_current)
            if raw_current is None or current_source is None or any(child.tag == ROW_TAG for child in element):
                self.errors.append(
                    f'{where}: a two-period table needs source="{{$/...}}" for the current rows; '
                    "data-row is not supported here."
                )
                return None
            specs = [
                _PeriodSource(
                    name="current",
                    raw_source=raw_current,
                    root=canonical_pointer(self.request.data, current_source)[0],
                    match_path=match_path,
                    label_path=label_path,
                ),
                _PeriodSource(
                    name="baseline",
                    raw_source=baseline_source,
                    root=canonical_pointer(self.request.data, binding_pointer(baseline_source) or "")[0],
                    match_path=match_path,
                    label_path=label_path,
                ),
            ]
        loaded: list[list[_Row]] = []
        for spec in specs:
            source_rows = self.rows(ET.Element("ui-comparison", {"source": spec.raw_source}), where, allow_empty=True)
            if source_rows is None:
                return None
            loaded.append(source_rows)
        if all(not source_rows for source_rows in loaded):
            empty_words = "both period sources are empty" if len(specs) == 2 else "all period sources are empty"
            self.errors.append(f"{where}: {empty_words}; say in a ui-text that there were no rows instead.")
            return None
        indices: list[dict[tuple[type, str | int], _Row]] = []
        for spec, source_rows in zip(specs, loaded):
            index: dict[tuple[type, str | int], _Row] = {}
            for row in source_rows:
                key = self.field_value(row, spec.match_path)
                if not ((isinstance(key, str) and key.strip()) or (isinstance(key, int) and not isinstance(key, bool))):
                    self.errors.append(
                        f'{where}: match-path "{spec.match_path}" at {row.pointer} must hold a '
                        "nonblank string or an integer; no key coercion is performed."
                    )
                    return None
                identity = (type(key), key)
                if identity in index:
                    self.errors.append(
                        f'{where}: match-path "{spec.match_path}" repeats at {row.pointer}; '
                        "every key must be unique within each period."
                    )
                    return None
                index[identity] = row
            indices.append(index)
        chinese = self.locale.lower().startswith("zh")
        two_period_words = (
            {"current": "仅本期提供", "baseline": "仅上期提供"}
            if chinese
            else {"current": "Current period only", "baseline": "Previous period only"}
        )
        default_side_names = (
            {"current": "本期", "baseline": "上期"}
            if chinese
            else {"current": "Current period", "baseline": "Previous period"}
        )
        classic_two_period = (
            len(specs) == 2
            and [spec.name for spec in specs] == ["current", "baseline"]
            and all(spec.custom_label is None for spec in specs)
        )
        joined: list[_Row] = []
        all_identities = list(dict.fromkeys(identity for index in indices for identity in index))
        for identity in all_identities:
            matched = [index.get(identity) for index in indices]
            first_pair = next((spec, row) for spec, row in zip(specs, matched) if row is not None)
            named_spec, named = first_pair
            name = self.field_value(named, named_spec.label_path or named_spec.match_path)
            if name is MISSING or name is None or isinstance(name, (dict, list)) or not label_text(name).strip():
                self.errors.append(
                    f'{where}: label-path at {named.pointer} must name a nonblank scalar; '
                    "use the match key if no readable name is available."
                )
                return None
            absent = frozenset(spec.name for spec, row in zip(specs, matched) if row is None)
            label = label_text(name)
            if absent:
                if classic_two_period:
                    only = "current" if "baseline" in absent else "baseline"
                    label += f"（{two_period_words[only]}）" if chinese else f" ({two_period_words[only]})"
                else:
                    present_labels = [
                        spec.custom_label or default_side_names.get(spec.name, spec.name)
                        for spec, row in zip(specs, matched)
                        if row is not None
                    ]
                    label += (
                        f"（仅{'、'.join(present_labels)}提供）"
                        if chinese
                        else f" ({', '.join(present_labels)} only)"
                    )
            joined.append(
                _Row(
                    value={spec.name: ({} if row is None else row.value) for spec, row in zip(specs, matched)},
                    pointer=named.pointer,
                    key=label,
                    origins={spec.name: (spec.root if row is None else row.pointer) for spec, row in zip(specs, matched)},
                    absent=absent,
                )
            )
        return joined

    def field_value(self, row: _Row, path: str) -> Any:
        return resolve_pointer(row.value, _relative(path))

    def steps(self, element: ET.Element, rows: list[_Row], where: str) -> tuple[list[_Row], list[_Row]] | None:
        """(rows after the filter, rows after filter, sort and limit)."""
        filters = [child for child in element if child.tag == FILTER_TAG]
        sorts = [child for child in element if child.tag == SORT_TAG]
        limits = [child for child in element if child.tag == LIMIT_TAG]
        for tag, found in ((SORT_TAG, sorts), (LIMIT_TAG, limits)):
            if len(found) > 1:
                self.errors.append(f"{where}: write at most one <{tag}>.")
                return None
        # Several filters: a row is kept when it passes all of them. Every filter is checked
        # before any error goes back, so one repair hears about all of them.
        filter_problems: list[str] = []
        usable: list[tuple[str, str, list[str | None], str | None]] = []
        for rule in filters:
            path = (rule.get("path") or "").strip(_XML_SPACE)
            written = (rule.get("op") or "").strip(_XML_SPACE)
            op = _EQUALS_OPS.get(written, written)
            options = [child.get("value") for child in rule if child.tag == OPTION_TAG]
            threshold = rule.get("value")
            if written in _EQUALS_OPS and threshold is not None and not options:
                options, threshold = [threshold], None
            problems: list[str] = []
            if not path or op not in FILTER_OPS:
                problems.append(
                    f'{where}: <{FILTER_TAG}> needs path and op ({", ".join(FILTER_OPS)}); found path="{path}" op="{written}".'
                )
            elif op == "not_null":
                if options or threshold is not None:
                    problems.append(f"{where}: <{FILTER_TAG} op=\"not_null\"> takes no value or options.")
            elif op in ("in", "not_in"):
                if not options or threshold is not None or any(option is None for option in options):
                    problems.append(
                        f'{where}: <{FILTER_TAG} op="{op}"> lists the values in <{OPTION_TAG} value="..." /> '
                        "children and takes no value attribute."
                    )
            elif _parse_number(threshold) is None or options:
                problems.append(f'{where}: <{FILTER_TAG} op="{op}"> needs one number in value.')
            # Checked even when the op is wrong, so the one repair hears about both.
            if path and all(self.field_value(row, path) is MISSING for row in rows):
                problems.append(f'{where}: <{FILTER_TAG} path="{path}"> names a field no row has.' + self.rows_elsewhere(rows, path))
            if problems:
                filter_problems += problems
                continue
            usable.append((path, op, options, threshold))
        # Each row against every filter at once, so the order they are written in changes nothing.
        # A number written as text cannot be compared, and leaving its row out would drop a row
        # that may qualify; it goes back only when no other filter already rules the row out
        # (review, 2026-10-10). Text with no digit ("N/A") holds no number and fails, as null does.
        kept: list[_Row] = []
        undecided: dict[int, list[_Row]] = {}
        for row in rows:
            verdicts = [_verdict(op, self.field_value(row, path), options, threshold) for path, op, options, threshold in usable]
            if False in verdicts:
                continue
            for index, verdict in enumerate(verdicts):
                if verdict is None:
                    undecided.setdefault(index, []).append(row)
            if None not in verdicts:
                kept.append(row)
        for index, as_text in undecided.items():
            path, op = usable[index][0], usable[index][1]
            filter_problems.append(
                f'{where}: <{FILTER_TAG} path="{path}" op="{op}"> compares numbers, but "{path}" is text with a '
                f"number in {len(as_text)} of the {len(rows)} rows, and no other filter rules them out (the first at "
                f"{as_text[0].source_path(path)}), which LittlePress cannot compare; leave this filter out, "
                "show the rows as they are and say in a sentence which ones qualify."
            )
        # A bad filter does not hide a bad sort or limit after it: their checks run on all rows.
        self.errors.extend(filter_problems)
        if filters and not filter_problems and not kept:
            self.errors.append(
                f"{where}: its {'filters keep' if len(filters) > 1 else 'filter keeps'} none of the {len(rows)} rows; "
                "loosen it, or say in a ui-text that no row qualifies."
            )
            return None
        shown = list(kept)
        if sorts:
            rule = sorts[0]
            path = (rule.get("path") or "").strip(_XML_SPACE)
            order = (rule.get("order") or "desc").strip(_XML_SPACE)
            if not path or order not in ("desc", "asc"):
                self.errors.append(f'{where}: <{SORT_TAG}> needs path and order "desc" or "asc".')
                return None
            values = [self.field_value(row, path) for row in shown]
            present = [value for value in values if value is not MISSING and value is not None]
            if not present:
                self.errors.append(f'{where}: <{SORT_TAG} path="{path}"> names a field no row has.' + self.rows_elsewhere(rows, path))
                return None
            if not (all(_number(value) for value in present) or all(isinstance(value, str) for value in present)):
                self.errors.append(
                    f'{where}: <{SORT_TAG} path="{path}"> mixes numbers and text; sort by a field that '
                    "holds one kind of value."
                )
                return None
            if not all(_number(value) for value in present) and _text_misorders(present):
                self.errors.append(
                    f'{where}: <{SORT_TAG} path="{path}"> holds numbers written as text, which would sort as text, '
                    "not by size; show the rows in the data's order and name the largest in a sentence."
                )
                return None
            with_value = [row for row, value in zip(shown, values) if value is not MISSING and value is not None]
            without = [row for row, value in zip(shown, values) if value is MISSING or value is None]
            # Python's sort is stable: equal values keep the Host's order, and rows without a
            # value go last whichever way the rows are sorted.
            with_value.sort(key=lambda row: self.field_value(row, path), reverse=order == "desc")
            shown = with_value + without
        if limits:
            count = _parse_count(limits[0].get("count"))
            if count is None:
                self.errors.append(f"{where}: <{LIMIT_TAG}> needs count, a whole number of rows from 1.")
                return None
            shown = shown[:count]
        return None if filter_problems else (kept, shown)

    def label(self, row: _Row, label_path: str | None) -> Any:
        if label_path is None:
            return row.key
        value = self.field_value(row, label_path)
        return None if value is MISSING else value

    def row_label(self, row: _Row, label_path: str | None) -> str:
        value = self.label(row, label_path)
        return self.missing if value is None else label_text(value)

    def unexpected(self, element: ET.Element, allowed: frozenset[str], where: str) -> bool:
        """Report declarations this component does not read, so none is dropped unseen."""
        found = sorted({child.tag for child in element if child.tag in DECLARATION_TAGS} - allowed)
        if found:
            self.errors.append(
                f"{where} reads only {', '.join(f'<{tag}>' for tag in sorted(allowed))}; "
                f"remove {', '.join(f'<{tag}>' for tag in found)} or move it where it applies."
            )
        return bool(found)

    def component(self, element: ET.Element, view: str, section: str) -> None:
        where = f"{section}: <{element.tag}>"
        allowed = _ALLOWED.get(element.tag, _RECORD_DECLARATIONS)
        if element.tag == "ui-metric-group":
            allowed = _METRIC_ROW_DECLARATIONS
        if self.unexpected(element, allowed, where):
            _drop_declarations(element)
            return
        paired = (
            "baseline-source" in element.attrib
            or "match-path" in element.attrib
            or any(child.tag == SOURCE_TAG for child in element)
        )
        if paired and element.tag != "ui-comparison":
            self.errors.append(f"{where}: baseline-source and match-path are supported only on ui-comparison.")
            _drop_declarations(element)
            return
        rows = self.paired_rows(element, where) if paired else self.rows(element, where)
        if rows is None:
            _drop_declarations(element)
            return
        label_path = element.get("label-path")
        if label_path is not None:
            whole = next(
                (value for value in (self.label(row, label_path) for row in rows) if isinstance(value, (dict, list))),
                None,
            )
            if whole is not None:
                self.errors.append(
                    f'{where}: label-path "{label_path}" holds {_kind(whole)}; point at a text field inside it '
                    f'with a pointer from the row, such as "{_relative(label_path)}/...".'
                )
                _drop_declarations(element)
                return
        if element.tag in ("ui-chart", "ui-comparison") or (
            element.tag == "ui-metric-group" and any(child.tag == FIELD_TAG for child in element)
        ):
            if label_path is None and any(row.key is None for row in rows):
                self.errors.append(
                    f'{where}: write label-path naming the field that names each row, such as label-path="name", '
                    f'or give each <{ROW_TAG}> a label.'
                )
                _drop_declarations(element)
                return
            names = [row.key for row in rows] if label_path is None and not paired else []
            repeated = next((name for name in names if names.count(name) > 1), None)
            if repeated is not None:
                # Two calls of one tool both end in "total": readers could not tell the rows apart.
                self.errors.append(f'{where}: two rows are both named "{repeated}"; give each <{ROW_TAG}> its own label.')
                _drop_declarations(element)
                return
        built: dict[str, Any] | None
        if element.tag == "ui-comparison":
            built = self.comparison(element, rows, label_path, view, where)
        elif element.tag == "ui-chart":
            built = self.chart(element, rows, label_path, view, where)
        elif element.tag == "ui-metric-group":
            built = self.metric_rows(element, rows, label_path, view, where)
        elif element.tag == "ui-result-list":
            built = self.records(element, rows, view, where, list_fields=True)
        else:
            built = self.records(element, rows, view, where, list_fields=False)
        _drop_declarations(element)
        if built is not None:
            self.views[view] = built

    def comparison(
        self, element: ET.Element, rows: list[_Row], label_path: str | None, view: str, where: str
    ) -> dict[str, Any] | None:
        fields = [child for child in element if child.tag == FIELD_TAG]
        if not fields:
            self.errors.append(
                f"{where}: list its columns as <{FIELD_TAG} path=\"...\" label=\"...\" /> children (1-{MAX_COMPARISON_COLUMNS})."
            )
            return None
        if len(fields) > MAX_COMPARISON_COLUMNS:
            self.errors.append(
                f"{where}: a table shows at most {MAX_COMPARISON_COLUMNS} columns, not {len(fields)}; "
                "split it into two tables with the same rows."
            )
            return None
        for name in ("rows", "columns"):
            if name in element.attrib:
                self.errors.append(f"{where}: LittlePress writes {name}; give the rows with source and the columns with <{FIELD_TAG}>.")
                return None
        steps = self.steps(element, rows, where)
        if steps is None:
            return None
        kept, shown = steps
        if len(shown) > MAX_COMPARISON_ROWS:
            self.errors.append(
                f"{where}: {len(shown)} rows and a table shows at most {MAX_COMPARISON_ROWS}. Add "
                f'<{LIMIT_TAG} count="..." /> after a <{SORT_TAG}> to show the top rows (and say so in '
                "the caption), add a filter, or use a chart."
            )
            return None
        columns: list[dict[str, Any]] = []
        specs: list[_Field] = []
        for index, child in enumerate(fields, start=1):
            spec = self.field_spec(child, f"{where} column {index}", relative=True, shown=True)
            if spec is None:
                return None
            specs.append(spec)
            column: dict[str, Any] = {"label": spec.label}
            self.labels.append((f"{where} column {index}", spec.label))
            if spec.unit:
                if len(spec.unit) > MAX_COLUMN_UNIT_CHARS:
                    # The unit may come from the data, so the message gives its length only.
                    self.errors.append(
                        f"{where} column {index}: its unit is {len(spec.unit)} characters and a table shows at "
                        f"most {MAX_COLUMN_UNIT_CHARS}; write a shorter unit, or put the unit in the column label."
                    )
                    return None
                column["unit"] = spec.unit
                self.labels.append((f"{where} column {index}", spec.unit))
                if spec.unit_path is not None:
                    self.trace(f"{view}/columns/{index - 1}/unit", spec.unit_path)
            columns.append(column)
        if rows and rows[0].origins is not None and len(rows[0].origins) > 2:
            if any(spec.op is not None or spec.previous is not None for spec in specs):
                self.errors.append(
                    f"{where}: difference, change_rate and previous are supported only when comparing 2 sources, "
                    f'not {len(rows[0].origins)}; show each source column with path="/<source>/..." and no op.'
                )
                return None
        if not self.fields_found(specs, rows, where):
            return None
        usable, highlight = self.highlight_rule(element, specs, where)
        if not usable:
            return None
        built_rows = []
        for row_index, row in enumerate(shown):
            cells = []
            for column_index, spec in enumerate(specs):
                value, number = self.field_cell(spec, row, f"{view}/rows/{row_index}/cells/{column_index}/value", where)
                cell: dict[str, Any] = {"value": value}
                if spec.previous is not None:
                    if row.origins is None or _relative(spec.previous).split("/")[1] not in row.absent:
                        self.trace(f"{view}/rows/{row_index}/cells/{column_index}/previous", row.source_path(spec.previous))
                    previous = self.field_value(row, spec.previous)
                    cell["previous"] = self.missing if previous is MISSING or previous is None else _shown(previous, spec.format, self.locale)
                if highlight and highlight.applies(spec.key, number):
                    cell["highlight"] = True
                cells.append(cell)
            built_rows.append({"label": self.row_label(row, label_path), "cells": cells})
        self.table(view, where, kept, label_path, specs)
        self.set_binding(element, "rows", f"{view}/rows")
        self.set_binding(element, "columns", f"{view}/columns")
        element.attrib.pop("label-path", None)
        return {"columns": columns, "rows": built_rows}

    def chart(
        self, element: ET.Element, rows: list[_Row], label_path: str | None, view: str, where: str
    ) -> dict[str, Any] | None:
        steps = self.steps(element, rows, where)
        if steps is None:
            return None
        kept, shown = steps
        raw_series = element.get("series-paths")
        if raw_series is None:
            # Guessing would draw any number in the row, a year or an id among them.
            self.errors.append(f'{where}: name the number fields it draws in series-paths, such as series-paths="sales,profit".')
            return None
        if element.get("series-labels") is None:
            self.errors.append(
                f"{where}: write series-labels: the names readers see for the series, in the report's "
                'language and in the order of series-paths, such as series-labels="Sales,Profit".'
            )
            return None
        series = [item.strip() for item in raw_series.split(",") if item.strip()]
        if not series or len(series) > 4:
            self.errors.append(f"{where}: series-paths names 1-4 number fields; found {len(series)}.")
            return None
        kind = (element.get("kind") or "bar").strip(_XML_SPACE)
        values: list[list[Any]] = [[self.field_value(row, path) for path in series] for row in shown]
        for column, path in enumerate(series):
            column_values = [row_values[column] for row_values in values]
            if all(value is MISSING for value in column_values):
                self.errors.append(f'{where}: series field "{path}" is in none of its rows.' + self.rows_elsewhere(rows, path))
                return None
            wrong = [value for value in column_values if value is not MISSING and value is not None and not _number(value)]
            if wrong:
                self.errors.append(
                    f'{where}: series field "{path}" holds {_kind(wrong[0])}; a chart draws number fields only.'
                )
                return None
            if any(_too_large(value) for value in column_values):
                self.errors.append(
                    f'{where}: series field "{path}" holds a number too large for a chart to draw exactly; '
                    "show it in a table, which shows its exact digits."
                )
                return None
        left_out = [index for index, row_values in enumerate(values) if any(value is MISSING or value is None for value in row_values)]
        drawn = [index for index in range(len(shown)) if index not in set(left_out)]
        if not drawn:
            self.errors.append(f"{where}: every row lacks a value in a series it draws, so nothing could be drawn.")
            return None
        labels = [self.label(row, label_path) for row in shown]
        if any(labels[index] is None for index in range(len(shown))):
            self.errors.append(f'{where}: label-path "{label_path}" is missing in some rows; pick a field that names every row.')
            return None
        limit = _chart_max_rows(kind)
        if limit is not None and len(drawn) > limit:
            self.errors.append(
                f'{where}: {len(drawn)} rows and a {kind} chart draws at most {limit}. Add <{LIMIT_TAG} count="..." /> '
                f"after a <{SORT_TAG}> to draw the top rows (and say so in the caption), add a filter, or summarize."
            )
            return None
        keys = [f"s{index + 1}" for index in range(len(series))]
        for position, index in enumerate(drawn):
            for column, path in enumerate(series):
                self.trace(f"{view}/rows/{position}/{keys[column]}", shown[index].pointer + _relative(path))
        built_rows = [
            {"label": label_text(labels[index]), **{key: values[index][column] for column, key in enumerate(keys)}}
            for index in drawn
        ]
        if left_out:
            caption = element.get("caption") or ""
            bound = binding_pointer(caption)
            if bound is not None:
                # The sentence cannot join a bound value; a caption read from the data is text
                # the Host wrote, so it is copied in and the sentence follows it.
                value = self.read(bound) if bound.startswith("/") else MISSING
                caption = value if isinstance(value, str) else ""
            names = [label_text(labels[index]) for index in left_out]
            element.set("caption", _with_sentence(caption, _missing_sentence(names, self.locale), self.locale))
        self.table(view, where, kept, label_path, [_Field(key=path, path=path, label=path) for path in series])
        self.set_binding(element, "source", f"{view}/rows")
        element.set("label-path", "label")
        element.set("series-paths", ",".join(keys))
        return {"rows": built_rows}

    def metric_rows(
        self, element: ET.Element, rows: list[_Row], label_path: str | None, view: str, where: str
    ) -> dict[str, Any] | None:
        fields = [child for child in element if child.tag == FIELD_TAG]
        if len(fields) != 1:
            self.errors.append(
                f"{where}: a metric group over rows shows one value per row: write exactly one "
                f"<{FIELD_TAG} path=\"...\" />, or give each item as <{ITEM_TAG} label=\"...\" path=\"/...\" />."
            )
            return None
        spec = self.field_spec(fields[0], where, relative=True, shown=False)
        if spec is None:
            return None
        steps = self.steps(element, rows, where)
        if steps is None:
            return None
        kept, shown = steps
        if len(shown) > MAX_METRIC_ITEMS:
            self.errors.append(
                f"{where}: {len(shown)} items and a metric group shows at most {MAX_METRIC_ITEMS}; add "
                f'<{LIMIT_TAG} count="..." /> after a <{SORT_TAG}>, a filter, or use a table or chart.'
            )
            return None
        if not self.fields_found([spec], rows, where):
            return None
        usable, highlight = self.highlight_rule(element, [spec], where)
        if not usable:
            return None
        items = []
        for index, row in enumerate(shown):
            value, number = self.field_cell(spec, row, f"{view}/items/{index}/value", where)
            item: dict[str, Any] = {"id": f"{view}-{index + 1}", "label": self.row_label(row, label_path), "value": value}
            if highlight and highlight.applies(spec.key, number):
                item["emphasis"] = "primary"
            items.append(item)
        self.table(view, where, kept, label_path, [spec])
        element.attrib.pop("label-path", None)
        self.set_binding(element, "source", f"{view}/items")
        return {"items": items}

    def records(self, element: ET.Element, rows: list[_Row], view: str, where: str, *, list_fields: bool) -> dict[str, Any] | None:
        steps = self.steps(element, rows, where)
        if steps is None:
            return None
        _kept, shown = steps
        if list_fields:
            names = {"id": element.get("id-path") or "id", "title": element.get("title-path") or "title"}
            if element.get("meta-path"):
                names["meta"] = element.get("meta-path") or ""
            if element.get("icon-path"):
                names["icon"] = element.get("icon-path") or ""
            renamed = {"id": "id-path", "title": "title-path", "meta": "meta-path", "icon": "icon-path"}
        else:
            names = {
                "title": element.get("title-path") or "title",
                "detail": element.get("detail-path") or "detail",
                "state": element.get("state-path") or "state",
            }
            renamed = {"title": "title-path", "detail": "detail-path", "state": "state-path"}
        items = []
        for position, row in enumerate(shown):
            item: dict[str, Any] = {}
            for key, path in names.items():
                value = self.field_value(row, path)
                if value is MISSING or value is None:
                    continue
                self.trace(f"{view}/items/{position}/{key}", row.pointer + _relative(path))
                if isinstance(value, (dict, list)):
                    self.errors.append(f'{where}: field "{path}" holds {_kind(value)}; it must be text or a number.')
                    return None
                item[key] = label_text(value) if key == "id" else _exact(value)
            items.append(item)
        if list_fields:
            ids = [item.get("id") for item in items]
            if any(item is None for item in ids) or len(set(map(str, ids))) != len(ids):
                self.errors.append(f'{where}: id-path "{names["id"]}" must name a unique id in every row.')
                return None
        for key, attribute in renamed.items():
            if key in names:
                element.set(attribute, key)
        self.set_binding(element, "source", f"{view}/items")
        return {"items": items}

    def calculated_stat(self, element: ET.Element, view: str, section: str) -> None:
        where = f"{section}: <ui-stat>"
        items = [child for child in element if child.tag == ITEM_TAG]
        # A format written on the stat belongs to the one value it shows.
        fmt = element.attrib.pop("format", None)
        if fmt is not None and len(items) == 1 and items[0].get("format") is None:
            items[0].set("format", fmt)
        if self.unexpected(element, frozenset({ITEM_TAG}), where):
            _drop_declarations(element)
            return
        _drop_declarations(element)
        if len(items) != 1 or "value" in element.attrib:
            self.errors.append(f"{where}: give its value either as value=\"{{$/...}}\" or as one <{ITEM_TAG}> with op, not both.")
            return
        spec = self.field_spec(items[0], where, relative=False, shown=False)
        if spec is None:
            return
        value, _number_value = self.item_value(spec, view, where)
        self.views[view] = value
        self.set_binding(element, "value", view)

    def metric_items(self, element: ET.Element, view: str, section: str) -> None:
        where = f"{section}: <ui-metric-group>"
        items = [child for child in element if child.tag == ITEM_TAG]
        if self.unexpected(element, frozenset({ITEM_TAG, HIGHLIGHT_TAG}), where):
            _drop_declarations(element)
            return
        if len(items) > MAX_METRIC_ITEMS:
            self.errors.append(f"{where}: a metric group shows at most {MAX_METRIC_ITEMS} items, not {len(items)}.")
            _drop_declarations(element)
            return
        specs: list[_Field] = []
        for index, child in enumerate(items):
            spec = self.field_spec(child, f"{where} item {index + 1}", relative=False, shown=True)
            if spec is None:
                _drop_declarations(element)
                return
            specs.append(spec)
            self.labels.append((f"{where} item {index + 1}", spec.label))
            if spec.unit:
                self.labels.append((f"{where} item {index + 1}", spec.unit))
        usable, highlight = self.highlight_rule(element, specs, where)
        if not usable:
            _drop_declarations(element)
            return
        built = []
        for index, spec in enumerate(specs):
            value, number = self.item_value(spec, f"{view}/items/{index}/value", f"{where} item {index + 1}")
            item: dict[str, Any] = {"id": f"{view}-{index + 1}", "label": spec.label, "value": value}
            if highlight and highlight.applies(spec.key, number):
                item["emphasis"] = "primary"
            built.append(item)
        _drop_declarations(element)
        if "source" in element.attrib:
            self.errors.append(f"{where}: give items with <{ITEM_TAG}> or rows with source, not both.")
            return
        self.views[view] = {"items": built}
        self.set_binding(element, "source", f"{view}/items")

    # --- fields, values and calculations -------------------------------------------

    def field_spec(self, child: ET.Element, where: str, *, relative: bool, shown: bool) -> _Field | None:
        """The value one declaration reads. ``shown``: readers see its label as a column or item name."""
        op = child.get("op")
        path = _unwrapped(child.get("path"))
        fmt = (child.get("format") or "").strip(_XML_SPACE) or None
        label = (child.get("label") or "").strip(_XML_SPACE) or None
        if binding_pointer(label) is not None:
            self.errors.append(_bound_label(where, child.tag))
            return None
        if shown and label is None:
            self.errors.append(
                f"{where}: <{child.tag}> needs label: the name readers see for this value, in the report's language."
            )
            return None
        unit, unit_path = self.unit(child.get("unit"), where)
        previous = _unwrapped(child.get("previous"))
        known = {"op", "path", "format", "label", "unit", "previous", "current", "baseline"}
        unknown = sorted(set(child.attrib) - known)
        if unknown:
            self.errors.append(f"{where}: <{child.tag}> takes no {', '.join(unknown)}.")
            return None
        if op is None:
            if path is None or not path.strip(_XML_SPACE):
                self.errors.append(f'{where}: <{child.tag}> needs path, or op with current and baseline.')
                return None
            if fmt not in (None, "percent"):
                self.errors.append(f'{where}: format "{fmt}" on a value read as it is; only format="percent" (a 0-1 ratio shown as a percent) fits.')
                return None
            if not relative:
                checked = self.absolute(path, where, "path")
                if checked is None:
                    return None
                path = checked
            return _Field(
                key=path.strip(_XML_SPACE), path=path.strip(_XML_SPACE), label=label or _last_token(path),
                unit=unit, unit_path=unit_path, previous=previous, format=fmt,
            )
        op = op.strip(_XML_SPACE)
        if op not in OPERATIONS:
            self.errors.append(
                f'{where}: op "{op}" is not one LittlePress works out; it works out only difference and change_rate. '
                "Work out any other number (a total, a share, an average) yourself and state it in a sentence."
            )
            return None
        if path is not None or previous is not None:
            self.errors.append(f"{where}: a calculation takes current and baseline, not path or previous.")
            return None
        if fmt not in (None, "points") or (fmt == "points" and op != "difference"):
            self.errors.append(
                f'{where}: format="points" is for a difference between two 0-1 ratios (shown in percentage '
                "points); a change rate is always shown as a percent."
            )
            return None
        current, baseline = _unwrapped(child.get("current")), _unwrapped(child.get("baseline"))
        if not current or not baseline:
            self.errors.append(f"{where}: op=\"{op}\" needs current and baseline: the two values to compare.")
            return None
        if not relative:
            current = self.absolute(current, where, "current")
            baseline = self.absolute(baseline, where, "baseline")
            if current is None or baseline is None:
                return None
        return _Field(
            key=f"{op}:{current}:{baseline}",
            path=None,
            label=label or ("change" if op == "change_rate" else "difference"),
            unit=unit,
            unit_path=unit_path,
            op=op,
            current=current.strip(_XML_SPACE),
            baseline=baseline.strip(_XML_SPACE),
            format=fmt,
        )

    def unit(self, raw: str | None, where: str) -> tuple[str | None, str | None]:
        """(the unit, the pointer it was read from): as written, or the text a ``{$/...}`` unit points at."""
        pointer = binding_pointer(raw)
        if pointer is None:
            if raw is not None and "{$" in raw:
                self.errors.append(f'{where}: unit="{raw}" mixes a binding with text; write the unit, or bind all of it.')
            return raw, None
        value = self.read(pointer)
        if value is MISSING or value is None or isinstance(value, (dict, list, bool)):
            self.errors.append(
                f'{where}: unit="{raw}" points at no text in the request; write the unit, or point at the text '
                "that names it."
                + (
                    self.elsewhere(pointer)
                    if value is MISSING
                    else self.which_call(canonical_pointer(self.request.data, pointer)[0])
                )
            )
            return None, None
        return label_text(value), canonical_pointer(self.request.data, pointer)[0]

    def fields_found(self, specs: list[_Field], rows: list[_Row], where: str) -> bool:
        for spec in specs:
            paths = [spec.path] if spec.op is None else [spec.current, spec.baseline]
            if spec.previous is not None:
                paths.append(spec.previous)
            for path in paths:
                assert path is not None
                if rows and rows[0].origins is not None:
                    sides = list(rows[0].origins)
                    parts = _relative(path).split("/")
                    if len(parts) < 3 or parts[1] not in rows[0].origins:
                        choices = ", ".join(f"/{side}/" for side in sides[:-1]) + f" or /{sides[-1]}/"
                        kind = "two-period" if sides == ["current", "baseline"] else "matched"
                        self.errors.append(f'{where}: {kind} field "{path}" must start with {choices}.')
                        return False
                    if all(parts[1] in row.absent for row in rows):
                        continue
                if all(self.field_value(row, path) is MISSING for row in rows):
                    self.errors.append(
                        f'{where}: no row has a field "{path}"; check the field name.' + self.rows_elsewhere(rows, path)
                    )
                    return False
        return True

    def field_cell(self, spec: _Field, row: _Row, location: str, where: str) -> tuple[Any, Decimal | None]:
        """A table cell or a row's metric item: (what is shown, the number to highlight on)."""
        if spec.op is None:
            assert spec.path is not None
            if row.origins is None or _relative(spec.path).split("/")[1] not in row.absent:
                self.trace(location, row.source_path(spec.path))
            value = self.field_value(row, spec.path)
            if value is MISSING or value is None:
                return self.missing, None
            if isinstance(value, (dict, list)):
                self.errors.append(_whole_value(where, spec.path, value))
                return self.missing, None
            return _shown(value, spec.format, self.locale), _highlight_number(value, spec.format)
        assert spec.current is not None and spec.baseline is not None
        current = self.field_value(row, spec.current)
        baseline = self.field_value(row, spec.baseline)
        for path, value in ((spec.current, current), (spec.baseline, baseline)):
            if isinstance(value, (dict, list)):
                self.errors.append(_whole_value(where, path, value))
                return self.missing, None
            if _writes_a_number(value):
                self.errors.append(_number_text_error(where, path))
                return self.missing, None
        value, number = self.calculate(
            spec,
            location,
            current,
            baseline,
            row.source_path(spec.current),
            row.source_path(spec.baseline),
        )
        if row.origins is not None and spec.op == "change_rate" and _number(baseline) and baseline <= 0 and _number(current):
            value = "不适用（上期≤0）" if self.locale.lower().startswith("zh") else "N/A (previous ≤ 0)"
            self.calculations[-1].shown = value
        return value, number

    def item_value(self, spec: _Field, location: str, where: str) -> tuple[Any, Decimal | None]:
        """A value read from anywhere in the data: a metric item or a stat."""
        if spec.op is None:
            assert spec.path is not None
            self.trace(location, spec.path)
            value = self.read(spec.path)
            if value is MISSING:
                self.errors.append(f'{where}: path "{spec.path}" points at nothing in the request.' + self.elsewhere(spec.path))
                return self.missing, None
            if isinstance(value, (dict, list)):
                self.errors.append(
                    f'{where}: path "{spec.path}" points at {_kind(value)}; point at one value.' + self.which_call(spec.path)
                )
                return self.missing, None
            if value is None:
                return self.missing, None
            return _shown(value, spec.format, self.locale), _highlight_number(value, spec.format)
        assert spec.current is not None and spec.baseline is not None
        current, baseline = self.read(spec.current), self.read(spec.baseline)
        for pointer, value in ((spec.current, current), (spec.baseline, baseline)):
            if value is MISSING:
                self.errors.append(f'{where}: "{pointer}" points at nothing in the request.' + self.elsewhere(pointer))
                return self.missing, None
            if _writes_a_number(value):
                self.errors.append(_number_text_error(where, pointer))
                return self.missing, None
            if isinstance(value, (dict, list, str, bool)):
                self.errors.append(
                    f'{where}: "{pointer}" holds {_kind(value)}; a calculation reads two numbers.' + self.which_call(pointer)
                )
                return self.missing, None
        return self.calculate(
            spec,
            location,
            current,
            baseline,
            spec.current,
            spec.baseline,
        )

    def calculate(
        self,
        spec: _Field,
        location: str,
        current: Any,
        baseline: Any,
        current_path: str,
        baseline_path: str,
    ) -> tuple[Any, Decimal | None]:
        assert spec.op is not None
        result, shown, reason = _calculate(spec.op, current, baseline, spec.format, self.locale)
        self.calculations.append(
            ReportCalculation(
                shown_at=_shown_at(location),
                operation=spec.op,  # type: ignore[arg-type]
                current_path=current_path,
                baseline_path=baseline_path,
                current=current if _number(current) else None,
                baseline=baseline if _number(baseline) else None,
                result=None if result is None else float(result),
                shown=shown if result is not None else self.missing,
                unavailable=reason,
            )
        )
        if result is None:
            return self.missing, None
        # Exact, so +29.0% from 129 over 100 meets a threshold of 29 (as a double it was 28.999...).
        with localcontext(_WIDE):
            number = result * 100 if spec.op == "change_rate" or spec.format == "points" else result
        return shown, number

    def highlight_rule(
        self, element: ET.Element, specs: list[_Field], where: str
    ) -> tuple[bool, _Highlight | None]:
        """(whether the rule is usable, the rule or None when there is none)."""
        rules = [child for child in element if child.tag == HIGHLIGHT_TAG]
        if not rules:
            return True, None
        if len(rules) > 1:
            self.errors.append(f"{where}: write at most one <{HIGHLIGHT_TAG}>.")
            return False, None
        rule = rules[0]
        path = (rule.get("path") or "").strip(_XML_SPACE)
        label = (rule.get("label") or "").strip(_XML_SPACE)
        op = (rule.get("op") or "").strip(_XML_SPACE)
        number = _parse_number(rule.get("value"))
        if op not in THRESHOLD_OPS or number is None:
            self.errors.append(
                f'{where}: <{HIGHLIGHT_TAG}> needs op ({", ".join(THRESHOLD_OPS)}) and a number in value.'
            )
            return False, None
        # A value read as it is is named by its path; any value, calculated or not, by its label.
        target = next(
            (spec for spec in specs if (path and spec.path == path) or (label and spec.label == label)),
            None,
        )
        if target is None:
            shown = ", ".join(
                f'path="{spec.path}"' if spec.path else f'label="{spec.label}"' for spec in specs
            )
            self.errors.append(
                f"{where}: <{HIGHLIGHT_TAG}> must name one of the values it shows ({shown})."
            )
            return False, None
        return True, _Highlight(path=target.key, op=op, value=number)

    def table(self, view: str, where: str, rows: list[_Row], label_path: str | None, specs: list[_Field]) -> None:
        """Keep the compared rows for the ranking check: every kept row, every number it shows.

        A calculated column takes the number the reader sees (20.0 for "+20.0%"), named by
        its label, so "North grew the most (+20.0%)" is checked against every row's rate.
        """
        read = [spec for spec in specs if spec.op is None and spec.path]
        calculated = [spec for spec in specs if spec.op is not None]
        numbers = [spec.path for spec in read if spec.path] + [spec.label for spec in calculated]
        if not numbers:
            return
        built = []
        for row in rows:
            entry: dict[str, Any] = {"label": self.label(row, label_path)}
            for spec in read:
                assert spec.path is not None
                value = self.field_value(row, spec.path)
                if value is MISSING:
                    entry[spec.path] = None
                elif spec.format == "percent" and _number(value):
                    entry[spec.path] = float(_decimal(value) * 100)  # 0.18 reads as 18%
                else:
                    entry[spec.path] = value
            for spec in calculated:
                assert spec.op is not None and spec.current is not None and spec.baseline is not None
                result, shown, _reason = _calculate(
                    spec.op,
                    self.field_value(row, spec.current),
                    self.field_value(row, spec.baseline),
                    spec.format,
                    self.locale,
                )
                entry[spec.label] = None if result is None else _shown_number(shown)
            built.append(entry)
        self.tables.append(CheckTable(name=f"{where} ({view})", label="label", rows=built, numbers=numbers))


@dataclass
class _Field:
    key: str
    path: str | None
    label: str
    unit: str | None = None
    unit_path: str | None = None
    previous: str | None = None
    op: str | None = None
    current: str | None = None
    baseline: str | None = None
    format: str | None = None


@dataclass
class _PeriodSource:
    name: str
    raw_source: str
    root: str
    match_path: str
    label_path: str | None
    custom_label: str | None = None


@dataclass
class _Highlight:
    path: str
    op: str
    value: Decimal

    def applies(self, key: str, number: Decimal | None) -> bool:
        if number is None or key != self.path:
            return False
        return _compares(self.op, number, self.value)


_ROW_STEPS = frozenset({ROW_TAG, FILTER_TAG, SORT_TAG, LIMIT_TAG})
_RECORD_DECLARATIONS = _ROW_STEPS
_METRIC_ROW_DECLARATIONS = _ROW_STEPS | {FIELD_TAG, HIGHLIGHT_TAG}
# The declarations each row component reads; any other is refused, never dropped unseen.
_ALLOWED = {
    "ui-comparison": _ROW_STEPS | {SOURCE_TAG, FIELD_TAG, HIGHLIGHT_TAG},
    "ui-chart": _ROW_STEPS,
}


def _shown_at(location: str) -> str:
    """A place in the views as a pointer into the output's data: s1_1/rows/0 -> /views/s1_1/rows/0."""
    return f"/{VIEWS_KEY}/{location}"


def _whole_value(where: str, path: str, value: Any) -> str:
    return (
        f'{where}: field "{path}" holds {_kind(value)}, not one value; point at a value inside it with a '
        f'pointer from the row, such as "{_relative(path)}/...".'
    )


def _highlight_number(value: Any, fmt: str | None) -> Decimal | None:
    """The number a reader sees for a value read as it is, exactly: a 0-1 ratio shown as a percent
    reads as 18, not 0.18, and an integer past 2^53 stays itself (review, 2026-10-10)."""
    if not _number(value):
        return None
    if fmt == "percent":
        with localcontext(_WIDE):
            return _decimal(value) * 100
    return _decimal(value)


def _drop_declarations(element: ET.Element) -> None:
    for child in list(element):
        if child.tag in DECLARATION_TAGS:
            element.remove(child)


def _kind(value: Any) -> str:
    if value is MISSING:
        return "nothing"
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "a true/false value"
    if _number(value):
        return "a number"
    if isinstance(value, str):
        return "text"
    if isinstance(value, list):
        return "a list"
    if isinstance(value, dict):
        return "an object"
    return "a value"


def _last_token(path: str) -> str:
    token = path.strip(_XML_SPACE).rstrip("/").rsplit("/", 1)[-1]
    return token.replace("~1", "/").replace("~0", "~") or path


def _parse_number(raw: str | None) -> Decimal | None:
    """A number written in the markup, kept exact: as a double, 9007199254740993 is
    9007199254740992 and a filter picks the wrong id (review, 2026-10-10)."""
    if raw is None:
        return None
    try:
        number = Decimal(raw.strip(_XML_SPACE))
    except InvalidOperation:
        return None
    return number if number.is_finite() else None


def _parse_count(raw: str | None) -> int | None:
    if raw is None or not (raw.strip(_XML_SPACE).isascii() and raw.strip(_XML_SPACE).isdigit()):
        return None
    count = int(raw.strip(_XML_SPACE))
    return count if count >= 1 else None


def _same(value: Any, option: str) -> bool:
    """An option written in the markup equals a value of the same kind: "1" never equals True."""
    if isinstance(value, bool):
        return option.strip(_XML_SPACE).lower() == ("true" if value else "false")
    if _number(value):
        # Exactly: past 2^53 two ids can be the same double, however the option writes them.
        number = _parse_number(option)
        return number is not None and _decimal(value) == number
    return isinstance(value, str) and value == option


def _passes(op: str, value: Any, options: list[str | None], threshold: str | None) -> bool:
    if value is MISSING or value is None:
        return False
    if op == "not_null":
        return True
    if op in ("in", "not_in"):
        found = any(_same(value, option) for option in options if option is not None)
        return found if op == "in" else not found
    number = _parse_number(threshold)
    if not _number(value) or number is None:
        return False
    return _compares(op, value, number)


def _verdict(op: str, value: Any, options: list[str | None], threshold: str | None) -> bool | None:
    """Whether a row passes one filter, or None when a number filter meets a number written as text."""
    if op in THRESHOLD_OPS and _writes_a_number(value):
        return None
    return _passes(op, value, options, threshold)


def _compares(op: str, value: int | float | Decimal, threshold: Decimal) -> bool:
    """``value`` against a threshold, exactly: a float as JSON writes it (0.1 is 0.1, not the
    double just above it) and an integer past 2^53 as itself."""
    number = _decimal(value)
    return {"<": number < threshold, "<=": number <= threshold, ">": number > threshold, ">=": number >= threshold}[op]


def _decimal(value: int | float | Decimal) -> Decimal:
    if isinstance(value, Decimal):
        return value
    return Decimal(repr(value)) if isinstance(value, float) else Decimal(value)


def _places(value: Decimal) -> int:
    exponent = value.as_tuple().exponent
    return max(0, -exponent) if isinstance(exponent, int) else 0


def _grouped(value: Decimal, places: int) -> str:
    quantum = Decimal(1).scaleb(-places)
    rounded = value.quantize(quantum, rounding=ROUND_HALF_UP)
    text = f"{abs(rounded):,.{places}f}"
    return text


def _signed(value: Decimal, places: int) -> str:
    rounded = value.quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP)
    if rounded == 0:
        return _grouped(Decimal(0), places)
    return ("+" if rounded > 0 else "-") + _grouped(rounded, places)


def _shown(value: Any, fmt: str | None, locale: str) -> Any:
    """A value read from the data, as the reader sees it. Numbers stay numbers."""
    if fmt == "percent" and _number(value):
        with localcontext(_WIDE):
            ratio = _decimal(value) * 100
            places = min(2, max(0, _places(_decimal(value)) - 2))
            return f"{_grouped(ratio, places) if ratio >= 0 else '-' + _grouped(ratio, places)}%"
    if isinstance(value, bool):
        return label_text(value)
    return _exact(value)


def _too_large(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and abs(value) > MAX_EXACT_INTEGER


def _exact(value: Any) -> Any:
    """A value as it goes into the views: an integer a renderer would round becomes its exact digits."""
    return str(value) if _too_large(value) else value


def _calculate(op: str, current: Any, baseline: Any, fmt: str | None, locale: str) -> tuple[Decimal | None, str, str | None]:
    """(exact result, what the reader sees, why it could not be worked out)."""
    with localcontext(_WIDE):
        return _calculate_exactly(op, current, baseline, fmt, locale)


def _calculate_exactly(
    op: str, current: Any, baseline: Any, fmt: str | None, locale: str
) -> tuple[Decimal | None, str, str | None]:
    if current is MISSING or current is None or baseline is MISSING or baseline is None:
        return None, "", "a value is missing"
    if not _number(current) or not _number(baseline):
        return None, "", "a value is not a number"
    try:
        now, before = _decimal(current), _decimal(baseline)
    except InvalidOperation:
        return None, "", "a value is not a number"
    if op == "change_rate":
        if before <= 0:
            return None, "", "the baseline is 0 or less, so a change rate has no meaning"
        ratio = (now - before) / before
        if not _finite_as_json(ratio):
            return None, "", "the result is not a finite number"
        return ratio, _signed(ratio * 100, 1) + "%", None
    difference = now - before
    if not _finite_as_json(difference):
        return None, "", "the result is not a finite number"
    if fmt == "points":
        points = difference * 100
        unit = " 个百分点" if locale.lower().startswith("zh") else " pp"
        return difference, _signed(points, 1) + unit, None
    # As many places as the more precise input, at most two: past that no reader takes in the
    # digits (decided 2026-10-10, after a review found six places showing 0.000000).
    places = min(2, max(_places(now), _places(before)))
    return difference, _signed(difference, places), None


def _finite_as_json(value: Decimal) -> bool:
    """Whether the calculation record can carry the result as a JSON number."""
    number = float(value)
    return number == number and abs(number) != float("inf")


def _shown_number(shown: str) -> float | None:
    """The signed number a calculated value shows: "+20.0%" is 20.0, "-3,800" is -3800."""
    match = re.match(r"\s*([+\-−])?([\d,]+(?:\.\d+)?)", shown)
    if match is None:
        return None
    number = float(match.group(2).replace(",", ""))
    return -number if match.group(1) in ("-", "−") else number


def _chinese(locale: str) -> bool:
    return locale.lower().startswith("zh")


def _missing_sentence(labels: list[str], locale: str) -> str:
    """The caption sentence naming the rows a chart does not draw, in the report's language."""
    if _chinese(locale):
        names = "、".join(labels)
        space = " " if re.search(r"[A-Za-z0-9)]$", names) else ""
        return f"{names}{space}缺少数据，未画出。"
    names = labels[0] if len(labels) == 1 else ", ".join(labels[:-1]) + " and " + labels[-1]
    return f"Missing data for {names}; not shown."


def _with_sentence(caption: str, sentence: str, locale: str) -> str:
    text = caption.rstrip().rstrip(",:;，：；、").rstrip()
    if not text:
        return sentence
    if text.endswith(tuple("。！？.!?")):
        return f"{text}{'' if _chinese(locale) else ' '}{sentence}"
    return f"{text}{'。' if _chinese(locale) else '. '}{sentence}"


def project(root: ET.Element, request: ReportRequest, title: str, *, first_index: int = 1) -> Projection:
    """Read every value the body shows; ``root`` is changed in place and returned.

    View ids are ``s<section>_<n>``: the section's position and the n-th value read in it,
    so the sections a stream has already shown keep their ids as later ones arrive.
    ``first_index`` is the place of the root's first section in the whole body, so a
    section a stream reads on its own gets the ids the whole body gives it.
    """
    projector = _Projector(request, title)
    for index, section in enumerate(list(root), start=first_index):
        counter = [0]

        def next_id(index: int = index, counter: list[int] = counter) -> str:
            counter[0] += 1
            return f"s{index}_{counter[0]}"

        where = f"section {index}"
        for element in list(section.iter()):
            if element.tag in DECLARATION_TAGS:
                continue
            if element.tag in ROW_COMPONENTS and not (
                element.tag == "ui-metric-group" and any(child.tag == ITEM_TAG for child in element)
            ):
                projector.component(element, next_id(), where)
            elif element.tag == "ui-metric-group":
                projector.metric_items(element, next_id(), where)
            elif element.tag == "ui-stat" and any(child.tag == ITEM_TAG for child in element):
                projector.calculated_stat(element, next_id(), where)
            projector.scalars(element, next_id, where)
        for parent in section.iter():
            for child in list(parent):
                if child.tag in DECLARATION_TAGS:
                    projector.errors.append(
                        f"{where}: <{child.tag}> belongs inside the chart, table, metric group, list, "
                        f"timeline or stat that reads it; found it in <{parent.tag}>."
                    )
                    parent.remove(child)
    data = {"title": title, VIEWS_KEY: projector.views}
    return Projection(
        root=root,
        data=data,
        calculations=projector.calculations,
        reads=projector.reads,
        tables=projector.tables,
        errors=projector.errors,
        labels=projector.labels,
    )


def tool_call_pointers(data: Any) -> list[tuple[int, str, str]]:
    """(position, tool name, pointer to its result) of each tool call in ``data``, else [].

    The pointer is the one a report writes: the tool's name when it was called once, the
    call's position when it was called more than once (a name cannot say which call). The
    request lists these for the model, and the repair messages point back at that list
    (live run, 2026-10-13: the rule alone was read as ``/tool/<n>/result``).
    """
    calls = _calls(data)
    times = Counter(tool for _index, tool in calls)
    return [(index, tool, f"/{_by_name(tool, times[tool]) or index}/result") for index, tool in calls]


def _by_name(tool: str, times: int) -> str:
    """The pointer token naming a call by its tool, or "" when only its position is safe.

    A name made of digits reads as a position (review, 2026-10-13: tool "1" at /0 would read
    the call at /1), and a brace would end the binding it is written in.
    """
    if times != 1 or _INDEX.fullmatch(tool) or "{" in tool or "}" in tool:
        return ""
    return _escape(tool)


__all__ = [
    "MAX_EXACT_INTEGER",
    "DECLARATION_TAGS",
    "VIEWS_KEY",
    "CheckTable",
    "Projection",
    "binding_pointer",
    "canonical_pointer",
    "label_text",
    "not_provided",
    "project",
    "tool_call_pointers",
]
