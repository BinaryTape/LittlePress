"""Read the model's answer: one report.

The model returns one XML element and nothing else (report input design, section 5;
generation output design, section 3):

- ``<ui-surface title="...">``: the report. Its direct children are ``ui-column``
  sections, each opening with ``<ui-title id="..." value="..." role="title" />``, and any
  number of ``<report-issue kind="conflict|missing_context" message="..." />``: the
  conflicts and gaps the report found in the material. Issues are not body components;
  they go to ``ReportDocument.issues`` and the Host shows them near the title.

Everything here is about the answer's shape; the sections' headings and content are checked
in ``checks.py`` and the data the components read in ``projection.py``.
"""

from __future__ import annotations

from dataclasses import dataclass
import re
import xml.etree.ElementTree as ET

from littlepress_generation.providers.parsing import strip_code_fences

from pydantic import ValidationError

from littlepress_generation.report.document import (
    MAX_MESSAGE_CHARS,
    MAX_REPORT_TITLE_CHARS as MAX_TITLE_CHARS,
)

from .models import ReportIssue

REPORT_ROOT = "ui-surface"
ISSUE_TAG = "report-issue"
SECTION_TAG = "ui-column"
ISSUE_KINDS = ("conflict", "missing_context")

_FORBIDDEN_XML = re.compile(r"<\s*!|<\s*\?")
_ROOT_OPEN = re.compile(rf"<{REPORT_ROOT}(?=[\s/>])")
_XML_SPACE = " \t\r\n"


class ReportMarkupError(ValueError):
    """The answer is not one report element; the message is repair input."""


class ReportMarkupIncomplete(ReportMarkupError):
    """The root element opened but never closed: the answer was cut off."""


def extract_report_markup(text: str) -> str:
    """The one root element in the model's text, without fences or text around it."""
    clean = strip_code_fences(text)
    opened = _ROOT_OPEN.search(clean)
    if opened is None:
        raise ReportMarkupError(
            f"Return exactly one <{REPORT_ROOT} title=\"...\">...</{REPORT_ROOT}> element "
            "and nothing else: no JSON, code fence or commentary."
        )
    name = REPORT_ROOT
    closing = f"</{name}>"
    end = clean.rfind(closing)
    if end < opened.start():
        raise ReportMarkupIncomplete(
            f"The <{name}> element never closes; the answer stops before </{name}>."
        )
    return clean[opened.start() : end + len(closing)].strip()


def _message(element: ET.Element) -> str:
    """An issue's words: the ``message`` attribute, or the text inside the tag."""
    written = element.get("message")
    if written is not None:
        return written.strip(_XML_SPACE)
    return re.sub(f"[{_XML_SPACE}]+", " ", element.text or "").strip(_XML_SPACE)


@dataclass
class ReportMarkup:
    """A parsed report: its title, the issues it states and the root to compile.

    ``root`` no longer holds the ``report-issue`` elements; its children are the sections.
    """

    title: str
    issues: list[ReportIssue]
    root: ET.Element


def parse_report_markup(markup: str) -> ReportMarkup:
    """Parse one root element; raises ``ReportMarkupError`` with every rule it breaks."""
    if _FORBIDDEN_XML.search(markup):
        raise ReportMarkupError("The answer must not contain XML declarations, DTDs or processing instructions.")
    try:
        root = ET.fromstring(markup.strip())
    except ET.ParseError as error:
        raise ReportMarkupError(f"The answer is not well-formed XML: {error}.") from error
    if root.tag != REPORT_ROOT:
        raise ReportMarkupError(f"The root element must be <{REPORT_ROOT}>, not <{root.tag}>.")
    errors: list[str] = []
    title = (root.get("title") or "").strip(_XML_SPACE)
    if not title:
        errors.append(f'<{REPORT_ROOT}> needs title="...": the report title, one line that states the answer.')
    elif len(title) > MAX_TITLE_CHARS:
        errors.append(f"The report title is {len(title)} characters; keep it to {MAX_TITLE_CHARS}.")
    elif title.startswith("{$"):
        errors.append("The report title is literal text, never a binding.")
    unknown = sorted(set(root.attrib) - {"title"})
    if unknown:
        errors.append(f"<{REPORT_ROOT}> takes only title; remove {', '.join(unknown)}.")
    issues: list[ReportIssue] = []
    for child in list(root):
        if child.tag == ISSUE_TAG:
            root.remove(child)
            issue = _issue(child, errors)
            if issue is not None:
                issues.append(issue)
        elif child.tag != SECTION_TAG:
            errors.append(
                f"<{REPORT_ROOT}> holds only <{SECTION_TAG}> sections and <{ISSUE_TAG}> elements; "
                f"found <{child.tag}>. Put it inside a section."
            )
    if not len(root):
        errors.append(f"The report needs at least one <{SECTION_TAG}> section.")
    if errors:
        raise ReportMarkupError("\n".join(errors))
    return ReportMarkup(title=title, issues=issues, root=root)


def _issue(element: ET.Element, errors: list[str]) -> ReportIssue | None:
    kind = (element.get("kind") or "").strip(_XML_SPACE)
    message = _message(element)
    where = f"<{ISSUE_TAG} kind=\"{kind}\">"
    unknown = sorted(set(element.attrib) - {"kind", "message"})
    if unknown:
        errors.append(f"{where} takes only kind and message; remove {', '.join(unknown)}.")
    if len(element):
        errors.append(f"{where} holds no elements; write its words in message.")
    if kind not in ISSUE_KINDS:
        errors.append(f"{where}: kind is {' or '.join(ISSUE_KINDS)}.")
        return None
    if not message.strip():
        errors.append(f"{where} needs message: what conflicts or is missing, for the reader.")
        return None
    if len(message) > MAX_MESSAGE_CHARS:
        errors.append(f"{where}: the message is {len(message)} characters; keep it to {MAX_MESSAGE_CHARS}.")
        return None
    try:
        return ReportIssue(kind=kind, message=message)  # type: ignore[arg-type]
    except ValidationError as error:
        errors.append(f"{where}: {_rule(error)}")
        return None


def _rule(error: ValidationError) -> str:
    """The rules a value broke, by field, never the value itself."""
    return "; ".join(
        f"{'.'.join(str(part) for part in item['loc']) or 'value'}: {item['msg']}" for item in error.errors()
    ) + "."


__all__ = [
    "ISSUE_KINDS",
    "ISSUE_TAG",
    "REPORT_ROOT",
    "SECTION_TAG",
    "ReportMarkup",
    "ReportMarkupError",
    "ReportMarkupIncomplete",
    "extract_report_markup",
    "parse_report_markup",
]
