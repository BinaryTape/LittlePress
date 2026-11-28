"""Generate one Flow Report: one model call, deterministic checks, one repair.

``create_report`` (report input design, section 5):

1. The request was already checked when it was parsed: material present, sizes within
   bounds. No call is made for a request that is not.
2. Asks the model once for one LPML element. The deterministic provider returns the
   offline answer instead (``offline.py``), with no call.
3. Reads the answer: one ``<ui-surface title="...">`` report (``markup.py``). Fixes
   structure mistakes that have one possible fix (``normalize.py``); checks the sections
   (``checks.py``); reads every value the components show from the request
   (``projection.py``, including the two calculations and the first-N cut); checks
   ranking claims and internal words (``narrative.py``); compiles with the Widget compiler
   under the Report's limits; wraps the body as a ``SurfaceArtifact`` and validates the
   ``ReportDocument``. The structure fixes made without a repair go to the run record's
   ``warnings``.
4. On the first failure it sends the error back to the model once. If the repair fails
   too, ``ReportGenerationError`` says which step and why, and carries the run record
   with both raw outputs.

A request that holds only a question gets its material from one model call first
(``knowledge.py``, the Playground path only); that call is the run's first call and is
counted in its usage and cost.

The result is a ``ReportOutput`` (the document, the chat answer, what was compiled, the
calculations and the run record).
"""

from __future__ import annotations

from collections.abc import Sequence
from copy import deepcopy
from dataclasses import dataclass
from hashlib import sha256
import json
from time import perf_counter
from typing import TYPE_CHECKING, Any, Literal
from uuid import uuid4
import xml.etree.ElementTree as ET

from pydantic import ValidationError

from littlepress_foundation.catalog import catalog_core_icon_names
from littlepress_generation.config import InferenceSettings
from littlepress_generation.diagnostics import DiagnosticEmitter
from littlepress_generation.harness.models import UsageRecord, sum_reasoning_tokens
from littlepress_generation.pricing import estimate_cost_usd
from littlepress_generation.providers.errors import TRUNCATION_REMEDIATION, ProviderOutputTruncated
from littlepress_generation.providers.model_client import (
    ProviderTextResult,
    TextGenerationClient,
    truncated_before_any_text,
)
from littlepress_generation.providers.registry import build_surface_authoring_client
from littlepress_generation.providers.run_calls import RunCancelled
from littlepress_generation.report.body import report_body_artifact
from littlepress_generation.report.document import (
    SECTION_HEADING_ROLE,
    ReportDocument,
    validate_report_document,
)
from littlepress_generation.widget.models import (
    WidgetChrome,
    WidgetCompileRequest,
    WidgetSurfaceOutput,
    WidgetSurfaceRequest,
)
from littlepress_generation.widget.compiler import (
    WidgetCompileLimits,
    widget_surface_id,
)
from littlepress_generation.widget.workflow import compile_widget_surface

from .answer import report_answer
from .checks import ReportCheckFailure, body_errors, data_errors, section_headings, strip_heading_ids
from .markup import (
    REPORT_ROOT,
    ReportMarkup,
    ReportMarkupError,
    extract_report_markup,
    parse_report_markup,
)
from .models import (
    MAX_BAR_ROWS,
    MAX_COMPARISON_ROWS,
    ReportCalculation,
    ReportCall,
    ReportIssue,
    ReportOutput,
    ReportRead,
    ReportRequest,
    ReportRunRecord,
)
from .narrative import narrative_errors
from .normalize import normalize_markup
from .offline import offline_answer
from .projection import CheckTable, project
from .prompts import (
    REPORT_PROMPT_VERSION,
    report_developer_prompt,
    report_prompt_sha256,
    report_repair_prompt,
    report_user_prompt,
    request_sources,
)

if TYPE_CHECKING:
    from .knowledge import KnowledgeMaterial


COMPILER_NAME = "compile_widget_surface"
# The body compiles with the Widget compiler under the Report's own limits; the surface
# stays a `chat_widget` surface, because the web renderer's styles key on that type.
# A report has no length limit (decided 2026-10-10): no node, byte or text budget. Its size
# is bounded by the model's output ceiling (``report_settings``). Each component keeps its
# own capacity (table and bar-chart rows), because that is how the component draws.
REPORT_COMPILE_LIMITS = WidgetCompileLimits(
    max_nodes=None,
    max_bytes=None,
    max_comparison_rows=MAX_COMPARISON_ROWS,
    max_bar_rows=MAX_BAR_ROWS,
    max_text_chars=None,
)


class ReportGenerationError(ValueError):
    """The answer still failed after one repair, or the offline answer failed.

    ``stage`` names the step (``knowledge``, ``parse``, ``body``, ``compile`` or ``document``)
    and ``run`` holds every raw output and the usage spent, for the run details.
    """

    def __init__(self, message: str, *, stage: str, run: ReportRunRecord) -> None:
        super().__init__(message)
        self.stage = stage
        self.run = run


@dataclass
class _Attempt:
    title: str
    lpml: str
    data: dict[str, Any]
    issues: list[ReportIssue]
    calculations: list[ReportCalculation]
    reads: list[ReportRead]
    document_fields: dict[str, Any]
    warnings: list[str]


class _StageFailure(ReportCheckFailure):
    def __init__(self, stage: str, message: str, *, lpml: str | None = None) -> None:
        super().__init__(f"{stage}: {message}")
        self.stage = stage
        self.lpml = lpml


# A report is several sections long and the model thinks before writing; the Widget
# ceilings (4,096 tokens on Gemini) cut reports off. Output is billed as used, so a higher
# ceiling only costs more when the model really writes more.
#
# Sized for about 10 pages (design section 10.10): 10 pages of visible text are about
# 5,000-8,000 tokens plus markup and thinking. Gemini and Luna wrote about 1,000 output
# tokens a page in the 2026-10-02 run, so 32,000 leaves room for thinking. DeepSeek's
# thinking grows with the input, not the pages: it spent up to 3,750 tokens a page and on
# a 3-page input often the whole 16,000 before writing a word, so it gets 48,000. Kimi and
# LM Studio keep 16,000: no run says they need more, and local models have small contexts.
# Every number is under the provider's own maximum, read on 2026-10-02:
# - gemini-3.8-flash: "Output token limit 65,536",
#   https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash
# - gpt-6-luna: "128,000 max output tokens",
#   https://developers.openai.com/api/docs/models/gpt-6-luna
# - gpt-5.6-terra (the Playground's OpenAI Report model): "128,000 max output tokens",
#   https://developers.openai.com/api/docs/models/gpt-5.6-terra
# - deepseek-flash: "MAX OUTPUT MAXIMUM: 384K",
#   https://api-docs.deepseek.com/quick_start/pricing
REPORT_MIN_OUTPUT_TOKENS = 48_000
REPORT_MIN_TIMEOUT_SECONDS = 600.0


def report_settings(settings: InferenceSettings) -> InferenceSettings:
    """Apply Report's optional overrides and allow enough time and tokens for long output."""
    return settings.model_copy(update={
        "model": settings.report_model or settings.model,
        "reasoning_effort": settings.report_reasoning_effort or settings.reasoning_effort,
        "max_output_tokens": max(settings.max_output_tokens, REPORT_MIN_OUTPUT_TOKENS),
        "timeout_seconds": max(settings.timeout_seconds, REPORT_MIN_TIMEOUT_SECONDS),
    })


def _elapsed_ms(started: float) -> int:
    return max(0, round((perf_counter() - started) * 1_000))


def _canonical(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def report_input_id(request: ReportRequest) -> str:
    """Names the one input every number came from: a hash of the whole request."""
    digest = sha256(_canonical(request.model_dump(mode="json")).encode("utf-8")).hexdigest()
    return f"report-input.{digest[:16]}"


def report_surface_id(request: ReportRequest, title: str) -> str:
    """The body's surface id: fixed by the input and the title alone.

    The title is known as soon as a stream has the root's start tag, and the data model only
    grows as sections arrive, so every partial and the final body share this id and a
    renderer never remounts a section already on screen (generation output design 5.2).
    """
    return widget_surface_id(_surface_request(request, title, {"input": report_input_id(request)}))


def _surface_request(request: ReportRequest, title: str, data: dict[str, Any]) -> WidgetSurfaceRequest:
    # ReportRequest already validated its materials. These are projected views,
    # so Widget's original-input budget must not be applied a second time.
    surface = WidgetSurfaceRequest.model_construct(
        question=f"Flow Report: {title}"[:1_000],
        data=data,
        footprint="wide",
        locale=request.locale,
        chrome=WidgetChrome(frame="none"),
    )
    surface._report_projection = True
    return surface


def _configured_model(settings: InferenceSettings) -> str:
    return settings.model or "report-offline-v0"


def read_answer(raw_text: str, request: ReportRequest) -> tuple[ReportMarkup, list[str]]:
    """The model's text as a parsed report, and the fixes made."""
    try:
        markup = extract_report_markup(raw_text)
    except ReportMarkupError as error:
        raise _StageFailure("parse", str(error)) from error
    markup, notes = normalize_markup(markup, request.data)
    try:
        return parse_report_markup(markup), notes
    except ReportMarkupError as error:
        raise _StageFailure("parse", str(error)) from error


def compile_report_body(
    request: ReportRequest,
    title: str,
    data: dict[str, Any],
    cleaned: str,
    settings: InferenceSettings,
    icon_names: tuple[str, ...],
    *,
    report_id: str,
    sections: list[tuple[str, str]],
    issues: list[ReportIssue],
    nodes_before: int = 0,
) -> tuple[WidgetSurfaceOutput, dict[str, Any]]:
    """Compile checked body markup and assemble every document field except provenance.

    ``sections`` are the (id, title) of the sections the markup holds, in order: all of them
    for a finished answer, or one newly finished section of a stream (``prepare_section``),
    compiled with ``nodes_before`` so its components get the ids the whole body gives them.
    """
    try:
        compiled = compile_widget_surface(
            WidgetCompileRequest(request=_surface_request(request, title, data), widget_lpml=cleaned),
            settings,
            allowed_icon_names=icon_names,
            limits=REPORT_COMPILE_LIMITS,
            project_data=False,
            surface_id=report_surface_id(request, title),
            nodes_before=nodes_before,
        )
    except (ET.ParseError, ValidationError, ValueError) as error:
        raise _StageFailure("compile", str(error)) from error
    try:
        artifact = report_body_artifact(compiled, report_id=report_id)
    except ValueError as error:
        raise _StageFailure("compile", str(error)) from error
    components = [
        component
        for message in artifact.messages
        for operation in ("createSurface", "updateComponents")
        if isinstance(message.get(operation), dict)
        for component in message[operation].get("components") or []
    ]
    headings = [item for item in components if item.get("role") == SECTION_HEADING_ROLE]
    if [item.get("text") for item in headings] != [section_title for _id, section_title in sections]:
        raise _StageFailure("compile", "the compiled section headings do not match the sections written.")
    fields: dict[str, Any] = {
        "format_version": "0",
        "report_id": report_id,
        "title": title,
        "question": request.question,
        "data": {"input_id": report_input_id(request)},
        "sources": request_sources(request),
        "issues": [issue.model_dump(mode="json") for issue in issues],
        "sections": [
            {
                "id": section_id,
                "title": section_title,
                "target": {"surface_id": artifact.surface_id, "component_id": heading["id"]},
            }
            for (section_id, section_title), heading in zip(sections, headings, strict=True)
        ],
        "body": artifact.model_dump(mode="json"),
    }
    return compiled, fields


@dataclass
class PreparedBody:
    """A report body, or one newly finished section of a stream, ready to compile.

    ``tables`` are what it compares, for the ranking check of a stream's later sections.
    """

    lpml: str
    data: dict[str, Any]
    calculations: list[ReportCalculation]
    reads: list[ReportRead]
    sections: list[tuple[str, str]]
    tables: list[CheckTable]


def prepare_body(
    markup: ReportMarkup,
    request: ReportRequest,
    *,
    offline: bool = False,
    first_index: int = 1,
    tables: Sequence[CheckTable] = (),
) -> PreparedBody:
    """Check a report's sections, read its data and check its words; return what compiles.

    ``sections`` holds the (id, title) of each section. Raises ``_StageFailure`` with every
    error at its stage. ``offline``: the answer is the no-model template, whose column and
    item names are the data's own keys made readable (it cannot translate them), so the
    internal-word check skips those names; its note tells the reader no model wrote it.
    ``first_index`` and ``tables`` serve a stream that checks one finished section at a
    time (``prepare_section``): the section's place in the body, and what the earlier
    sections compare.
    """
    # Every rule the answer breaks goes back at once, so one repair can fix them all: a
    # structure error does not stop the values from being read and checked.
    errors = body_errors(markup, first_index=first_index)
    sections = section_headings(markup.root)
    projection = project(markup.root, request, markup.title, first_index=first_index)
    errors += projection.errors
    errors += data_errors(projection.root, projection.data)
    errors += narrative_errors(
        projection.root,
        markup.title,
        [section_id for section_id, _title in sections],
        request,
        [*tables, *projection.tables],
        issues=[issue.message for issue in markup.issues],
        labels=() if offline else projection.labels,
    )
    if errors:
        raise _StageFailure("body", "\n".join(dict.fromkeys(errors)))
    strip_heading_ids(projection.root)
    return PreparedBody(
        lpml=ET.tostring(projection.root, encoding="unicode"),
        data=projection.data,
        calculations=projection.calculations,
        reads=projection.reads,
        sections=sections,
        tables=projection.tables,
    )


def prepare_section(
    title: str,
    section: ET.Element,
    index: int,
    request: ReportRequest,
    *,
    tables: Sequence[CheckTable] = (),
    offline: bool = False,
) -> PreparedBody:
    """``prepare_body`` for one newly finished section of a stream, numbered as the body
    numbers it (``index``, from 1), so its checks and view ids are the whole body's and only
    the first section must hold the ui-text the chat answer is read from. ``section`` is not
    changed. Whether its id and title differ from the earlier sections' is the caller's to
    check, as each is added.
    """
    alone = ET.Element(REPORT_ROOT)
    alone.append(deepcopy(section))
    return prepare_body(
        ReportMarkup(title=title, issues=[], root=alone), request, offline=offline, first_index=index, tables=tables
    )


def _attempt(
    request: ReportRequest,
    raw_text: str,
    settings: InferenceSettings,
    icon_names: tuple[str, ...],
    *,
    offline: bool = False,
    attempt_number: int = 1,
    diagnostic_emit: DiagnosticEmitter | None = None,
) -> _Attempt:
    parsed, notes = read_answer(raw_text, request)
    body = prepare_body(parsed, request, offline=offline)
    report_id = "report." + sha256(
        _canonical({"input": report_input_id(request), "title": parsed.title, "lpml": body.lpml}).encode()
    ).hexdigest()[:16]
    try:
        compiled, fields = compile_report_body(
            request,
            parsed.title,
            body.data,
            body.lpml,
            settings,
            icon_names,
            report_id=report_id,
            sections=body.sections,
            issues=parsed.issues,
        )
    except _StageFailure as failure:
        failure.lpml = body.lpml
        raise
    if diagnostic_emit is not None:
        diagnostic_emit(
            stage="report.body_compile",
            attempt=attempt_number,
            outcome="success",
            lpml=body.lpml,
            validation=compiled.validation_report.model_dump(mode="json"),
            qa=compiled.qa_report.model_dump(mode="json"),
            publish_policy=compiled.publish_policy.model_dump(mode="json"),
            timings_ms=compiled.timings_ms,
        )
    # Validate the document now, with a stand-in provenance, so a document rule the body
    # breaks goes back to the model as repair input instead of failing after the repair
    # decision. The real provenance is filled in once the run record exists.
    try:
        validate_report_document(
            {
                **fields,
                "provenance": {
                    "method": "offline_compile",
                    "compiler": COMPILER_NAME,
                    "compiler_version": settings.workflow_version,
                    "model_run": None,
                    "note": None,
                },
            }
        )
    except ValidationError as error:
        raise _StageFailure("document", str(error), lpml=body.lpml) from error
    return _Attempt(
        title=parsed.title,
        lpml=body.lpml,
        data=body.data,
        issues=parsed.issues,
        calculations=body.calculations,
        reads=body.reads,
        document_fields=fields,
        warnings=notes,
    )


def _document(
    attempt: _Attempt,
    run: ReportRunRecord,
    settings: InferenceSettings,
) -> ReportDocument:
    method: Literal["offline_compile", "model"] = run.method
    provenance: dict[str, Any] = {
        "method": method,
        "compiler": COMPILER_NAME,
        "compiler_version": settings.workflow_version,
        "model_run": None,
        "note": run.offline_note
        if method == "offline_compile"
        else f"Repairs: {run.repair_count}. Run details are kept apart from this document.",
    }
    if method == "model":
        provenance["model_run"] = {
            "provider": run.provider,
            "model": run.model,
            "prompt_version": run.prompt_version,
            "run_id": run.run_id,
        }
    try:
        return validate_report_document({**attempt.document_fields, "provenance": provenance})
    except ValidationError as error:
        raise _StageFailure("document", str(error)) from error


def _combined_usage(calls: list[ReportCall], provider: str, model: str) -> UsageRecord:
    return UsageRecord(
        provider=provider,
        model=model,
        input_tokens=sum(call.usage.input_tokens for call in calls),
        cached_input_tokens=sum(call.usage.cached_input_tokens for call in calls),
        cache_write_input_tokens=sum(call.usage.cache_write_input_tokens for call in calls),
        output_tokens=sum(call.usage.output_tokens for call in calls),
        reasoning_tokens=sum_reasoning_tokens(call.usage for call in calls),
        estimated_cost_usd=sum(call.usage.estimated_cost_usd for call in calls),
    )


def _call_cost(call: ReportCall, model: str) -> float:
    """The provider's own estimate, or pricing.py's when the provider left it at 0."""
    usage = call.usage
    if usage.estimated_cost_usd:
        return usage.estimated_cost_usd
    return estimate_cost_usd(
        usage.model if usage.model != "stub" else model,
        input_tokens=usage.input_tokens,
        output_tokens=usage.output_tokens,
        cached_input_tokens=usage.cached_input_tokens,
        cache_write_input_tokens=usage.cache_write_input_tokens,
    )


def _cut_off(result: ProviderTextResult, failure: _StageFailure) -> ProviderOutputTruncated:
    """The error for an answer that stopped at the output ceiling and so failed a check.

    The run fails as the provider's limit (``output_limit_reached``), not as a bad answer:
    what to change is the material or the ceiling, not the data.
    """
    return ProviderOutputTruncated(
        f"The model hit its output token ceiling ({result.run.usage.output_tokens} output tokens) "
        f"before finishing the report, and the answer failed at {failure.stage}. "
        f"{TRUNCATION_REMEDIATION}",
        usage=result.run.usage,
    )


def create_report(
    request: ReportRequest,
    settings: InferenceSettings | None = None,
    *,
    client: TextGenerationClient | None = None,
    first_response: ProviderTextResult | None = None,
    first_response_ms: int = 0,
    diagnostic_emit: DiagnosticEmitter | None = None,
    first_diagnostic_started: bool = False,
    knowledge: KnowledgeMaterial | None = None,
) -> ReportOutput:
    """Generate, check and assemble one report from the supplied material.

    ``client`` replaces the provider the settings name, for tests and for a harness that
    counts every call; with the deterministic provider and no client, no call is made.
    ``first_response`` hands over an answer a streaming caller already received (it took
    ``first_response_ms``), so the model is not asked twice; a repair still goes to the
    client. ``knowledge`` is the material the model supplied for a request with only a
    question (``knowledge.answer_from_knowledge``); ``request`` is then its ``request``, and
    its call is the run's first call.
    """
    settings = report_settings(settings or InferenceSettings())
    total_started = perf_counter()
    icon_names = tuple(catalog_core_icon_names())
    prompt_hash = report_prompt_sha256()
    prompt_version = f"{REPORT_PROMPT_VERSION}+sha256:{prompt_hash[:12]}"
    offline = settings.provider == "deterministic" and client is None and first_response is None
    calls: list[ReportCall] = [knowledge.call] if knowledge is not None else []
    repair_error: str | None = None
    offline_note: str | None = None
    configured_model = _configured_model(settings)
    # An offline run is fully determined by its input; a model run is one event.
    run_id = (
        f"offline.{report_input_id(request).rsplit('.', 1)[-1]}"
        if offline
        else f"run.{uuid4().hex[:16]}"
    )

    def record(stage_ms: dict[str, int]) -> ReportRunRecord:
        # The provider reports the model it really called; fall back to the settings.
        reported = next((c.usage for c in calls if c.usage.model not in {"", "stub"}), None)
        provider = reported.provider if reported else settings.provider
        model = reported.model if reported else configured_model
        usage = _combined_usage(calls, provider, model)
        return ReportRunRecord(
            run_id=run_id,
            method="offline_compile" if offline else "model",
            provider=provider,
            model=model,
            prompt_version=prompt_version,
            prompt_sha256=prompt_hash,
            repair_count=1 if repair_error is not None else 0,
            repair_error=repair_error,
            calls=list(calls),
            usage=usage,
            cost_usd=sum(_call_cost(call, model) for call in calls),
            timings_ms={**stage_ms, "total": _elapsed_ms(total_started)},
            offline_note=offline_note,
            material_source=knowledge.source if knowledge is not None else "request",
        )

    def call(kind: Literal["first", "repair"], user_prompt: str) -> ProviderTextResult:
        assert client_ is not None
        started = perf_counter()
        try:
            result = client_.generate_text(report_developer_prompt(), user_prompt)
        except RunCancelled:
            if diagnostic_emit is not None:
                diagnostic_emit(
                    stage="report.authoring",
                    attempt=1 if kind == "first" else 2,
                    outcome="cancelled",
                    elapsed_ms=_elapsed_ms(started),
                    error_code="cancelled",
                )
            raise
        except Exception:
            if diagnostic_emit is not None:
                diagnostic_emit(
                    stage="report.authoring",
                    attempt=1 if kind == "first" else 2,
                    outcome="failed",
                    elapsed_ms=_elapsed_ms(started),
                    error_code="provider_error",
                )
            raise
        calls.append(
            ReportCall(
                kind=kind,
                raw_text=result.text,
                usage=result.run.usage,
                elapsed_ms=_elapsed_ms(started),
            )
        )
        return result

    timings: dict[str, int] = {}
    if knowledge is not None:
        timings["knowledge_call"] = knowledge.call.elapsed_ms
    client_: TextGenerationClient | None = None
    attempt: _Attempt
    if offline:
        if diagnostic_emit is not None:
            diagnostic_emit(stage="report.authoring", attempt=1, outcome="started")
        started = perf_counter()
        raw_text, offline_note = offline_answer(request)
        try:
            attempt = _attempt(
                request,
                raw_text,
                settings,
                icon_names,
                offline=True,
                attempt_number=1,
                diagnostic_emit=diagnostic_emit,
            )
        except _StageFailure as failure:
            failed_run = record({"checks_and_compile": _elapsed_ms(started)})
            if diagnostic_emit is not None:
                diagnostic_emit(
                    stage="report.authoring",
                    attempt=1,
                    outcome="failed",
                    elapsed_ms=_elapsed_ms(started),
                    raw_text=raw_text,
                    lpml=failure.lpml,
                    auxiliary_run_id=failed_run.run_id,
                    check_error=str(failure),
                    error_code="validation_error",
                )
            # The offline answer is ours; failing it is a bug, not something to repair.
            raise ReportGenerationError(
                f"The offline answer failed at {failure.stage}: {failure}",
                stage=failure.stage,
                run=failed_run,
            ) from failure
        timings["checks_and_compile"] = _elapsed_ms(started)
        if diagnostic_emit is not None:
            diagnostic_emit(
                stage="report.authoring",
                attempt=1,
                outcome="success",
                elapsed_ms=timings["checks_and_compile"],
                raw_text=raw_text,
                lpml=attempt.lpml,
            )
    else:
        client_ = client or build_surface_authoring_client(settings)
        if diagnostic_emit is not None and not first_diagnostic_started:
            diagnostic_emit(stage="report.authoring", attempt=1, outcome="started")
        if first_response is None:
            started = perf_counter()
            first = call("first", report_user_prompt(request, icon_names))
            timings["first_call"] = _elapsed_ms(started)
        else:
            # A stream that spent the whole ceiling before any text: a repair would hit the
            # same ceiling and bill a second call, so fail now, carrying the billed usage.
            truncated = truncated_before_any_text(first_response)
            if truncated is not None:
                raise truncated
            first = first_response
            calls.append(
                ReportCall(
                    kind="first",
                    raw_text=first_response.text,
                    usage=first_response.run.usage,
                    elapsed_ms=first_response_ms,
                )
            )
            timings["first_call"] = first_response_ms
        raw_text = first.text
        started = perf_counter()
        try:
            attempt = _attempt(
                request,
                raw_text,
                settings,
                icon_names,
                attempt_number=1,
                diagnostic_emit=diagnostic_emit,
            )
        except _StageFailure as first_failure:
            if diagnostic_emit is not None:
                diagnostic_emit(
                    stage="report.authoring",
                    attempt=1,
                    outcome="failed",
                    elapsed_ms=_elapsed_ms(started),
                    raw_text=raw_text,
                    lpml=first_failure.lpml,
                    check_error=str(first_failure),
                    error_code="validation_error",
                )
            if first.run.output_truncated:
                # Cut off at the output ceiling: a repair would write as much again, hit the
                # same ceiling and bill a second call.
                raise _cut_off(first, first_failure) from first_failure
            repair_error = str(first_failure)
            if diagnostic_emit is not None:
                diagnostic_emit(stage="report.authoring", attempt=2, outcome="started")
            started = perf_counter()
            repaired = call(
                "repair", report_repair_prompt(request, icon_names, raw_text, repair_error)
            )
            raw_text = repaired.text
            timings["repair_call"] = _elapsed_ms(started)
            started = perf_counter()
            try:
                attempt = _attempt(
                    request,
                    raw_text,
                    settings,
                    icon_names,
                    attempt_number=2,
                    diagnostic_emit=diagnostic_emit,
                )
            except _StageFailure as failure:
                timings["checks_and_compile"] = _elapsed_ms(started)
                failed_run = record(timings)
                if diagnostic_emit is not None:
                    diagnostic_emit(
                        stage="report.authoring",
                        attempt=2,
                        outcome="failed",
                        elapsed_ms=timings["checks_and_compile"],
                        raw_text=raw_text,
                        lpml=failure.lpml,
                        auxiliary_run_id=failed_run.run_id,
                        check_error=str(failure),
                        error_code="validation_error",
                    )
                if repaired.run.output_truncated:
                    raise _cut_off(repaired, failure) from failure
                raise ReportGenerationError(
                    f"The report still failed after one repair, at {failure.stage}: {failure}",
                    stage=failure.stage,
                    run=failed_run,
                ) from failure
        timings["checks_and_compile"] = _elapsed_ms(started)
        if diagnostic_emit is not None:
            diagnostic_emit(
                stage="report.authoring",
                attempt=1 if repair_error is None else 2,
                outcome="success",
                elapsed_ms=timings["checks_and_compile"],
                raw_text=raw_text,
                lpml=attempt.lpml,
            )

    run = record(timings)
    try:
        document = _document(attempt, run, settings)
    except _StageFailure as failure:
        if diagnostic_emit is not None:
            diagnostic_emit(
                stage="report.result",
                attempt=1 + run.repair_count,
                outcome="failed",
                lpml=attempt.lpml,
                timings_ms=dict(run.timings_ms),
                auxiliary_run_id=run.run_id,
                check_error=str(failure),
                error_code="validation_error",
            )
        raise ReportGenerationError(str(failure), stage=failure.stage, run=run) from failure
    run.warnings = attempt.warnings
    if diagnostic_emit is not None:
        diagnostic_emit(
            stage="report.result",
            attempt=1 + run.repair_count,
            outcome="success",
            lpml=attempt.lpml,
            timings_ms=dict(run.timings_ms),
            auxiliary_run_id=run.run_id,
        )
    return ReportOutput(
        document=document,
        answer=report_answer(document),
        lpml=attempt.lpml,
        data=attempt.data,
        calculations=attempt.calculations,
        reads=attempt.reads,
        run=run,
    )


__all__ = [
    "COMPILER_NAME",
    "REPORT_COMPILE_LIMITS",
    "REPORT_MIN_OUTPUT_TOKENS",
    "REPORT_MIN_TIMEOUT_SECONDS",
    "report_settings",
    "ReportGenerationError",
    "compile_report_body",
    "create_report",
    "PreparedBody",
    "prepare_body",
    "prepare_section",
    "read_answer",
    "report_input_id",
    "report_surface_id",
]
