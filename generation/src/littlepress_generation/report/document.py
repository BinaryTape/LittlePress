"""The saved result of one Flow Report: what the Host needs besides the body.

A report answers one question. The Host hands over the question, any answer its own agent
already wrote and the data its tools returned; LittlePress assembles the report. A
``ReportDocument`` pairs the compiled report body (a Foundation ``SurfaceArtifact``) with
what a reader checks before trusting it: the question, which input the numbers came from,
the sources the Host named, the conflicts and gaps the report found in the material
(``issues``), how the body was produced, and the section list the Host turns into a table
of contents. New data means a new report; a saved report is not updated in place.

A document has no typed time range or completeness: they live in the Host's data, in the
Host's own words.

The document title is the page's only H1 and is rendered by the Host; the body must
not repeat it. Every section title must equal the literal text of the heading
component it points at, so the table of contents and the body's H2s come from one
definition. A heading whose text is a data binding is rejected, because it could only
be compared with its table-of-contents entry after resolving the binding.
"""

from __future__ import annotations

from collections.abc import Iterator, Mapping
from copy import deepcopy
from typing import Any, Literal

from littlepress_foundation.contracts import SurfaceArtifact
from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator


REPORT_DOCUMENT_FORMAT_VERSION = "0"
REPORT_DOCUMENT_SCHEMA_ID = "https://littlepress.ai/schemas/report-document-v0.json"
# The heading role the Widget compiler emits for ``<ui-title role="title">``; the Web
# renderer draws it as an H2.
SECTION_HEADING_ROLE = "title"
# Schema bounds, not product limits: a report has as many sections and issues as its
# content needs (decided 2026-10-10: as few limits as possible). These only keep one
# title and one message finite for every reader of the schema.
MAX_REPORT_TITLE_CHARS = 200
# An issue's message, shown with the report.
MAX_MESSAGE_CHARS = 1_000

_SLUG = r"^[a-z0-9]+(?:-[a-z0-9]+)*$"
_ID = r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$"


class _ReportModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ReportDataStatus(_ReportModel):
    """Which input the numbers came from. It never records generation time."""

    input_id: str = Field(
        pattern=_ID, description="Identifies the one input every number came from."
    )


class ReportSource(_ReportModel):
    """A source the input really provided. Mock data says so."""

    id: str = Field(pattern=_SLUG)
    label: str = Field(min_length=1, max_length=200)
    mock: StrictBool = Field(description="True when the numbers from this source are made up.")

    @field_validator("label")
    @classmethod
    def label_has_text(cls, value: str) -> str:
        # Readers see the label next to the report; a blank one names nothing.
        if not value.strip():
            raise ValueError("a source label needs text")
        return value


class ReportIssue(_ReportModel):
    """One thing a reader must check before trusting the report.

    ``conflict``: the material contradicts itself, for example the Host's answer says profit
    rose while the data shows it fell. ``missing_context``: something the question needs is
    not in the material. ``message`` is written for the reader, in the report's language.
    The report found these in the material; an empty list does not mean every fact was
    checked.
    """

    kind: Literal["conflict", "missing_context"]
    message: str = Field(min_length=1, max_length=MAX_MESSAGE_CHARS)

    @field_validator("message")
    @classmethod
    def message_has_words(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("an issue message must not be blank.")
        return value


class ReportSectionTarget(_ReportModel):
    surface_id: str = Field(pattern=_ID)
    component_id: str = Field(pattern=_ID)


class ReportSection(_ReportModel):
    """One table-of-contents entry, pointing at the heading that opens the section."""

    id: str = Field(pattern=_SLUG, description="Stable within this document.")
    title: str = Field(
        min_length=1,
        max_length=160,
        description="Must equal the literal text of the target heading component.",
    )
    target: ReportSectionTarget


class ReportModelRun(_ReportModel):
    """Which model call wrote the body, so its records can be found again."""

    provider: str = Field(min_length=1, max_length=80)
    model: str = Field(min_length=1, max_length=160)
    prompt_version: str = Field(min_length=1, max_length=160)
    run_id: str = Field(pattern=_ID)


class ReportProvenance(_ReportModel):
    """How the body was written.

    ``hand_authored``: a person wrote the body markup. ``offline_compile``: an offline
    engine wrote it without a model. ``model``: a model wrote it and ``model_run`` names
    the call. A model result that a person then fixed is ``hand_authored``.
    """

    # ``model_run`` is a field name here, not a Pydantic method.
    model_config = ConfigDict(extra="forbid", protected_namespaces=())

    method: Literal["hand_authored", "offline_compile", "model"]
    compiler: str = Field(min_length=1, max_length=160)
    compiler_version: str = Field(min_length=1, max_length=160)
    model_run: ReportModelRun | None
    note: str | None = Field(max_length=1_000)

    @model_validator(mode="after")
    def model_run_only_for_model_output(self) -> "ReportProvenance":
        if self.method == "model" and self.model_run is None:
            raise ValueError("a model-written body needs model_run.")
        if self.method != "model" and self.model_run is not None:
            raise ValueError("model_run is only allowed when method is model.")
        return self


class ReportDocument(_ReportModel):
    """One saved report: metadata, table of contents and the validated body."""

    format_version: Literal["0"]
    report_id: str = Field(pattern=_ID)
    title: str = Field(
        min_length=1,
        max_length=MAX_REPORT_TITLE_CHARS,
        description="Rendered by the Host as the document H1; the body does not repeat it.",
    )
    question: str = Field(
        min_length=1,
        max_length=1_000,
        description="The question this report answers, in plain words.",
    )
    data: ReportDataStatus
    sources: list[ReportSource] = Field(
        default_factory=list,
        max_length=20,
        description="The sources the Host named. Empty when it named none; none is invented.",
    )
    issues: list[ReportIssue] = Field(
        default_factory=list,
        description=(
            "Conflicts and gaps the report found in the material, for the Host to show near "
            "the title or to hold the report back. Empty does not mean everything was checked."
        ),
    )
    sections: list[ReportSection] = Field(min_length=1)
    provenance: ReportProvenance
    body: SurfaceArtifact

    @field_validator("question")
    @classmethod
    def question_has_words(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("question must not be blank.")
        return value

    @model_validator(mode="after")
    def sections_match_body(self) -> "ReportDocument":
        _require_unique("source id", [source.id for source in self.sources])
        _require_unique("section id", [section.id for section in self.sections])
        _require_unique(
            "section target", [section.target.component_id for section in self.sections]
        )
        components = _components_by_id(self.body.messages)
        for text in _literal_texts(components.values()):
            if text.strip() == self.title.strip():
                raise ValueError("the body repeats the document title; the Host renders it.")
        order = {component_id: index for index, component_id in enumerate(_walk(components))}
        previous = -1
        for section in self.sections:
            target = section.target
            where = f"section {section.id!r}"
            if target.surface_id != self.body.surface_id:
                raise ValueError(f"{where} targets surface {target.surface_id!r}, not the body.")
            component = components.get(target.component_id)
            if component is None:
                raise ValueError(f"{where} targets missing component {target.component_id!r}.")
            if component.get("role") != SECTION_HEADING_ROLE:
                raise ValueError(f"{where} must target a heading with role {SECTION_HEADING_ROLE!r}.")
            heading = component.get("text")
            if not isinstance(heading, str):
                raise ValueError(f"{where} targets a heading whose text is not a literal.")
            if heading != section.title:
                raise ValueError(f"{where} title differs from its heading text {heading!r}.")
            position = order.get(target.component_id)
            if position is None:
                raise ValueError(f"{where} targets a component the body never shows.")
            if position <= previous:
                raise ValueError(f"{where} is out of the body's reading order.")
            previous = position
        return self


def _require_unique(label: str, values: list[str]) -> None:
    seen: set[str] = set()
    for value in values:
        if value in seen:
            raise ValueError(f"duplicate {label} {value!r}.")
        seen.add(value)


def _components_by_id(messages: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    components: dict[str, dict[str, Any]] = {}
    for message in messages:
        for operation in ("createSurface", "updateComponents"):
            body = message.get(operation)
            if not isinstance(body, dict):
                continue
            for component in body.get("components") or []:
                if isinstance(component, dict) and isinstance(component.get("id"), str):
                    components[component["id"]] = component
    return components


def _literal_texts(components: Any) -> Iterator[str]:
    for component in components:
        text = component.get("text")
        if isinstance(text, str):
            yield text


def _walk(components: dict[str, dict[str, Any]], root: str = "root") -> Iterator[str]:
    """Component ids in reading order, depth first from the root."""
    stack = [root]
    seen: set[str] = set()
    while stack:
        component_id = stack.pop()
        component = components.get(component_id)
        if component is None or component_id in seen:
            continue
        seen.add(component_id)
        yield component_id
        children: list[str] = []
        raw = component.get("children")
        if isinstance(raw, list):
            children.extend(child for child in raw if isinstance(child, str))
        elif isinstance(raw, dict) and isinstance(raw.get("componentId"), str):
            children.append(raw["componentId"])
        if isinstance(component.get("child"), str):
            children.append(component["child"])
        stack.extend(reversed(children))


def validate_report_document(payload: Mapping[str, Any] | str | bytes) -> ReportDocument:
    """Parse and check one saved report; raises ``pydantic.ValidationError`` when it is wrong."""
    if isinstance(payload, (str, bytes)):
        return ReportDocument.model_validate_json(payload)
    return ReportDocument.model_validate(dict(payload))


def report_document_schema() -> dict[str, Any]:
    schema = deepcopy(ReportDocument.model_json_schema())
    schema["$id"] = REPORT_DOCUMENT_SCHEMA_ID
    return schema


__all__ = [
    "MAX_MESSAGE_CHARS",
    "MAX_REPORT_TITLE_CHARS",
    "REPORT_DOCUMENT_FORMAT_VERSION",
    "REPORT_DOCUMENT_SCHEMA_ID",
    "ReportDataStatus",
    "ReportDocument",
    "ReportIssue",
    "ReportModelRun",
    "ReportProvenance",
    "ReportSection",
    "ReportSectionTarget",
    "ReportSource",
    "report_document_schema",
    "validate_report_document",
]
