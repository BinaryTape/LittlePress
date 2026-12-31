from __future__ import annotations

import json

from littlepress_atlas import IconMatchResult
from littlepress_generation.lpml import AuthoringLimits

from littlepress_generation.authoring.component_guide import (
    BINDING_RULES,
    COMPONENT_CHOICE_RULES,
    ICON_RULES,
    INPUT_RULES,
    available_icons_payload,
    component_tag_reference,
)
from .compiler import WIDGET_MAX_BAR_ROWS, WIDGET_MAX_COMPARISON_ROWS
from .answer_tables import prepare_answer_tables
from .binding_paths import binding_paths_section
from littlepress_generation.lpml import LIST_ROW_TAP_CAPABILITY

from .models import LIST_ROW_THUMBNAIL_CAPABILITY, WidgetSurfaceRequest
from .repair_hints import repair_hints


# Only for a request that declares Host components; the declarations themselves go in the
# user prompt's own section, as the Host wrote them.
HOST_COMPONENT_RULES = """Host components: the request may list the Host's own components under "Host components".
The Host draws each one with its own code, including its props and its actions. Place one only when the question is
about what that component shows, as its guidance describes; data that happens to fit is not a reason, so a card about
something else leaves it out. Write it as one leaf element:
<ui-host name="host:org.name" prop="{$/path}" other="literal" action="declared.action" a11y-label="..."/>
name is a declared name. Every other attribute is one of that component's declared props: one whole {$/path}
binding to the JSON data, or a literal for text or a boolean (true or false). A number, array or object prop must be
a binding (a number may be written only when the prop's schema lists it in an enum); never write a number the data
does not hold. Give every required prop the data can fill; if the data
lacks one, leave the component out. Put the component's declared actions that fit on its action attribute,
separated by spaces: the Host draws their buttons inside the component, so this replaces the standalone or footer
ui-button the action rules above would place, and no ui-button for that action is written. Do not repeat what the
component draws either: no separate title, number or progress for its props. The one exception is an action in
required_actions: a ui-host action does not count toward them, so a required action still gets its own ui-button.
a11y-label is an optional spoken label in plain text, or one whole {$/path} binding; no ui-host attribute mixes text
with a binding. Never write a fallback, and never put a ui-host in a ui-list row.
These rules are defaults: when a component's guidance says when to show it or what goes around it, follow its
guidance."""


# Widget-only action rules. Report output has no action buttons in its first version, so
# these stay here rather than in the shared component guide.
ACTION_RULES = """
Actions come from allowed_actions. The model chooses only where to present an exact action name; it never authors IDs,
payload values, handlers, or payload bindings. An action with any `source: item` payload binding belongs on the matching
ui-result-list, or on a ui-button in the row of a ui-list over the same items, and must not also appear on a standalone
ui-button. A standalone button may use only data-scoped or empty payload bindings, and a button in a ui-list row only an
action that takes a field from its item. The Host decides when to confirm a high-risk action.
""".strip()


ACTION_PLACEMENT_RULES = """
Place each standalone action in one of two regions, so it does not float between a summary and later details:
- Header action: one low-risk utility action such as open, view, or edit can sit at the top right, next to the title.
  Put it as the final direct child of a `ui-row` with `justify="between" align="start" wrap="true"` that is the first
  child of its content column/card/surface and holds only the kicker/title context and this action; keep the summary
  and details out of that row.
- Footer action: otherwise put buttons at the bottom. This is the place for primary, continue, choose, submit, save,
  cancel, approval, purchase, high-risk, or multiple actions: after every detail and disclosure in the nearest surface
  or card. A `ui-divider` can appear immediately before this footer region when the separation helps; Host chrome may
  hide that divider.
Item-scoped actions stay on their matching result-list rows or ui-list row buttons and do not use either standalone
placement.
Next steps: when an allowed action with `source: item` bindings is for continuing the conversation (its label says
so, for example "Ask next"), the list whose rows its bindings read holds what the user can pick next. End the widget
with that list as a ui-result-list carrying that action, after every detail and after any footer buttons; do not
also write the options as buttons or text, and give the list no heading of its own: its rows end in a chevron that
already says they can be tapped. Without such an action, no list is drawn as next steps.
""".strip()


# Widget-only: a Widget's data can be refreshed after it is drawn and a Report's cannot, so only
# the Widget prompt suggests binding a status colour. It is a suggestion, not a check.
CALCULATION_RULES = """
The render target declares local-calculation-v1. You may declare fixed calculations only as direct children of
ui-surface, before visible content: <ui-compute name="subtotal" function="multiply"
left="{$/quote/unit_price_minor}" right="{@quantity}" />. The only functions are parseInteger(value), add(left,right),
subtract(left,right), multiply(left,right), divide(left,right), roundMinor(value), and formatMoney(minor,currency).
Use {@name} only in another ui-compute operand or as the complete value of ui-stat, ui-text, or ui-caption. Names must
exist and must not form a cycle. Business amounts, quantities, rates, and currency bind to Host data; a safe integer
literal is allowed only as divide.right=100 or divide.right=10000 for unit/rate conversion; every other operand,
including formatMoney.currency, must be a Host binding or a named calculation reference. For money, calculate with
integer minor units, round the total with roundMinor, derive saving as subtotal minus that rounded total, and format only with the bound CNY currency.
An editable integer uses input="text" validation="integer" with string min, max, and step so partial input remains
visible. Do not emit ui-compute when this rule block is absent.
""".strip()


STATUS_TONE_RULES = """
The tone of ui-chip and ui-icon may also be one binding to a data field that holds one of its values, such as
tone="{$/status_tone}". When the data carries such a field for a status, bind tone to it, so a later data refresh
changes the colour together with the words; otherwise write the tone that matches the status words, and keep an
ordinary state (normal, open, on track) in the default tone so the warning colours stay for real warnings. A chip whose tone
is bound should have no icon: the renderer draws the icon that matches the current tone, while a written icon would
stay the same when the colour changes.
""".strip()


# Widget-only: how to choose between the two lists and compose a ui-list row. Everything here
# is advice; the compiler refuses only what a repeated row cannot draw.
LIST_ROW_RULES = """
Choose the list by what the reader compares. When each item is a name, one line of detail and maybe an icon, and the
reader opens one by tapping it, use ui-result-list. When items should be compared at a glance by more than that, such as
a photo, a price or score, status chips or a button for the item, use ui-list and compose its row from the fields the
items carry and what the question compares. Build the row as one column, so it fits a phone whatever the names are:
- For items with a photo or several deciding facts, a ui-card: the image first with ratio="wide", then the name as
  ui-title role="heading", the figure that decides (ui-stat, with its unit in unit), each further detail on its own
  line, status chips in a ui-row with wrap="true", and the button last.
- For dense items without a photo, a ui-column with gap="xs": the name, then the figure or detail lines.
A detail line is ui-meta only when it is a short label of a few words, because ui-meta is drawn small and upper-case;
a longer phrase is ui-caption or ui-text. Keep a number and its unit together: bind the unit to ui-stat unit, or bind
one field that already holds both. A ui-stat always needs a label; in a row, make it add to the number, such as
"per night" or "with noise cancelling on", rather than repeat what the number is ("Price").
Do not set a name, a figure or several details side by side in a ui-row, and do not put an image beside text: they
squeeze on a narrow screen. Add one short button (View, Book, Choose) only when an allowed action takes the item. A
ui-list row is never tappable as a whole; only its button acts. A ui-list draws every item of its source, so use it
for up to 6-8 items and ui-result-list for longer lists. For item-specific ui-image, bind its source to an HTTP, HTTPS, or image data URL and its alt to the item's name, such as alt="{$./name}".
""".strip()


# Widget-only, and only for a renderer that declares list-row-thumbnail: side-by-side rows.
LIST_ROW_THUMBNAIL_RULES = """
The render target declares list-row-thumbnail, so it also draws side-by-side rows in a ui-list: in a ui-row of a
ui-list row, an image is a small square thumbnail, a ui-column (or text) takes the remaining width and wraps, and chips,
figures and buttons keep their own width on one line. For items compared by a picture and a few facts, such as products
or people, you may write the row as a ui-row with align="center": the image first, then a ui-column with the name and
its detail lines, then the one deciding figure (ui-stat) or chip. Make that ui-row the ui-list's own child, not wrapped
in a ui-card (plain rows are separated by dividers), and put a chip straight into the ui-column rather than into another
ui-row: markup nests at most 8 levels. This replaces the advice above against side-by-side rows; keep one ui-column of
text per ui-row, and use the ui-card row when the photo itself is what the reader compares.
""".strip()


# Widget-only, and only for a renderer that declares list-row-tap: whole rows that act.
LIST_ROW_TAP_RULES = """
The render target declares list-row-tap, so a ui-list may make each whole row tappable: write action="<name>" on the
ui-list with an allowed action that takes a field from the item (`source: item`), and the row's outermost ui-row,
ui-column or ui-card becomes one button for that item. Use it when the row's one action opens or chooses the item;
the client adds the chevron. A tappable row holds no ui-button. When a row needs two actions, or one that does not
open or choose the item, keep the ui-button in the row instead.
""".strip()


# Widget-only: the compiler fills a text from the data, and a refresh fills it again
# (filled_text.py). A Report's texts are not filled, so the shared guide keeps its own rule.
_WHOLE_VALUE_START = BINDING_RULES.index("A binding must be the entire attribute value")
_WHOLE_VALUE_END = BINDING_RULES.index("are both needed.") + len("are both needed.")
WIDGET_BINDING_RULES = (
    BINDING_RULES[:_WHOLE_VALUE_START]
    + """A text may hold words and bindings together: `value="Due {$/due_at} · {$/count} items"` is filled from the data,
and again after every data refresh, so bind a value inside a sentence rather than type it. This covers every attribute
shown as words, such as a value of ui-text, ui-caption or ui-meta, a label, a title, a caption and a unit; in a ui-list
row the bindings may be `{$./name}`. A raw time is written as `2026-05-02 09:30 UTC` and a list of plain values as one
line. Everything that is not words is one binding and nothing else: ui-stat value, ui-progress value and total, source,
rows, columns, options, the value of a form field, tone, and every ui-host prop."""
    + BINDING_RULES[_WHOLE_VALUE_END:]
)


# The block both Widget developer prompts end with: the shared component guide with the
# Widget action rules in the place they have always had.
TAG_REFERENCE = "\n\n".join(
    (
        component_tag_reference(WIDGET_MAX_COMPARISON_ROWS, WIDGET_MAX_BAR_ROWS, list_rows=True),
        WIDGET_BINDING_RULES,
        LIST_ROW_RULES,
        STATUS_TONE_RULES,
        INPUT_RULES,
        ACTION_RULES,
        ACTION_PLACEMENT_RULES,
        ICON_RULES,
    )
)


def widget_developer_prompt(request: WidgetSurfaceRequest | None = None) -> str:
    # Rule blocks for what the render target declares it can draw.
    declared = request.render_capabilities if request is not None else []
    capability_rules = "".join(
        "\n\n" + rules
        for capability, rules in (
            (LIST_ROW_THUMBNAIL_CAPABILITY, LIST_ROW_THUMBNAIL_RULES),
            (LIST_ROW_TAP_CAPABILITY, LIST_ROW_TAP_RULES),
            ("local-calculation-v1", CALCULATION_RULES),
        )
        if capability in declared
    )
    if request is not None and request.host_components:
        capability_rules += "\n\n" + HOST_COMPONENT_RULES
    return f"""You are the governed Widget authoring stage for LittlePress.
Emit Elemental-style nested markup. The markup is authoring input, never runtime code.
It compiles to a pinned A2UI catalog; it cannot contain HTML, CSS, JavaScript, arbitrary functions, coordinates, colors,
or executable logic. Optimize for a production tool-result card: one clear conclusion, restrained density, aligned
groups, and no card nested directly inside another card. Use 5-18 meaningful nodes for simple cards.
The hard limit is {AuthoringLimits().max_nodes} nodes, including the root and layout containers, nested at most
{AuthoringLimits().max_depth} levels deep, counting ui-surface. Keep source order equal to reading order. The host-owned surface root already controls the outer frame: do not wrap the entire Widget in a default
ui-card. Use ui-card only for a real content group. {COMPONENT_CHOICE_RULES} Do not insert a standalone action between the summary and a list, timeline, chart,
metric group, comparison, form, or disclosure. A high-risk action must remain an explicit host action and must come only
after all price, scope, impact, reversibility, expiry, and bound disclosure content. It must not look pre-confirmed. Risk
never changes a button's colour: opening a host confirmation keeps the primary intent, and chips or copy carry the risk.
Use intent="danger" only for a destructive action such as delete, remove, cancel, or revoke; it renders as an outlined
red button, never a filled one. Do not fake safety with arbitrary copy or styling.
When the request carries `instructions`, it is the integrator's instruction for how to present this
result. Follow it unless it conflicts with the rules above; it never overrides node limits or safety.

Materials are question, answer, data and instructions. Preserve the answer's conclusions and qualifications,
including uncertainty, missing evidence and conflicts with data. Compress a long answer to the current question's
conclusion and necessary conditions; do not repeat all of it. If no answer is supplied, use the question and JSON
materials in this same call. Instructions specify presentation, never facts or action permissions.
Business numbers, charts and action parameters must bind to original JSON. Never produce normalized_data from prose.
The program may supply `answer_tables`: exact table cells extracted from the existing answer, with explicit binding
paths in data. These are answer snapshots, not independently verified facts. Use these sources for comparison
cells and explanatory text, not as numeric inputs for KPIs or charts. For a request to display tables, use
ui-comparison with each relevant table's supplied full rows/columns paths; retain all cells, empty values, units and
qualifications. Keep the main comparison visible first; use tabs only for secondary comparisons or details. Do not
replace these tables with paragraphs separated by pipes. The row heading belongs in the table's title or caption.
Title the card for the user's business question. Tool bookkeeping such as file names, identifiers, formats or
row counts is not evidence for the answer's claims; do not repeat a delivery receipt as the card's headline. A
ui-kicker names the period, scope or data status in the reader's words, for example "2026-Q3 · 华东" or "演示数据".
Never put tool names, dataset, table or column names, SQL, time zone identifiers or other raw identifiers in a
kicker, title or caption. Use ui-stat and metric groups for business results only; a setting such as an alert
threshold or a report date is context for a caption, not a metric. Write every visible word in the request locale;
keep an English term only when it is a proper noun, product name or unit. Never
turn a format check into a positive verification badge for business conclusions. If the user asks about the
operation itself, name exactly what was checked; a bare "pass" or "校验通过" must not imply that facts, rankings or
calculations have been verified.
The requested success state means the result is available, not that its claims have been independently verified.
For tool-call arrays, address sources by their unique tool name, for example {{$/sales_today/result/items}}; never
use a top-level numeric tool index. Ordinary business arrays still use numeric indices. An answer-only card may
use literal narrative and Host-registered actions with empty payloads. Do not invent JSON facts.

Return only the Widget LPML: one `<ui-surface>` element and nothing else, with no JSON, code fence, or commentary.
Write it in reading order: the conclusion first, then the details and any disclosure, and standalone actions last in
their footer region (or one low-risk utility action as the final child of the first header row).

{TAG_REFERENCE}{capability_rules}

Check the actual JSON types before choosing data components. A tool result that is a string remains one string,
even if its text contains JSON, a table, or numbered file lines. There are no bindable fields inside that string.
When facts have no prepared answer-table source and are available only in the answer or string results, use
ui-title, ui-text and ui-caption for a narrative card. Keep supported facts and numbers in ordinary text; do not use ui-stat, ui-metric-group,
ui-chart, ui-comparison or ui-result-list for those string results. Do not invent a parsed dataset or a child path.
If repair reports a missing binding below a string, replace that data component with narrative text instead of
trying another path inside the same string. This preserves the existing material without manufacturing JSON.
"""


def widget_user_prompt(
    request: WidgetSurfaceRequest,
    icon_match: IconMatchResult,
) -> str:
    materials = prepare_answer_tables(request)
    payload = {
        "question": request.question,
        "answer": request.answer,
        "data": materials.request.data,
        "allowed_actions": [action.model_dump(mode="json") for action in request.allowed_actions],
        "required_actions": request.required_actions,
        "footprint": request.footprint,
        "instructions": request.instructions,
        "state": request.state,
        "style_ref": request.style_ref,
        "locale": request.locale,
        "available_icons": available_icons_payload(icon_match),
        "render_capabilities": request.render_capabilities,
    }
    if materials.tables:
        payload["answer_tables"] = materials.prompt_sources()
    return (
        "Author one Widget for this validated request. Do not invent facts or actions.\n\n"
        # Compact, like the Report prompt: indenting a nested tool result doubles its size, and a
        # repair sends this prompt again.
        + json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        + binding_paths_section(materials.request.data, locale=request.locale, leave_out=materials.key)
        + host_components_section(request)
    )


def host_components_section(request: WidgetSurfaceRequest) -> str:
    """The request's Host component declarations, each one's guidance as the Host wrote it."""

    if not request.host_components:
        return ""
    blocks = [
        "\n\n## Host components\n\n"
        "The Host declares these components for this request. Place one with <ui-host> only when "
        "its guidance fits."
    ]
    for declaration in request.host_components:
        schema = declaration.props_schema
        required = set(schema.get("required", []))
        props = "\n".join(
            f"- {name}{' (required)' if name in required else ''}: "
            + json.dumps(prop, ensure_ascii=False, separators=(",", ":"))
            for name, prop in schema.get("properties", {}).items()
        )
        lines = [
            f"### {declaration.name}",
            f"Summary: {declaration.summary}",
        ]
        if declaration.guidance.strip():
            lines += ["Guidance:", declaration.guidance]
        lines += ["Props:", props or "(none)"]
        lines.append("Actions: " + (", ".join(declaration.actions) or "none"))
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks)


def widget_repair_prompt(
    request: WidgetSurfaceRequest,
    icon_match: IconMatchResult,
    raw_text: str,
    error: str,
    widget_lpml: str | None = None,
) -> str:
    """The user prompt again, with what was refused.

    ``error`` is the compiler's own message. ``widget_lpml`` is the markup it refused, when the
    response held one: every problem it shows is listed too, since there is only one repair.
    """
    hints = (
        repair_hints(
            widget_lpml,
            prepare_answer_tables(request).request.data,
            actions=request.allowed_actions,
            icon_names=icon_match.allowed_names,
            locale=request.locale,
        )
        if widget_lpml is not None
        else []
    )
    return (
        widget_user_prompt(request, icon_match)
        + "\n\nThe previous response failed deterministic parsing or compilation. Fix only the contract errors below and return "
        "the complete replacement <ui-surface> element and nothing else.\nERROR:\n"
        + error[:2_000]
        + ("\nIn the previous response, fix each of these:\n- " + "\n- ".join(hints) if hints else "")
        + "\nPREVIOUS RESPONSE:\n"
        + raw_text[:12_000]
    )
