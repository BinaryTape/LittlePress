"""Report client for LittlePress Cloud and self-hosted installs (``/v1/report-generations``).

You hand over a question, the answer your agent may already have written, and the data your
tools returned; you get back one of two outcomes:

- ``ReportReady``: the report (a ``ReportDocument`` as JSON: title, table of contents,
  ``issues`` and the compiled body) and ``answer``, a paragraph for a chat bubble.
- ``ReportFailed``: the run failed or was cancelled; ``error`` says why and whether a new
  attempt may succeed (``retryable``).

The run shell (create with ``Prefer: respond-async``, follow ``event_url``, resume after an
early close, cancel on early stop) is the same as ``CloudGenerator``'s.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Mapping
from dataclasses import dataclass
from typing import Any, Literal, TypeAlias

from pydantic import BaseModel, ConfigDict, Field, model_validator

from littlepress_foundation.contracts import (
    CONTRACT_VERSION,
    GenerationError,
    GenerationEvent,
    UsageSummary,
)

from .cloud import (
    DEFAULT_MAX_RECONNECTS,
    CloudProtocolError,
    Engine,
    HttpTransport,
    ModelCatalog,
    _CloudRuns,
)

DEFAULT_REPORT_PATH = "/v1/report-generations"
_TERMINAL = frozenset({"completed", "failed", "cancelled"})


# The run shell's ids follow Foundation's pattern; read it from the public model so the two
# can never drift.
_ID_PATTERN: str = GenerationEvent.model_json_schema()["properties"]["request_id"]["pattern"]


class ReportSource(BaseModel):
    """A source to name with the report. ``mock`` says whether its numbers are made up."""

    model_config = ConfigDict(extra="forbid")

    id: str
    label: str
    mock: bool


class ReportGenerationRequest(BaseModel):
    """The body of ``POST /v1/report-generations``.

    ``request_id`` names one attempt and is also sent as the ``Idempotency-Key``: sending it
    again returns that run, even one that failed. Generate again with a new one.

    ``model`` is an optional id from ``CloudReportClient.list_models()``. Leave it unset to
    use the deployment's Report default.

    ``answer`` and ``data`` are the material, and at least one must carry something. ``data``
    is any JSON; the recommended shape is one entry per tool call,
    ``[{"tool": name, "arguments": {...}, "result": ...}]``, because the time range and
    currency usually sit in the arguments. ``instructions`` says how to write the report
    (reader, emphasis, order, length) and never counts as material. This model checks only
    the shape; Cloud checks the rules (``missing_material``, ``data_too_deep``, lengths) and
    answers 422 with ``error.details``.
    """

    model_config = ConfigDict(extra="forbid")

    contract_version: Literal["1.0"] = CONTRACT_VERSION
    request_id: str = Field(pattern=_ID_PATTERN)
    model: str | None = None
    question: str
    locale: str
    answer: str | None = None
    data: Any = None
    instructions: str | None = None
    sources: list[ReportSource] = Field(default_factory=list)


class ReportGenerationEvent(BaseModel):
    """One event of a Report run; the shell matches ``GenerationEvent``.

    ``progress`` with stage ``streaming`` carries a partial ``report`` (never the result;
    replace the previous one whole) and a provisional ``answer``. ``surface`` and
    ``completed`` carry the checked report. ``failed`` carries ``error``.
    """

    # A newer server may add fields; an unknown one is ignored rather than refused.
    model_config = ConfigDict(extra="ignore")

    contract_version: Literal["1.0"]
    event: Literal["started", "progress", "surface", "completed", "failed", "cancelled"]
    request_id: str
    run_id: str
    sequence: int = Field(ge=0)
    stage: str
    detail: str | None = None
    error: GenerationError | None = None
    report: dict[str, Any] | None = None
    answer: str | None = None
    sections_written: int | None = Field(default=None, ge=0)

    @model_validator(mode="after")
    def validate_event_payload(self) -> ReportGenerationEvent:
        if self.event in {"surface", "completed"} and (self.report is None or self.answer is None):
            raise ValueError(f"{self.event} events require a report and its answer")
        if self.event == "failed" and self.error is None:
            raise ValueError("failed events require an error")
        return self


@dataclass(frozen=True, slots=True)
class ReportReady:
    """The checked report. Save ``report`` yourself: Cloud deletes runs after a retention period."""

    request_id: str
    run_id: str
    report: dict[str, Any]
    answer: str

    @property
    def issues(self) -> list[dict[str, Any]]:
        """What a reader should check before trusting the report: conflicts and gaps in the
        material. Show them with the report; ``answer`` alone does not mention them."""
        issues = self.report.get("issues", [])
        return list(issues) if isinstance(issues, list) else []


@dataclass(frozen=True, slots=True)
class ReportFailed:
    """The run ended without a report. ``cancelled`` is true when it was cancelled."""

    request_id: str
    run_id: str
    error: GenerationError | None
    cancelled: bool = False

    @property
    def retryable(self) -> bool:
        """Whether a new attempt (with a new ``request_id``) may succeed as it is."""
        return False if self.error is None else self.error.retryable


ReportOutcome: TypeAlias = ReportReady | ReportFailed


def report_outcome(event: ReportGenerationEvent) -> ReportOutcome | None:
    """The outcome a terminal event stands for, or ``None`` for an event that is not one."""
    if event.event == "completed":
        assert event.report is not None and event.answer is not None
        return ReportReady(
            request_id=event.request_id,
            run_id=event.run_id,
            report=event.report,
            answer=event.answer,
        )
    if event.event == "cancelled":
        return ReportFailed(
            request_id=event.request_id, run_id=event.run_id, error=None, cancelled=True
        )
    if event.event == "failed":
        return ReportFailed(request_id=event.request_id, run_id=event.run_id, error=event.error)
    return None


class CloudReportClient:
    """Generate reports through ``/v1/report-generations``.

    Point ``base_url`` at LittlePress Cloud or at your own install; both serve the same API.
    The credential is a server credential: keep this client on your server and never hand
    the token to a browser.
    """

    def __init__(
        self,
        *,
        base_url: str,
        api_token: str | None = None,
        transport: HttpTransport | None = None,
        report_path: str = DEFAULT_REPORT_PATH,
        headers: Mapping[str, str] | None = None,
        max_reconnects: int = DEFAULT_MAX_RECONNECTS,
        engine: Engine | None = None,
    ) -> None:
        """``engine="offline"`` writes the report without a model: no cost, for tests and CI.
        The offline report lists the values in ``data`` as they are and draws no
        conclusions. Leave it unset for the deployment's model."""
        self._runs = _CloudRuns(
            base_url=base_url,
            api_token=api_token,
            transport=transport,
            headers=headers,
            max_reconnects=max_reconnects,
        )
        self._report_path = report_path
        self._report_url = self._runs.url(report_path)
        self._engine = engine

    def stream(
        self,
        request: ReportGenerationRequest | Mapping[str, Any],
        *,
        partial_ui: bool = False,
    ) -> AsyncIterator[ReportGenerationEvent]:
        """Create a run and yield its events until a terminal one.

        With ``partial_ui=True`` each finished section arrives early as a ``progress`` event
        carrying a partial report, so a reader can watch the report being written. Stopping
        the iteration early asks Cloud to cancel the run; the model call already sent still
        runs to its end and is billed.
        """
        validated = _validated(request)
        query: dict[str, str] = {}
        if partial_ui:
            query["partial_ui"] = "true"
        if self._engine is not None:
            query["engine"] = self._engine
        return self._runs.follow(
            create_url=self._runs.url(self._report_path, query),
            body=validated.model_dump_json(exclude_none=True).encode(),
            request_id=validated.request_id,
            parse=ReportGenerationEvent.model_validate_json,
            request_label="ReportGenerationRequest",
            event_label="ReportGenerationEvent",
        )

    async def list_models(self) -> ModelCatalog:
        """Return model IDs accepted by this deployment and both product defaults."""
        return await self._runs.list_models()

    async def get_final_usage(self, run_id: str) -> UsageSummary:
        """Return the server's usage summary after this run reaches a terminal event."""
        return await self._runs.get_final_usage(
            resource_url=self._report_url,
            run_id=run_id,
            resource_label="Report generation",
        )

    async def generate(self, request: ReportGenerationRequest | Mapping[str, Any]) -> ReportOutcome:
        """Generate one report and return its outcome.

        A refused request raises ``CloudHttpError`` (``error.details`` names the field) and a
        broken stream ``CloudProtocolError``; see the README's "When a generation fails".
        """
        async for event in self.stream(request):
            if event.event in _TERMINAL:
                outcome = report_outcome(event)
                assert outcome is not None
                return outcome
        raise CloudProtocolError("Cloud Report stream ended without a terminal event.")


def _validated(request: ReportGenerationRequest | Mapping[str, Any]) -> ReportGenerationRequest:
    try:
        if isinstance(request, ReportGenerationRequest):
            return ReportGenerationRequest.model_validate(request.model_dump(mode="json"))
        return ReportGenerationRequest.model_validate(dict(request))
    except ValueError as exc:
        raise CloudProtocolError(f"ReportGenerationRequest is invalid: {exc}") from exc


__all__ = [
    "DEFAULT_REPORT_PATH",
    "CloudReportClient",
    "ReportFailed",
    "ReportGenerationEvent",
    "ReportGenerationRequest",
    "ReportOutcome",
    "ReportReady",
    "ReportSource",
    "report_outcome",
]
