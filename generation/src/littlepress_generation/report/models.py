"""What a Flow Report generation takes in and what comes out.

A report answers one question. The Host hands over the question, the answer its own agent
may already have written (``answer``, possibly unfinished), the data its tools returned in
whatever shape they returned it (``data``) and how it wants the report written
(``instructions``). LittlePress never asks the Host to reshape the data into tables
(report input design, sections 3.2-3.3).

The model writes one LPML document. Components never carry a number the model typed:
they point at a place in ``data`` with a JSON Pointer, the way a Widget binding does, and
LittlePress reads the value there, or works out one of two calculations from two such places
(``difference`` and ``change_rate``, design section 4.1). ``projection.py`` turns those
pointers into the component data the body binds.
"""

from __future__ import annotations

from math import isfinite
from typing import Any, ClassVar, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator
from pydantic_core import PydanticCustomError

from littlepress_foundation.catalog import catalog_data_shapes
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.run_calls import CallKind
from littlepress_generation.report.document import ReportDocument, ReportIssue
from littlepress_generation.core.question_material import has_material

# Component capacities, from the Foundation catalog: ComparisonTable 1-10 columns x 1-50 rows,
# MetricStrip 1-12 items, a bar chart up to 20 categories (design section 10.11). They are
# what one component can show, never how much data the Host may send: a longer list is
# filtered, sorted and cut to its first N rows when the report shows part of it.
MAX_COMPARISON_ROWS = 50
MAX_COMPARISON_COLUMNS = 10
MAX_COMPARISON_SOURCES = 10
# The catalog's own bound on a column unit, so the body checks find it with the other errors.
MAX_COLUMN_UNIT_CHARS: int = catalog_data_shapes("ComparisonTable_Default")["columns"]["items"]["properties"]["unit"]["maxLength"]
MAX_METRIC_ITEMS = 12
MAX_BAR_ROWS = 20

# The request sets as few limits as it can (decided 2026-10-10): `data` and `answer` have
# no size limit, `instructions` stays short. A number too large for a renderer is checked
# only where a component shows it (projection.py), so an id nobody shows never refuses a
# request. The depth is not a product limit: Pydantic's serializer stops at about 254
# levels (measured 2026-10-10), so deeper data would fail later inside LittlePress; this
# leaves room for the models that carry a request and names the place instead.
MAX_INSTRUCTIONS_CHARS = 10_000
MAX_DATA_DEPTH = 200
MAX_SOURCES = 20
_SLUG = r"^[a-z0-9]+(?:-[a-z0-9]+)*$"
MISSING_MATERIAL_MESSAGE = (
    "missing_material: provide answer or data; a question alone is not enough to write a report from."
)


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ReportRequestSource(_Model):
    id: str = Field(pattern=_SLUG)
    label: str = Field(min_length=1, max_length=200)
    # A JSON true or false only: "yes" or 1 would be a guess about whether numbers are made up.
    mock: StrictBool = Field(description="True when the numbers from this source are made up.")

    @field_validator("label")
    @classmethod
    def label_has_text(cls, value: str) -> str:
        # The report lists the label; the document refuses a blank one, so the request does too.
        if not value.strip():
            raise ValueError("a source label needs text")
        return value


def _data_errors(data: Any) -> list[str]:
    """Values JSON cannot carry (a number that is not finite) and nesting past
    ``MAX_DATA_DEPTH``, with their place in ``data``.

    A loop, not recursion, so it reads data deeper than the limit it checks.
    """
    errors: list[str] = []
    # (value, its place, how many objects and arrays hold it)
    pending: list[tuple[Any, str, int]] = [(data, "", 0)]
    while pending and len(errors) < 5:
        value, path, depth = pending.pop()
        if isinstance(value, float):
            if not isfinite(value):
                errors.append(f"{path or '/'} in data is not a finite number.")
        elif isinstance(value, (dict, list)):
            if depth == MAX_DATA_DEPTH:
                errors.append(f"{path or '/'} in data nests deeper than {MAX_DATA_DEPTH} levels.")
            elif isinstance(value, dict):
                for key, item in reversed(list(value.items())):
                    place = f"{path}/{str(key).replace('~', '~0').replace('/', '~1')}"
                    pending.append((item, place, depth + 1))
            else:
                pending.extend(
                    (item, f"{path}/{index}", depth + 1) for index, item in reversed(list(enumerate(value)))
                )
        elif not (value is None or isinstance(value, (bool, int, str))):
            errors.append(f"{path or '/'} in data is not a JSON value.")
    return errors


class ReportRequest(_Model):
    """One question and the material that answers it (report input design, section 3.2).

    ``answer`` and ``data`` are material: at least one of them must carry something.
    ``instructions`` is how to write the report (reader, order, length); it never counts as
    material and never authorizes a fact. ``locale`` is typed because the words for a
    missing value and the number format depend on it; when ``instructions`` asks for
    another language, ``locale`` wins.
    """

    #: Whether a request with only a question is refused when it is parsed. The run shell's
    #: body (``littlepress_generation.ReportGenerationRequest``) leaves the rule to the
    #: route that receives it: Cloud refuses such a request on the partner API and lets one
    #: through only on the Playground path, where the model supplies the material
    #: (``knowledge.py``).
    material_required: ClassVar[bool] = True

    question: str = Field(
        min_length=1,
        max_length=1_000,
        description="The user's question or the report's goal, in plain words.",
    )
    locale: str = Field(min_length=2, max_length=32, description="The language the report is written in.")
    answer: str | None = Field(
        default=None,
        description=(
            "The answer the Host's agent already wrote, possibly unfinished. The report keeps "
            "its judgements and their qualifiers and completes what is missing from the data."
        ),
    )
    data: Any = Field(
        default=None,
        description=(
            "The data the Host's tools returned, in any JSON shape. Charts, tables and metrics read "
            "their numbers from it by JSON Pointer; sentences are the model's."
        ),
    )
    instructions: str | None = Field(
        default=None,
        max_length=MAX_INSTRUCTIONS_CHARS,
        description="How to write the report: reader, emphasis, order, length.",
    )
    sources: list[ReportRequestSource] = Field(
        default_factory=list,
        max_length=MAX_SOURCES,
        description="The sources to name with the report. None given means none is shown.",
    )

    @field_validator("question")
    @classmethod
    def question_has_words(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("question must not be blank.")
        return value

    @field_validator("answer", "instructions")
    @classmethod
    def blank_is_absent(cls, value: str | None) -> str | None:
        return value if value is not None and value.strip() else None

    @field_validator("data")
    @classmethod
    def data_is_json(cls, value: Any) -> Any:
        errors = _data_errors(value)
        if errors:
            message = " ".join(errors)
            # The error type is the partner contract's `details[].code`, so Cloud can name
            # the rule without reading the sentence.
            if any("nests deeper than" in error for error in errors):
                raise PydanticCustomError("data_too_deep", message)
            raise ValueError(message)
        return value

    def question_only(self) -> bool:
        """Neither ``answer`` nor ``data`` carries anything: there is only a question."""
        return self.answer is None and not has_material(self.data)

    @model_validator(mode="after")
    def carries_material(self) -> "ReportRequest":
        if self.material_required and self.question_only():
            raise PydanticCustomError("missing_material", MISSING_MATERIAL_MESSAGE)
        ids = [source.id for source in self.sources]
        if len(ids) != len(set(ids)):
            raise ValueError("source ids must be unique.")
        return self


# --- What comes out -------------------------------------------------------------------


class ReportCall(BaseModel):
    """One provider call: the first attempt, the repair, or, for a request with only a
    question, the answer the model gave from its own knowledge before the report
    (``knowledge``)."""

    kind: CallKind
    raw_text: str
    usage: UsageRecord
    elapsed_ms: int = Field(ge=0)


class ReportRunRecord(BaseModel):
    """Everything about how one report was produced, kept apart from the saved document.

    The document names this run by ``run_id``; raw output, usage and timings live here so
    the Playground run details and the benchmark harness can show them.
    """

    run_id: str
    method: Literal["offline_compile", "model"]
    provider: str
    model: str
    prompt_version: str
    prompt_sha256: str
    repair_count: int = Field(ge=0, le=1)
    repair_error: str | None = None
    calls: list[ReportCall] = Field(default_factory=list)
    usage: UsageRecord = Field(default_factory=UsageRecord)
    cost_usd: float = 0.0
    timings_ms: dict[str, int] = Field(default_factory=dict)
    offline_note: str | None = None
    material_source: Literal["request", "model_knowledge", "sample_data"] | None = Field(
        default="request",
        description=(
            "Where the report's material came from: the request's own answer and data, or, for a "
            "request with only a question, the model's answer from its own knowledge or the "
            "illustrative sample data it wrote (knowledge.py). None when that answer could not "
            "be used, so there was no material."
        ),
    )
    warnings: list[str] = Field(
        default_factory=list,
        description=(
            "Markup structure LittlePress fixed without a repair (a bare '&', an extra "
            "wrapping column). A person checks them."
        ),
    )


class ReportCalculation(BaseModel):
    """One value LittlePress worked out: which two places it read and what it got.

    ``result`` is the exact outcome (a change rate as a ratio, 0.105, never 10.5), or null
    when it could not be worked out (``unavailable`` says why); ``shown`` is what the reader
    sees. Kept with the output, never in the body.
    """

    shown_at: str = Field(
        description=(
            "Where the reader sees it: a JSON Pointer into the output's data, the body's data model "
            "(/views/s1_1/rows/0/cells/1/value)."
        )
    )
    operation: Literal["difference", "change_rate"]
    current_path: str = Field(description="The value compared: a JSON Pointer into the request's data (/this_week/sales).")
    baseline_path: str = Field(
        description="The value it is compared with: a JSON Pointer into the request's data (/last_week/sales)."
    )
    current: float | int | None
    baseline: float | int | None
    result: float | None
    shown: str
    unavailable: str | None = None


class ReportRead(BaseModel):
    """One value a component shows and the place in the request it was read from."""

    shown_at: str = Field(
        description=(
            "Where the reader sees it: a JSON Pointer into the output's data, the body's data model "
            "(/views/s1_1/rows/0/cells/0/value)."
        )
    )
    path: str = Field(description="Where it was read: a JSON Pointer into the request's data (/0/result/total).")


class ReportOutput(BaseModel):
    document: ReportDocument
    answer: str = Field(
        min_length=1,
        description=(
            "Plain text for a chat bubble: the first paragraph of the first section's "
            "narrative text, taken whole from the document by report_answer(), so it always "
            "says what the report says. No extra model call, and never the Host's own "
            "answer handed back unchanged."
        ),
    )
    lpml: str = Field(description="The body markup as compiled, after the data was read.")
    data: dict[str, Any] = Field(
        description="The body's data model: the report title and the values the components show (/views)."
    )
    calculations: list[ReportCalculation] = Field(default_factory=list)
    reads: list[ReportRead] = Field(
        default_factory=list,
        description=(
            "Every value the body shows that was read as it is, with its place in the request. "
            "Kept with the output for checks and benchmarks, never in the document."
        ),
    )
    run: ReportRunRecord


REPORT_REQUEST_SCHEMA_ID = "https://littlepress.ai/schemas/report-request-v0.json"


def report_request_schema() -> dict[str, Any]:
    schema = ReportRequest.model_json_schema()
    schema["$id"] = REPORT_REQUEST_SCHEMA_ID
    return schema


__all__ = [
    "MAX_BAR_ROWS",
    "MAX_COMPARISON_COLUMNS",
    "MAX_COMPARISON_ROWS",
    "MAX_COLUMN_UNIT_CHARS",
    "MAX_DATA_DEPTH",
    "MAX_INSTRUCTIONS_CHARS",
    "MAX_METRIC_ITEMS",
    "MAX_SOURCES",
    "MISSING_MATERIAL_MESSAGE",
    "REPORT_REQUEST_SCHEMA_ID",
    "ReportCalculation",
    "ReportCall",
    "ReportIssue",
    "ReportOutput",
    "ReportRead",
    "ReportRequest",
    "ReportRequestSource",
    "ReportRunRecord",
    "has_material",
    "report_request_schema",
]
