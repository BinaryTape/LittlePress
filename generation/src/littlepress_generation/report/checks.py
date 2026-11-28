"""Deterministic checks on a report body (design 10.4, step 2).

Every message names the section or element it is about, because it goes back to the model
once as repair input and, if the repair fails too, to the person reading the run details.
None of these checks reads meaning: whether the words answer the question is left to the
benchmark scorer and a person.

A report has as many sections as its content needs, from one up (report input design,
section 3.4): no fixed first "answer" or last "limits" section. What stays is what the
table of contents and the chat answer need: every section opens with its own heading, the
headings are unique, and the first section says something in a ``ui-text``, which is
where the chat answer is read from.
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from typing import Any

from littlepress_generation.json_pointer import MISSING, resolve_pointer

from .markup import ReportMarkup, SECTION_TAG
from .projection import DECLARATION_TAGS, binding_pointer


class ReportCheckFailure(ValueError):
    """The model's answer broke a rule it can fix; the message is its repair input."""


# A report has no actions, forms or inputs (design 10.5).
ACTION_TAGS = frozenset(
    {
        "ui-button",
        "ui-form",
        "ui-input",
        "ui-textarea",
        "ui-select",
        "ui-radio-group",
        "ui-checkbox-group",
        "ui-checkbox",
        "ui-slider",
    }
)
SECTION_HEADING_ROLE = "title"
MAX_SECTION_TITLE_CHARS = 160
_SECTION_ID = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
_MAX_SECTION_ID = 60


def valid_section_id(value: str) -> bool:
    """Lowercase a-z and 0-9 words joined by hyphens, at most 60 characters."""
    return bool(_SECTION_ID.match(value)) and len(value) <= _MAX_SECTION_ID


def _literal_texts(root: ET.Element) -> list[str]:
    """Literal attribute values in the sections; the root's own title is not body text."""
    return [
        value
        for section in root
        for element in section.iter()
        if element.tag not in DECLARATION_TAGS
        for name, value in element.attrib.items()
        if name != "id" and binding_pointer(value) is None
    ]


def section_headings(root: ET.Element) -> list[tuple[str, str]]:
    """(id, title) of each section, in order: what its first child says.

    Safe on any body, because ``prepare_body`` reads it before deciding (every error goes
    back at once): a section with no children reads as ("", ""), and ``body_errors``
    names what is wrong with it.
    """
    return [(column[0].get("id") or "", column[0].get("value") or "") if len(column) else ("", "") for column in root]


def body_errors(markup: ReportMarkup, *, first_index: int = 1) -> list[str]:
    """Every structure rule the body breaks; [] when the sections can be compiled.

    ``first_index`` is the place of the root's first section in the whole body: a stream
    checks each section on its own as it is finished, numbered as the body numbers it, and
    only the body's first section must hold the ui-text the chat answer is read from.
    """
    root = markup.root
    errors: list[str] = []
    headings: set[int] = set()
    ids: list[str] = []
    titles: list[str] = []
    for index, column in enumerate(root, start=first_index):
        first = column[0] if len(column) else None
        if first is None or first.tag != "ui-title" or first.get("role") != SECTION_HEADING_ROLE:
            errors.append(
                f'section {index}: its {SECTION_TAG} must start with <ui-title id="..." value="..." '
                'role="title" />, the heading the table of contents points at.'
            )
            continue
        headings.add(id(first))
        section_id = (first.get("id") or "").strip()
        where = f"section {index} ({section_id or 'no id'})"
        if not valid_section_id(section_id):
            errors.append(
                f"{where}: its heading id must be lowercase words joined by hyphens, at most "
                f"{_MAX_SECTION_ID} characters."
            )
        value = first.get("value") or ""
        if binding_pointer(value) is not None:
            errors.append(f"{where}: its heading value is the literal section title, never a binding.")
        elif not value.strip() or len(value) > MAX_SECTION_TITLE_CHARS:
            errors.append(f"{where}: its heading value is the section title, 1-{MAX_SECTION_TITLE_CHARS} characters.")
        elif value.strip() == markup.title.strip():
            errors.append(f"{where}: its heading repeats the report title; the Host shows the title.")
        ids.append(section_id)
        titles.append(value)
    for duplicate in sorted({item for item in ids if item and ids.count(item) > 1}):
        errors.append(f"section id {duplicate!r} is used more than once.")
    for duplicate in sorted({item for item in titles if item and titles.count(item) > 1}):
        errors.append(f"section title {duplicate!r} is used more than once.")
    sections = list(root)
    if first_index == 1 and sections and not any(element.tag == "ui-text" for element in sections[0].iter()):
        errors.append(
            "section 1 must say what the report finds in a ui-text after its heading; the chat "
            "answer is read from it."
        )
    for element in root.iter():
        if element.tag in ACTION_TAGS or (element.get("action") is not None and element.tag not in DECLARATION_TAGS):
            errors.append(
                f"<{element.tag}> is not allowed: a report has no buttons, forms, inputs or actions."
            )
        if (
            element.tag == "ui-title"
            and element.get("role") == SECTION_HEADING_ROLE
            and id(element) not in headings
        ):
            errors.append(
                f'<ui-title value="{element.get("value")}"> uses role="title", which only the '
                'section headings use; use role="heading" for a heading inside a section.'
            )
    if any(text.strip() == markup.title.strip() for text in _literal_texts(root)):
        errors.append(
            "the body repeats the report title word for word; the Host shows the title, so the "
            "body must not."
        )
    return errors


def strip_heading_ids(root: ET.Element) -> None:
    """Remove what only the report reads: the root's title and the section ids.

    The Host shows the title above the body, and the compiler takes neither attribute.
    """
    root.attrib.pop("title", None)
    for column in root:
        if len(column) and column[0].tag == "ui-title":
            column[0].attrib.pop("id", None)


def _number_at(raw: str | None, data: dict[str, Any], default: float | None) -> float | None:
    if raw is None:
        return default
    pointer = binding_pointer(raw)
    value: Any = raw
    if pointer is not None:
        value = resolve_pointer(data, pointer)
        if value is MISSING:
            return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def data_errors(root: ET.Element, data: dict[str, Any]) -> list[str]:
    """Rules that need the values read from the data: a progress bar within its total."""
    errors: list[str] = []
    for element in root.iter("ui-progress"):
        shown = _number_at(element.get("value"), data, None)
        total = _number_at(element.get("total"), data, 100.0)
        if shown is not None and total is not None and shown > total:
            # The values come from the Host's data, so the message never repeats them.
            errors.append(
                "<ui-progress> shows a value above its total; a progress bar would look full. Show the "
                "value in a ui-stat or a table instead."
            )
    return errors


__all__ = [
    "ACTION_TAGS",
    "SECTION_HEADING_ROLE",
    "ReportCheckFailure",
    "body_errors",
    "data_errors",
    "section_headings",
    "strip_heading_ids",
    "valid_section_id",
]
