"""Mechanical fixes to the model's answer, made before the checks instead of a repair.

A repair costs a second model call and can fail in new ways, so a structure mistake that
has exactly one possible fix is fixed here. Nothing else is: a fix that needs a guess goes
to the checks and, from there, to the repair. Each fix is recorded as a run warning.

- The markup has a bare ``&`` (as in "R&D") that starts no entity: it becomes ``&amp;``.
- An attribute value holds a ``<``, as the prompt's own ``op="<="`` does: XML allows none
  there, so it becomes ``&lt;`` (2026-10-10: a whole answer failed to parse on it, twice).
- An element other than a section heading carries an ``id``: only the headings' ids are
  used (the table of contents points at them), so any other is dropped.
- All the sections sit inside one extra ``ui-column`` directly under ``ui-surface``: every
  inner column opens with a section heading, and the extra column holds nothing else, so it
  cannot be a section itself. The extra column is removed.
- A section heading's id is missing, is not a-z, 0-9 and hyphens (a Chinese report wrote
  ``id="结论"``, 2026-10-13), or repeats an earlier section's: it becomes ``section-<n>``,
  ``n`` the section's place in the body. Readers never see the id; only the table of contents
  points at it. The new id depends only on the section and the ones before it, so a stream's
  partials and its final answer give a section the same id.
- A slip the compiler reads anyway is read here first (Foundation's ``read_lpml_slips``,
  against the Host's data, so ``$/sales`` reads as ``{$/sales}`` when that value exists):
  text inside a text tag becomes its ``value``, ``{$ /x}`` and ``{$x}``
  become ``{$/x}``, and a written-out ``tone="neutral"`` or ``tone="plain"`` becomes
  ``tone="default"``. Without this the checks would read the markup one way and the
  compiler another, and a sentence written inside ``<ui-text>`` would reach the reader
  without the number and wording checks. These readings leave no warning: the meaning is
  unchanged.
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from typing import Any

from littlepress_generation.lpml import read_lpml_slips

from .checks import valid_section_id
from .markup import ISSUE_TAG, REPORT_ROOT, SECTION_TAG
from .projection import canonical_pointer

XML_SPACE = " \t\r\n"

_BARE_AMPERSAND = re.compile(r"&(?![A-Za-z][A-Za-z0-9]*;|#[0-9]+;|#x[0-9A-Fa-f]+;)")
# A quoted attribute value inside a start tag: name="..." or name='...', after any whitespace
# (a model writes one attribute per line, too).
_ATTRIBUTE_VALUE = re.compile(r"""(\s+[\w:.-]+\s*=\s*)(?:"([^"]*)"|'([^']*)')""")
_START_TAG = re.compile(r"<[A-Za-z][^<>]*?(?:\s+[\w:.-]+\s*=\s*(?:\"[^\"]*\"|'[^']*'))*\s*/?>", re.S)


def _escape_lt_in_values(markup: str) -> str:
    """Each ``<`` inside a quoted attribute value of a start tag, as ``&lt;``."""

    def value(match: re.Match[str]) -> str:
        double, single = match.group(2), match.group(3)
        if double is not None:
            return f'{match.group(1)}"{double.replace("<", "&lt;")}"'
        return f"{match.group(1)}'{single.replace('<', '&lt;')}'"

    return _START_TAG.sub(lambda tag: _ATTRIBUTE_VALUE.sub(value, tag.group(0)), markup)


def _is_section(column: ET.Element) -> bool:
    # With or without an id: a missing one is given below (review, 2026-10-13).
    return (
        column.tag == SECTION_TAG
        and len(column) > 0
        and column[0].tag == "ui-title"
        and column[0].get("role") == "title"
    )


def normalize_markup(markup: str, data: Any) -> tuple[str, list[str]]:
    """The markup with the fixes above made, and the slips the compiler reads read."""
    fixed, notes = _structure_fixes(markup)
    return read_lpml_slips(_number_bare_tool_pointers(fixed, data), data), notes


def _number_bare_tool_pointers(markup: str, data: Any) -> str:
    """A bare ``$/get_x/...`` (its braces missing) that names a tool call, with the call's number.

    The slip reader reads a bare pointer only when it exists in ``data``, and it does not
    know tool names; the number lets it find the value (review, 2026-10-10).
    """

    def value(match: re.Match[str]) -> str:
        quote = '"' if match.group(2) is not None else "'"
        written = match.group(2) if match.group(2) is not None else match.group(3)
        stripped = written.strip(XML_SPACE)
        if stripped.startswith("$/"):
            canonical, problem = canonical_pointer(data, stripped[1:])
            if problem is None and canonical != stripped[1:]:
                written = written.replace(stripped, "$" + canonical, 1)
        return f"{match.group(1)}{quote}{written}{quote}"

    return _START_TAG.sub(lambda tag: _ATTRIBUTE_VALUE.sub(value, tag.group(0)), markup)


def _structure_fixes(markup: str) -> tuple[str, list[str]]:
    notes: list[str] = []
    fixed = _BARE_AMPERSAND.sub("&amp;", markup)
    if fixed != markup:
        notes.append("The markup had a bare '&'; LittlePress escaped it as &amp;.")
    escaped = _escape_lt_in_values(fixed)
    if escaped != fixed:
        notes.append("An attribute value held a '<'; LittlePress escaped it as &lt;.")
        fixed = escaped
    try:
        root = ET.fromstring(fixed.strip())
    except ET.ParseError:
        return fixed, notes
    if root.tag != REPORT_ROOT:
        return fixed, notes
    # Ids first, so an id written on a column is gone before the sections are numbered; the
    # wrapper is recognised whether or not the headings hold ids.
    changed = _place_ids(root, notes)
    changed = _unwrap_sections(root, notes) or changed
    changed = _renumber_section_ids(root, notes) or changed
    return (ET.tostring(root, encoding="unicode") if changed else fixed), notes


def _renumber_section_ids(root: ET.Element, notes: list[str]) -> bool:
    """Give every section heading a valid id of its own; see the module docstring."""
    seen: set[str] = set()
    renamed = 0
    trimmed = False
    # Numbered as the checks number them: every direct child but the issues.
    sections = [child for child in root if child.tag != ISSUE_TAG]
    for position, column in enumerate(sections, start=1):
        if column.tag != SECTION_TAG or not len(column):
            continue
        heading = column[0]
        if heading.tag != "ui-title" or heading.get("role") != "title":
            continue
        written = (heading.get("id") or "").strip(XML_SPACE)
        if valid_section_id(written) and written not in seen:
            seen.add(written)
            if written != heading.get("id"):
                # Spaces around a valid id: the same id, so no note.
                heading.set("id", written)
                trimmed = True
            continue
        new, suffix = f"section-{position}", 2
        while new in seen:
            new, suffix = f"section-{position}-{suffix}", suffix + 1
        heading.set("id", new)
        seen.add(new)
        renamed += 1
    if renamed:
        notes.append(
            f"{renamed} section id(s) were missing, not a-z, 0-9 and hyphens, or repeated an earlier "
            "one; LittlePress renamed them section-<n>."
        )
    return bool(renamed) or trimmed


def _unwrap_sections(root: ET.Element, notes: list[str]) -> bool:
    columns = [child for child in root if child.tag != ISSUE_TAG]
    if len(columns) != 1 or columns[0].tag != SECTION_TAG:
        return False
    wrapper = columns[0]
    inner = list(wrapper)
    if len(inner) < 2 or wrapper.attrib or not all(_is_section(column) for column in inner):
        return False
    position = list(root).index(wrapper)
    root.remove(wrapper)
    for offset, column in enumerate(inner):
        root.insert(position + offset, column)
    notes.append("The sections sat inside one extra ui-column; LittlePress removed the wrapper.")
    return True


def _place_ids(root: ET.Element, notes: list[str]) -> bool:
    """Keep ids only on section headings; any other id is dropped."""
    candidates = [child for child in root if child.tag != ISSUE_TAG]
    if len(candidates) == 1 and candidates[0].tag == SECTION_TAG and len(candidates[0]) and candidates[0][0].tag == SECTION_TAG:
        # One extra column around all the sections: its columns are the sections.
        candidates = list(candidates[0])
    headings = {
        id(column[0])
        for column in candidates
        if column.tag == SECTION_TAG and len(column) and column[0].tag == "ui-title" and column[0].get("role") == "title"
    }
    dropped = 0
    for element in root.iter():
        if "id" in element.attrib and id(element) not in headings:
            del element.attrib["id"]
            dropped += 1
    if dropped:
        notes.append(f"{dropped} element(s) other than section headings had an id; LittlePress dropped it.")
    return bool(dropped)


__all__ = ["normalize_markup"]
