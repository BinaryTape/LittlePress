from __future__ import annotations

import asyncio
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from hashlib import sha256
import json
import logging
from threading import RLock
from weakref import WeakValueDictionary
from collections.abc import Coroutine
from typing import Any, Callable, Literal, ParamSpec, TypeAlias, TypeVar

from littlepress_contracts.contracts import CONTRACT_VERSION, GenerateRequest, GenerationEvent, SurfaceArtifact
from littlepress_generation import (
    CancellationSignal,
    GenerationUsage,
    SurfaceDataUpdate,
    WidgetProjectionMetadata,
    ReportDocument,
    ReportGenerationEvent,
    ReportGenerationRequest,
)

from littlepress_api.runs.models import OperationStatus, UsageSummary
from littlepress_api.runs.repository import (
    GenerationRepository,
    InMemoryGenerationRepository,
    RunSnapshot,
)
from littlepress_api.widget.request import GenerateRequest as WidgetRunRequest


logger = logging.getLogger(__name__)

Product: TypeAlias = Literal["widget", "report"]
#: A Widget run takes a `GenerateRequest`; a Report run a `ReportGenerationRequest`.
RunRequest: TypeAlias = GenerateRequest | ReportGenerationRequest
#: The two event types share their shell field for field; only the payload differs.
RunEvent: TypeAlias = GenerationEvent | ReportGenerationEvent
ModelSelector: TypeAlias = Callable[[Product, RunRequest, Literal["live", "offline"]], str | None]


def event_model(product: Product) -> type[GenerationEvent] | type[ReportGenerationEvent]:
    return ReportGenerationEvent if product == "report" else GenerationEvent


class IdempotencyConflict(ValueError):
    pass


@dataclass(frozen=True, slots=True)
class Principal:
    tenant_id: str
    project_id: str
    environment: str
    #: Catalog ids this caller may render; empty means every installed catalog.
    allowed_catalogs: frozenset[str] = frozenset()


@dataclass(slots=True, weakref_slot=True)
class GenerationRecord:
    run_id: str
    principal: Principal
    idempotency_key: str
    request_hash: str
    request: RunRequest
    created_at: datetime = field(default_factory=lambda: datetime.now(UTC))
    status: OperationStatus = "accepted"
    events: list[RunEvent] = field(default_factory=list)
    usage: UsageSummary = field(default_factory=UsageSummary)
    cancellation: CancellationSignal = field(default_factory=CancellationSignal)
    changed: asyncio.Event = field(default_factory=asyncio.Event)
    partial_ui: bool = False
    engine: Literal["live", "offline"] = "live"
    # The resolved public model id is separate from the exact request. An omitted request
    # model must stay omitted when an idempotent replay happens under a new default.
    selected_model_id: str | None = None
    artifact: SurfaceArtifact | None = None
    # Each accepted data refresh bumps the surface revision handed to the renderer.
    data_updates: int = 0
    # A failed write can have committed. Never serve or compare this cache until re-read.
    persistence_uncertain: bool = False
    # Server-only frozen source mapping.
    projection_plan: dict[str, Any] | None = None
    product: Product = "widget"
    #: Where a question asked alone (Playground) got its material: `model_knowledge` or
    #: `sample_data`; None while it has none and for every request that carried its own.
    material_source: str | None = None
    #: A Report run's checked report and its chat answer, from its `surface` event. Partial
    #: reports reach the event stream only: a run that fails after one keeps no report.
    report: ReportDocument | None = None
    answer: str | None = None

    def stored_product(self) -> dict[str, Any] | None:
        """What the repository keeps as the run's product (its `artifact` column)."""
        if self.product == "report":
            if self.report is None:
                return None
            return {"report": self.report.model_dump(mode="json"), "answer": self.answer}
        return self.artifact.model_dump(mode="json") if self.artifact is not None else None


class GenerationStore:
    def __init__(
        self,
        *,
        event_retention_limit: int = 128,
        clock: Callable[[], datetime] | None = None,
        repository: GenerationRepository | None = None,
    ) -> None:
        """Hold the live view of every run, and write the stored half through.

        The repository owns the run, its terminal artifact and its usage. This class keeps
        what only matters while a run is followed: the event list (so `Last-Event-ID` can
        resume) and the asyncio event an SSE consumer waits on. A run the repository evicts
        leaves this cache too; a consumer still holding its record keeps it until done.
        """
        self._lock = RLock()
        self._event_retention_limit = event_retention_limit
        self._clock = clock or (lambda: datetime.now(UTC))
        self._records: dict[str, GenerationRecord] = {}
        self._idempotency: dict[tuple[str, str, str, str], str] = {}
        self._repository = repository if repository is not None else InMemoryGenerationRepository()
        self._terminal_records: WeakValueDictionary[str, GenerationRecord] = WeakValueDictionary()
        # Repository methods are synchronous. Serialising their compound operations here
        # keeps create/idempotency and revision updates coherent while `to_thread` keeps the
        # event loop free. The RLock below is never held across an await.
        self._io_lock = asyncio.Lock()

    def _cached_record(self, run_id: str) -> GenerationRecord | None:
        return self._records.get(run_id) or self._terminal_records.get(run_id)

    def _cache_record(self, record: GenerationRecord) -> None:
        key = (record.principal.tenant_id, record.principal.project_id,
               record.principal.environment, record.idempotency_key)
        self._records[record.run_id] = record
        self._idempotency[key] = record.run_id

    def _release(self, record: GenerationRecord) -> None:
        """Stop holding a record. Active consumers hold a strong reference themselves, so the
        same object is still found while they use it, then it goes."""
        key = (record.principal.tenant_id, record.principal.project_id,
               record.principal.environment, record.idempotency_key)
        self._records.pop(record.run_id, None)
        self._terminal_records[record.run_id] = record
        if self._idempotency.get(key) == record.run_id:
            self._idempotency.pop(key)

    async def evict_finished_runs(self) -> int:
        """Apply the repository's bound now and drop the evicted runs from this cache.

        Runs after every new run and from the hourly sweep (`history.purge_loop`), so an idle
        service also lets its expired runs go.
        """
        evicted: tuple[str, ...] = await _repository_call(
            self._repository.evict, now=self._clock().astimezone(UTC)
        )
        with self._lock:
            for run_id in evicted:
                record = self._records.get(run_id)
                if record is not None:
                    self._release(record)
        return len(evicted)

    async def sweep_finished_runs(self) -> int:
        """The hourly sweep: `evict_finished_runs` under the same lock a new run takes, so an
        eviction never races a create that is putting a record back into the cache."""
        async with self._io_lock:
            return await self.evict_finished_runs()

    @property
    def repository(self) -> GenerationRepository:
        return self._repository

    def _snapshot(
        self, record: GenerationRecord, *, data_updates: int | None = None
    ) -> RunSnapshot:
        terminal_event = next(
            (
                event
                for event in reversed(record.events)
                if event.event in {"completed", "failed", "cancelled"}
            ),
            None,
        )
        return RunSnapshot(
            run_id=record.run_id,
            tenant_id=record.principal.tenant_id,
            project_id=record.principal.project_id,
            environment=record.principal.environment,
            idempotency_key=record.idempotency_key,
            request_hash=record.request_hash,
            partial_ui=record.partial_ui,
            engine=record.engine,
            selected_model_id=record.selected_model_id,
            status=record.status,
            created_at=record.created_at,
            updated_at=self._clock().astimezone(UTC),
            request=_request_payload(record.request),
            artifact=record.stored_product(),
            terminal_event=(
                terminal_event.model_dump(mode="json") if terminal_event is not None else None
            ),
            last_sequence=record.events[-1].sequence if record.events else -1,
            data_updates=record.data_updates if data_updates is None else data_updates,
            usage=record.usage,
            product=record.product,
            projection_plan=record.projection_plan,
            material_source=record.material_source,
        )

    async def _persist_snapshot(self, snapshot: RunSnapshot) -> None:
        await _repository_call(self._repository.save_run, snapshot)

    async def create_or_get(
        self,
        *,
        run_id: str,
        principal: Principal,
        idempotency_key: str,
        request: RunRequest,
        partial_ui: bool = False,
        engine: Literal["live", "offline"] = "live",
        product: Product = "widget",
        select_model: ModelSelector | None = None,
    ) -> tuple[GenerationRecord, bool]:
        return await _finish_before_cancellation(
            self._create_or_get(
                run_id=run_id,
                principal=principal,
                idempotency_key=idempotency_key,
                request=request,
                partial_ui=partial_ui,
                engine=engine,
                product=product,
                select_model=select_model,
            )
        )

    async def _create_or_get(
        self,
        *,
        run_id: str,
        principal: Principal,
        idempotency_key: str,
        request: RunRequest,
        partial_ui: bool = False,
        engine: Literal["live", "offline"] = "live",
        product: Product = "widget",
        select_model: ModelSelector | None = None,
    ) -> tuple[GenerationRecord, bool]:
        fingerprint = _request_hash(request, partial_ui=partial_ui, engine=engine)
        key = (
            principal.tenant_id,
            principal.project_id,
            principal.environment,
            idempotency_key,
        )
        async with self._io_lock:
            with self._lock:
                run_id_for_key = self._idempotency.get(key)
                existing = self._cached_record(run_id_for_key) if run_id_for_key else None
                if existing is not None and existing.persistence_uncertain:
                    existing = None
            if existing is None:
                stored = await _repository_call(
                    self._repository.find_by_idempotency,
                    tenant_id=principal.tenant_id,
                    project_id=principal.project_id,
                    environment=principal.environment,
                    idempotency_key=idempotency_key,
                )
                if stored is not None:
                    with self._lock:
                        try:
                            # A refresh or subscriber may still hold this terminal run.
                            # Replays must reuse that object rather than replace its weak entry.
                            existing = self._cached_record(stored.run_id)
                            if existing is None or existing.persistence_uncertain:
                                existing = self._restore(stored, principal)
                        except (ValueError, KeyError, TypeError) as exc:
                            raise IdempotencyConflict("Idempotency-Key belongs to an unreadable stored run. Use a new key.") from exc
            if existing is not None:
                if existing.product != product:
                    # One key per project names one attempt, whichever resource made it.
                    raise IdempotencyConflict(
                        f"Idempotency-Key was already used for a {existing.product} generation."
                    )
                if (
                    existing.request_hash != fingerprint
                    or existing.partial_ui != partial_ui
                    or existing.engine != engine
                ):
                    raise IdempotencyConflict(
                        "Idempotency-Key does not match the stored request identity, "
                        "partial_ui value or engine."
                    )
                return existing, False
            # Dynamic model selection belongs only to a genuinely new run. In particular,
            # a replay must survive a changed default or a model removed from today's
            # catalog. Selection also stays before persistence, so a refusal creates no run.
            selected_model_id = (
                select_model(product, request, engine) if select_model is not None else None
            )
            now = self._clock().astimezone(UTC)
            record = GenerationRecord(
                run_id=run_id,
                created_at=now,
                partial_ui=partial_ui,
                engine=engine,
                principal=principal,
                idempotency_key=idempotency_key,
                request_hash=fingerprint,
                request=request,
                product=product,
                selected_model_id=selected_model_id,
            )
            # Persist before publishing the record to either cache. A failed first write
            # therefore lets the same key retry instead of returning a run that can never
            # start.
            await self._persist_snapshot(self._snapshot(record))
            with self._lock:
                self._cache_record(record)
            # A new run is the only thing that grows the store, so the bound is applied here
            # (and hourly). The new run has not finished, so it is never the one evicted.
            await self.evict_finished_runs()
            return record, True

    def _restore(self, stored: RunSnapshot, principal: Principal) -> GenerationRecord:
        product: Product = "report" if stored.product == "report" else "widget"
        request: RunRequest = (
            ReportGenerationRequest.model_validate(stored.request)
            if product == "report"
            # A question-only Widget run that ended before the model answered keeps the
            # question alone; the route's own class reads it back.
            else WidgetRunRequest.model_validate(stored.request)
        )
        record = GenerationRecord(
            run_id=stored.run_id,
            created_at=stored.created_at,
            partial_ui=stored.partial_ui,
            engine="offline" if stored.engine == "offline" else "live",
            selected_model_id=stored.selected_model_id,
            principal=principal,
            idempotency_key=stored.idempotency_key,
            # The submitted fingerprint is the request identity, not a fresh dump of the
            # restored JSON (which may write floats differently).
            request_hash=stored.request_hash,
            request=request,
            status=stored.status,
            usage=stored.usage,
            data_updates=stored.data_updates,
            product=product,
            projection_plan=stored.projection_plan,
            material_source=stored.material_source,
        )
        if stored.artifact is not None:
            if product == "report":
                record.report = ReportDocument.model_validate(stored.artifact["report"])
                record.answer = stored.artifact.get("answer")
            else:
                record.artifact = SurfaceArtifact.model_validate(stored.artifact)
        if stored.terminal_event is not None:
            record.events = [event_model(product).model_validate(stored.terminal_event)]
        current = self._cached_record(stored.run_id)
        if current is not None and current.persistence_uncertain:
            # Keep one object for requests that already hold it. The persisted refresh
            # is authoritative; historical SSE events remain the original events.
            current.artifact = record.artifact
            current.data_updates = record.data_updates
            current.projection_plan = record.projection_plan
            current.persistence_uncertain = False
            record = current
        self._cache_record(record)
        return record

    async def get(self, run_id: str, principal: Principal) -> GenerationRecord | None:
        with self._lock:
            record = self._cached_record(run_id)
        if record is not None and not record.persistence_uncertain:
            return record if _same_scope(record.principal, principal) else None
        async with self._io_lock:
            stored = await _repository_call(self._repository.find_run, run_id)
            if stored is None or (
                stored.tenant_id,
                stored.project_id,
                stored.environment,
            ) != (principal.tenant_id, principal.project_id, principal.environment):
                return None
            with self._lock:
                current = self._cached_record(run_id)
                if current is not None and not current.persistence_uncertain:
                    return current if _same_scope(current.principal, principal) else None
                try:
                    return self._restore(stored, principal)
                except (ValueError, KeyError, TypeError):
                    return None

    def get_internal(self, run_id: str) -> GenerationRecord:
        with self._lock:
            record = self._cached_record(run_id)
            if record is None:
                raise KeyError(run_id)
            return record

    def find(self, run_id: str) -> GenerationRecord | None:
        """Look up a record without tenant scoping and without raising.

        Used by best-effort lifecycle paths such as shutdown draining, where a run may
        already have been evicted or never existed.
        """
        with self._lock:
            return self._cached_record(run_id)

    async def adopt_request(
        self, run_id: str, request: RunRequest, material_source: str | None = None
    ) -> None:
        """Keep the request a question-only run is really built from: the question with the
        answer or sample data the model supplied (generation-core `knowledge.py`, for a Report
        or a Widget).

        History, a replay and a later release then read a request with material. The
        Idempotency-Key still compares the body the client sent: `request_hash` is not
        changed, so the same question with the same key returns this run.

        `material_source` (`model_knowledge` or `sample_data`) is kept with it, so the
        Playground's history can say so again. A Report names it as the report's one source
        too, so it is read from there when not given.
        """
        source = material_source or _report_material_source(request)
        async with self._io_lock:
            await _repository_call(
                self._repository.replace_request, run_id, _request_payload(request), source
            )
            with self._lock:
                record = self.get_internal(run_id)
                record.request = request
                record.material_source = source

    async def append_event(self, run_id: str, event: RunEvent) -> None:
        await _finish_before_cancellation(self._append_event(run_id, event))

    async def _append_event(self, run_id: str, event: RunEvent) -> None:
        async with self._io_lock:
            with self._lock:
                record = self.get_internal(run_id)
                expected = record.events[-1].sequence + 1 if record.events else 0
                if event.sequence != expected:
                    raise ValueError(
                        f"Generation event sequence {event.sequence} should be {expected}."
                    )
                next_events = [*record.events, event]
                if len(next_events) > self._event_retention_limit:
                    next_events = next_events[-self._event_retention_limit :]
                status_by_event: dict[str, OperationStatus] = {
                    "started": "running",
                    "progress": "running",
                    "surface": "running",
                    "completed": "completed",
                    "failed": "failed",
                    "cancelled": "cancelled",
                }
                next_status = status_by_event[event.event]
                if isinstance(event, ReportGenerationEvent):
                    next_artifact = record.artifact
                    final = event.event in {"surface", "completed"}
                    next_report = event.report if final else record.report
                    next_answer = event.answer if final else record.answer
                else:
                    final = event.event in {"surface", "completed"}
                    next_artifact = event.artifact if final and event.artifact else record.artifact
                    next_report, next_answer = record.report, record.answer
                candidate = replace(
                    record,
                    status=next_status,
                    events=next_events,
                    artifact=next_artifact,
                    report=next_report,
                    answer=next_answer,
                )
                snapshot = self._snapshot(candidate)
            # Persist before publishing the event. A terminal SSE frame therefore proves
            # the same terminal event is already stored, and a failed write can be
            # replaced by `GenerationService` with a persisted internal failure.
            await self._persist_snapshot(snapshot)
            with self._lock:
                record.events = next_events
                record.status = next_status
                self._cache_record(record)
                record.artifact = next_artifact
                record.report = next_report
                record.answer = next_answer
                # This runs on the Event's asyncio loop, never on the repository thread.
                record.changed.set()

    async def finalize_unfinished(
        self,
        run_id: str,
        *,
        event: Literal["failed", "cancelled"],
        code: str,
        message: str,
    ) -> None:
        await _finish_before_cancellation(
            self._finalize_unfinished(
                run_id, event=event, code=code, message=message
            )
        )

    async def _finalize_unfinished(
        self,
        run_id: str,
        *,
        event: Literal["failed", "cancelled"],
        code: str,
        message: str,
    ) -> None:
        """Guarantee a terminal event so live streams can always end.

        A run whose background task dies without emitting `completed`, `failed`
        or `cancelled` would otherwise leave every SSE consumer waiting on a
        status that never changes. Sequence and status are computed under the
        same lock as `append_event` so a concurrent consumer cannot observe a
        gap.
        """
        async with self._io_lock:
            with self._lock:
                record = self._cached_record(run_id)
                if record is None or record.status in {"completed", "failed", "cancelled"}:
                    return
                payload: dict[str, Any] = {
                    "contract_version": CONTRACT_VERSION,
                    "event": event,
                    "request_id": record.request.request_id,
                    "run_id": record.run_id,
                    "sequence": record.events[-1].sequence + 1 if record.events else 0,
                    "stage": event,
                }
                if event == "failed":
                    payload["error"] = {
                        "code": code,
                        "message": message[:500] or code,
                        # `internal` is our fault, so a new attempt may succeed. Restart
                        # recovery and an HTTP 500 say the same.
                        "retryable": code == "internal",
                    }
                next_events = [
                    *record.events,
                    event_model(record.product).model_validate(payload),
                ]
                if len(next_events) > self._event_retention_limit:
                    next_events = next_events[-self._event_retention_limit :]
                candidate = replace(record, status=event, events=next_events)
                snapshot = self._snapshot(candidate)
            await self._persist_snapshot(snapshot)
            with self._lock:
                record.events = next_events
                record.status = event
                self._cache_record(record)
                record.changed.set()

    async def discard_unstarted(self, run_id: str, *, message: str) -> None:
        """Forget a run that was created but never started, freeing its Idempotency-Key.

        Used when the request that created the run is refused or ends before any generator
        task starts. Keeping the run as `cancelled` would make the caller's retry with the
        same key replay that cancellation instead of starting the generation. Nothing was
        generated or delivered, so nothing is kept in storage. The service serializes this
        cleanup with task start.

        A concurrent request with the same key can take the run just before it is discarded.
        This process therefore keeps the run as `cancelled`, so that caller's stream ends and
        its status and events URLs answer `cancelled` instead of 404; its next request with
        the same key starts a new run.
        """
        await _finish_before_cancellation(
            self._discard_unstarted(run_id, message=message)
        )

    async def _discard_unstarted(self, run_id: str, *, message: str) -> None:
        async with self._io_lock:
            with self._lock:
                record = self._cached_record(run_id)
                if record is None or record.status != "accepted":
                    return
            deleted = await _repository_call(self._repository.discard_run, run_id)
            if not deleted:
                return
            with self._lock:
                key = (
                    record.principal.tenant_id,
                    record.principal.project_id,
                    record.principal.environment,
                    record.idempotency_key,
                )
                if self._idempotency.get(key) == run_id:
                    del self._idempotency[key]
                record.events = [
                    *record.events,
                    event_model(record.product).model_validate(
                        {
                            "contract_version": CONTRACT_VERSION,
                            "event": "cancelled",
                            "request_id": record.request.request_id,
                            "run_id": run_id,
                            "sequence": record.events[-1].sequence + 1 if record.events else 0,
                            "stage": "cancelled",
                            "detail": message[:500],
                        }
                    ),
                ]
                record.status = "cancelled"
                self._release(record)
                record.changed.set()

    def record_usage(self, usage: GenerationUsage) -> None:
        """Stage provider usage; the next emitted event persists it off the event loop.

        Generation Core calls this synchronous hook immediately before yielding its
        surface or terminal cancellation. Keeping the hook memory-only avoids a blocking
        storage call inside the async generator; `append_event` then writes the usage and
        event in one snapshot.
        """
        with self._lock:
            record = self._cached_record(usage.run_id)
            if record is None:
                return
            # No model call, no provider or model to name: the offline engine reports its own
            # placeholder names, and the contract promises `null` (UsageSummary).
            called = usage.model_calls != 0
            record.usage = UsageSummary(
                provider=usage.provider if called else None,
                model=usage.model if called else None,
                input_tokens=usage.input_tokens,
                output_tokens=usage.output_tokens,
                reasoning_tokens=usage.reasoning_tokens,
                estimated_cost_usd=usage.estimated_cost_usd,
                model_calls=usage.model_calls,
            )

    def record_projection(self, metadata: WidgetProjectionMetadata) -> None:
        """Stage private metadata; the next surface event persists it atomically."""
        with self._lock:
            record = self._records[metadata.run_id]
            if metadata.request_id != record.request.request_id:
                raise ValueError("Projection metadata belongs to a different request.")
            record.projection_plan = metadata.plan

    async def commit_data_update(
        self, run_id: str, *, expected: int, update: SurfaceDataUpdate
    ) -> int | None:
        return await _finish_before_cancellation(
            self._commit_data_update(run_id, expected=expected, update=update)
        )

    async def _commit_data_update(
        self, run_id: str, *, expected: int, update: SurfaceDataUpdate
    ) -> int | None:
        """Publish the complete artifact and revision only after one stored write."""
        async with self._io_lock:
            with self._lock:
                record = self.get_internal(run_id)
                uncertain = record.persistence_uncertain
            if uncertain:
                stored = await _repository_call(self._repository.find_run, run_id)
                if stored is None:
                    raise KeyError(run_id)
                with self._lock:
                    record = self._restore(stored, record.principal)
            with self._lock:
                if record.data_updates != expected:
                    return None
                artifact = record.artifact
                assert artifact is not None
                next_count = expected + 1
                # Refresh the complete createSurface payload for reconnection. Never
                # mutate nested objects shared with historical GenerationEvent artifacts:
                # copy only the dicts on the path to dataModel.data and share the rest.
                messages = _with_surface_data(
                    artifact.messages, update.messages[0]["updateDataModel"]["value"]
                )
                refreshed = SurfaceArtifact.model_validate(
                    {
                        **artifact.model_dump(mode="json", exclude={"messages"}),
                        "revision": update.revision,
                        "messages": messages,
                    }
                )
                candidate = replace(
                    record, data_updates=next_count, artifact=refreshed
                )
                snapshot = self._snapshot(candidate)
            try:
                await self._persist_snapshot(snapshot)
            except Exception:
                with self._lock:
                    record.persistence_uncertain = True
                raise
            with self._lock:
                record.data_updates = next_count
                record.artifact = refreshed
            return next_count


def _with_surface_data(messages: list[dict[str, Any]], data: Any) -> list[dict[str, Any]]:
    """``messages`` with each createSurface ``dataModel.data`` set to ``data``.

    Copies only the dicts on the path to ``dataModel.data`` and shares everything else, so the
    input messages and every nested object they hold stay unchanged.
    """
    refreshed: list[dict[str, Any]] = []
    for message in messages:
        create = message.get("createSurface")
        if isinstance(create, dict):
            model = {**create.get("dataModel", {}), "data": data}
            message = {**message, "createSurface": {**create, "dataModel": model}}
        refreshed.append(message)
    return refreshed


def _request_hash(request: RunRequest, *, partial_ui: bool = False, engine: str = "live") -> str:
    payload: Any = {
        "request": _request_payload(request),
        "partial_ui": partial_ui,
        "engine": engine,
    }
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return sha256(encoded).hexdigest()


#: A Report's one source when the model supplied its material (generation-core `knowledge.py`).
_REPORT_MATERIAL_SOURCES = {"model-knowledge": "model_knowledge", "sample-data": "sample_data"}


def _report_material_source(request: RunRequest) -> str | None:
    if not isinstance(request, ReportGenerationRequest) or len(request.sources) != 1:
        return None
    return _REPORT_MATERIAL_SOURCES.get(request.sources[0].id)


def _request_payload(request: RunRequest) -> dict[str, Any]:
    """Serialize the request while keeping an omitted model genuinely absent.

    Selection defaults change independently of the partner's original body. Keeping the
    new optional field out of old and omitted-model requests preserves their stored hash
    and lets a replay compare the same bytes after an upgrade.
    """
    payload = request.model_dump(mode="json")
    if "model" not in request.model_fields_set:
        payload.pop("model", None)
    return payload


def _same_scope(left: Principal, right: Principal) -> bool:
    """Authorization identity excludes catalog entitlements."""
    return (left.tenant_id, left.project_id, left.environment) == (
        right.tenant_id,
        right.project_id,
        right.environment,
    )


P = ParamSpec("P")
R = TypeVar("R")


async def _repository_call(function: Callable[P, R], *args: P.args, **kwargs: P.kwargs) -> R:
    return await asyncio.to_thread(function, *args, **kwargs)


async def _finish_before_cancellation(operation: Coroutine[Any, Any, R]) -> R:
    """Finish one storage transaction before propagating task cancellation.

    Shielding only `to_thread` is insufficient because the thread keeps running after its
    asyncio wrapper is cancelled. This shields the storage write and the following memory
    publication together. Repeated cancellation requests are absorbed until that whole
    transaction finishes, then cancellation is delivered to the caller.
    """
    task: asyncio.Task[R] = asyncio.create_task(operation)
    cancelled = False
    while not task.done():
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            cancelled = True
    if cancelled:
        # Retrieve any exception so the inner task is never reported as unobserved. The
        # caller explicitly cancelled, so cancellation remains its public result.
        try:
            task.result()
        except Exception:
            pass
        raise asyncio.CancelledError
    return task.result()


__all__ = [
    "GenerationRepository",
    "GenerationRecord",
    "GenerationStore",
    "IdempotencyConflict",
    "Principal",
    "Product",
    "RunEvent",
    "RunRequest",
    "event_model",
]
