"""How to use the `ui-*` components, for every prompt that writes LPML markup.

The Widget prompts and the Flow Report prompt compose these pieces instead of keeping their
own copies, so a component change is described once.
Everything here is about using a component: which tags and attributes exist, how a value
is bound to the supplied data, which figures may appear as literal text, and how icons are
chosen. Rules about the kind of output (one Widget card, a report's sections, where action
buttons go) stay in that output's own prompt.

The text is what the Widget model has received since before this module existed. Changing
a word here changes every prompt that composes it. Whether the new wording works better is
a question for the model, not for a text comparison: run the same fixed inputs before and
after (see the eval to-do in docs/flow-report-design.md, section 10.8).
"""

from __future__ import annotations

from littlepress_atlas import IconMatchResult

__all__ = [
    "BINDING_RULES",
    "COMPONENT_CHOICE_RULES",
    "ICON_RULES",
    "INPUT_RULES",
    "available_icons_payload",
    "component_tag_reference",
]


# Every tag the compiler accepts, with its attributes and, for the components that take a
# whole block of data, the row counts and required fields the Foundation catalog declares.
# `tests/test_widget_component_guidance.py` checks those numbers against the catalog.
# Two counts depend on the output: a comparison table's rows and a bar chart's rows. The
# Atlas table and bar chart take more than a Chat Widget card shows, so
# `component_tag_reference` fills them in.
_COMPARISON_ROWS = "<max-comparison-rows>"
_BAR_ROWS = "<max-bar-rows>"
_LIST_ROWS = "<list-rows>"
_CHART_WINDOW = "<chart-window>"
# Only a Chat Widget projects a chart's window into its runtime data (the Flow Report
# compiler refuses the attribute), so only the Widget prompt mentions it.
_CHART_WINDOW_SENTENCE = (
    ' When a line or area time series has more rows than that limit, add window="last:N" to '
    "draw only the latest N rows, and name that period in the caption; keep the full rows in "
    "a table only if the user needs them."
)
# Only a Chat Widget composes list rows for now; the Flow Report prompt stays as it was.
_LIST_ROWS_LINE = (
    "- ui-list: source, gap(xs|sm|md|lg). Holds exactly one child: the layout of one row, "
    "repeated for every item of source (an array of objects). Inside the row, {$./field} reads "
    'that item\'s field, such as value="{$./name}"; a binding starting with a slash still reads '
    "from the top of the data. A row is built from ui-row, ui-column, ui-card, text tags, "
    "ui-meta, ui-chip, ui-icon, ui-image, ui-stat, ui-progress, ui-divider and ui-button, never "
    "controls, lists, charts, tables, forms or tabs. Every item must carry each field the row "
    "needs to draw a component; a field only some items carry fits an optional attribute "
    "(unit, caption).\n"
)
_COMPONENT_TAG_REFERENCE = """
Allowed nested tags (no others):
- ui-surface: state
- ui-column / ui-row: gap(xs|sm|md|lg), align(start|center|end|stretch), justify(start|center|end|between), wrap(true|false)
- ui-card: tone(default|tonal|accent), padding(compact|standard|spacious)
- ui-grid: columns(1|2|3), gap(xs|sm|md|lg), min-item-width(compact|medium|wide)
- ui-title / ui-text / ui-caption / ui-kicker: value; title role may be display|title|heading
- ui-icon: name(renderer enum), size(sm|md|lg), tone, label?, decorative(true|false)
- ui-meta: value, icon?
- ui-chip: label, tone(default|accent|info|positive|warning|danger), icon?
- ui-image: source (HTTP, HTTPS, or image data URL, literal or bound), caption, ratio(square|portrait|wide|feature), alt
- ui-stat: value, label, unit
- ui-progress: value, total(default 100), label, variant(bar|compact). The component prints the percentage itself, so label says what is progressing in words, never a percentage and never the value again.
- ui-metric-group: source, heading, caption. Shows 1-12 headline values, wrapping to rows of up to four; every item needs label and value (text or number; numbers print with thousands separators). Records, events, and options belong in ui-result-list.
- ui-result-list: source, id-path(default id), title-path, meta-path, icon-path?, action. Use it for records, documents, options, or events of any count; every item needs a unique id and the mapped title field.
<list-rows>- ui-timeline: source, title-path(default title), detail-path(default detail), state-path(default state). Use it for 2-10 ordered steps; every item needs the mapped title field, and state values are done|current|pending|error. Use ui-result-list for more records.
- ui-chart: source, kind(bar|line|area|pie|donut|radar|radial|scatter), variant(grouped|stacked|overlay|quadrant), orientation(horizontal|vertical), title, summary, caption, unit, label-path, series-paths, series-labels. Pick the kind from the data shape first: parts that sum to one whole worth naming, and reading exact values is secondary -> pie|donut, otherwise bar; 5-6 axes of 0-1 scores for 1-2 subjects -> radar, not bar; 1-4 amounts in one unit, each read against the largest of them (a full ring is the largest amount, never a plan, cap or target) -> radial, otherwise bar; parts adding up over time -> area; one measure over time -> line; two measures per item -> scatter; else compare by size -> bar. Numeric records only; never type a number. series-paths is optional (default: every number field, in the data's order); write it to pick a subset or when rows also carry totals, ids or other numbers. Every named field must be a number in every row; copy this shape: label-path="month" series-paths="web,app" series-labels="Web,App" - bare field names separated by commas, no quotes or brackets, and only series-labels may instead be one binding to an array of names. rows x series: bar 1-<max-bar-rows> x 1-4, line 2-31 x 1-4, area 3-31 x 1-3, pie|donut 2-6 x 1-1 (past 6 keep the top 5 and group the rest into one Other slice, then list them all), radar 5-6 x 1-2, radial 1-4 x 1-1, scatter 2-24 x 2-3 (series-paths = x, y, optional bubble size; two unlike axes, so no unit; series-labels name them).<chart-window> Row labels unique; series-labels match the series one for one; stacked, area, pie, donut and radial values >= 0. variant: bar(grouped|stacked), area(overlay|stacked), scatter(quadrant); orientation: bar only.
- ui-comparison: rows, columns, caption. Compares 1-10 columns, each with label, across 1-<max-comparison-rows> rows; every row needs label and cells, one {value, previous?, highlight?, tone?} per column. A value is a judgement word or a number; numbers print with thousands separators. previous is the prior period's value, drawn as a smaller line under value. tone(default|accent|info|positive|warning|danger) colours a status cell, whose value must still name the state in words. A column may add unit (1-16 characters, such as SGD or %), shown under its label. More columns than that: split into two tables with the same row labels.
- ui-divider: emphasis(normal|strong)
- ui-input: field-id, value(binding), label, input(text|email|tel|url|number|date|time|datetime-local), min/max(date/time strings)?, disabled?, validation(none|email|url|phone-e164|phone-sg|phone-cn|phone-us|phone-gb|iso-date|number|host), required(true|false), placeholder?, hint?, error?, icon?
- ui-textarea: field-id, value(binding), label, rows(2..12)?, required?, disabled?, placeholder?, hint?
- ui-select / ui-radio-group / ui-checkbox-group: field-id, value(binding), label, options(binding), required?, disabled?; select supports placeholder. Options are 1..50 objects with unique nonempty value and label. Single value is string; multiple value is string[].
- ui-checkbox: field-id, value(boolean binding), label, required?, disabled?
- ui-slider: field-id, value(number binding), label, min(default 0), max(default 100), step(default 1), disabled?
- ui-form: action, submit-label, title?, disabled?; contains controls, no nested forms. Each field-id and value binding must be unique inside the form. Submit uses only allowed action payload bindings and renders after its fields; required blank fields are valid initial drafts.
- ui-tabs: initial-index(default 0), contains 1..12 ui-tab elements with literal label and normal component children. Switching tabs never dispatches business actions.
- ui-button: label, action, intent(ink|accent|ghost|danger), leading-icon?, trailing-icon?
""".strip()


def component_tag_reference(
    max_comparison_rows: int, max_bar_rows: int, *, list_rows: bool = False
) -> str:
    """The tag list, with the table and bar chart row limits of the output that composes it.

    A Chat Widget passes its own 12 and 16 (``WIDGET_MAX_COMPARISON_ROWS``,
    ``WIDGET_MAX_BAR_ROWS``); a Flow Report passes its own limits. Every other number is
    the same for every output. ``list_rows`` adds ``ui-list``, whose rows the model composes,
    and the chart ``window`` sentence; only the Widget prompt passes it. A Flow Report
    projects its own chart rows and refuses ``window``, so its prompt has neither.
    """
    return (
        _COMPONENT_TAG_REFERENCE.replace(_COMPARISON_ROWS, str(max_comparison_rows))
        .replace(_BAR_ROWS, str(max_bar_rows))
        .replace(_LIST_ROWS, _LIST_ROWS_LINE if list_rows else "")
        .replace(_CHART_WINDOW, _CHART_WINDOW_SENTENCE if list_rows else "")
    )


# Binding syntax, and the rule that literal copy never carries a figure the data does not
# carry. The compiler does not look for numbers in literal copy, so this text is the only
# guard against a typed or mentally computed figure. The action-label exception applies
# only to a request that has `allowed_actions` (a Widget); a Flow Report request has none.
BINDING_RULES = """
Bindings use an RFC 6901 pointer relative to the supplied `data` object. `{$/title}` means `data.title` and
`{$/metrics/0/value}` means `data.metrics[0].value`. Never prefix a binding with `/json` or `/data`: those wrappers do
not exist in the supplied object. A binding must be the entire attribute value: mixed strings such as
`value="Expires {$/expires_at}"` are invalid because LPML has no text interpolation. Use separate typed text
nodes when a label and a bound value are both needed. Use bindings for business values; literal strings are only for
short labels, headings, and action copy. In that copy never type an amount, count, percentage, date or any
other figure the data does not carry, and never work one out (a sum, a difference, a share): if the data does
not carry it, leave it out. This does not cover a component's own settings (total, min, max, step, rows,
initial-index), and an action label supplied in allowed_actions, when the request has any, is copied exactly as given. Every binding must resolve in the supplied data. A ui-result-list source must
point to an array of objects with unique stable string ids. id-path, title-path, meta-path, and icon-path are relative
field names such as id, title, meta, and icon.
""".strip()


INPUT_RULES = """
An ui-input is a Host-owned input primitive, not a remote form engine. Its value must be an absolute data binding and
field-id must remain stable. Use a built-in validation profile for common formats; never invent regexes, executable
validators, or business rules. `host` means the renderer only displays the error bound by the Host. Submission is a
typed ui-form submit action or separate ui-button whose payload bindings point at the same data fields.
""".strip()


# Refers to the `available_icons` payload that `available_icons_payload` builds.
ICON_RULES = """
Icons may use only an exact name from available_icons. Contextual icons are optional suggestions; they do not replace
core and do not have to be used. Prefer a core icon when it is clearer, and use no icon when neither improves scanning.
usage_roles are soft placement hints, not hard constraints. Do not add an icon to every row. Status, risk, selection,
and action meaning must remain explicit in text and cannot rely on icon or color alone. Icons next to visible text are
decorative. A standalone non-decorative ui-icon requires a label. Success/error/warning, external links, chevrons, and
email/phone/date fields already have structural component meaning; do not second-guess those defaults merely to use a
contextual icon.
""".strip()


# When a component is worth using at all: icons, ui-kicker and ui-progress. The line breaks
# follow the Widget developer prompt paragraph these sentences sit in.
COMPONENT_CHOICE_RULES = """
Use controlled icons only when they improve recognition; do not
decorate every row. Use ui-kicker only when the eyebrow adds an identifier, scope, place, or time the title lacks
(for example "SQ 318 · Singapore to London" or "INC-284 · API latency"); never emit one that restates the title, names
what the card or section is for, or explains the recommendation. When a numeric progress value exists, use ui-progress
instead of expressing progress only as prose; if status only repeats the same percentage, drop it, because the bar
already prints the number.
""".strip()


def available_icons_payload(icon_match: IconMatchResult) -> dict[str, object]:
    """The `available_icons` entry of a user prompt: exact names only, never match scores."""

    return {
        "core": list(icon_match.core),
        "contextual": [
            {
                "name": candidate.name,
                "meaning": candidate.meaning,
                "usage_roles": list(candidate.usage_roles),
            }
            for candidate in icon_match.contextual
        ],
    }
