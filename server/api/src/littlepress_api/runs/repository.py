"""Where a generation's stored facts live: in this process's memory.

In this repository:

- the run itself, so an idempotent replay answers the same way;
- the terminal artifact, so that replay can still hand back the surface;
- usage, so a finished run still reports what it cost.

The full live event list and the asyncio event that wakes an SSE consumer stay on the
store's record (`generation.store`). Nothing here survives a restart: a studio on a developer's
machine or a self-hosted generation service accepts losing its runs when it restarts
(docs/architecture/generation-history.md).

Memory is bounded instead (`evict`): a finished run is kept for `FINISHED_RUN_TTL` after it
last changed, and at most `MAX_STORED_RUNS` runs are kept, the oldest finished ones going first.
A run that has not finished is never evicted, so a long or busy run cannot lose its record.
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from threading import RLock
from typing import Any, Protocol

from littlepress_api.runs.models import OperationStatus, UsageSummary

#: A run in one of these has stopped for good; eviction only ever touches these.
TERMINAL_STATUSES = frozenset({"completed", "failed", "cancelled"})
#: How long a finished run is kept after its last change (its terminal event, or a data update).
FINISHED_RUN_TTL = timedelta(hours=24)
#: The most runs kept at once. Unfinished runs count but are never evicted.
MAX_STORED_RUNS = 500


@dataclass(slots=True)
class RunSnapshot:
    """Everything about a run that outlives the request that created it."""

    run_id: str
    tenant_id: str
    project_id: str
    environment: str
    idempotency_key: str
    request_hash: str
    partial_ui: bool
    engine: str
    status: OperationStatus
    created_at: datetime
    updated_at: datetime
    request: dict[str, Any]
    #: Public catalog id selected when this run was first created. Kept outside the raw
    #: request so an omitted `model` remains omitted for idempotency after defaults change.
    selected_model_id: str | None = None
    #: The run's product: a Widget run's SurfaceArtifact, or a Report run's
    #: `{"report": ReportDocument, "answer": str}`.
    artifact: dict[str, Any] | None = None
    #: When this run first handed over a renderable surface, whatever its terminal status.
    delivered_at: datetime | None = None
    terminal_event: dict[str, Any] | None = None
    last_sequence: int = -1
    data_updates: int = 0
    projection_plan: dict[str, Any] | None = None
    usage: UsageSummary = field(default_factory=UsageSummary)
    #: Which resource made the run: `widget` (`/v1/widget-generations`) or `report`
    #: (`/v1/report-generations`). Rows written before Report existed are Widget runs.
    product: str = "widget"
    #: Where a question asked alone (Playground) got its material: `model_knowledge` or
    #: `sample_data`. None for a request that carried its own answer or data.
    material_source: str | None = None


class GenerationRepository(Protocol):
    """The stored half of the run store. Implementations must be safe for concurrent use."""

    def start(self) -> None:
        """Prepare storage. Creating schema here keeps a fresh deployment self-sufficient."""

    def close(self) -> None: ...

    def save_run(self, snapshot: RunSnapshot) -> None:
        """Insert or update a run. Called on create, on terminal status, and on usage."""

    def replace_request(
        self, run_id: str, request: dict[str, Any], material_source: str | None = None
    ) -> None:
        """Replace a run's stored request, keeping its `request_hash`, and record where its
        material came from. Only for a Report or Widget asked with a question alone, once the
        model has supplied its material."""

    def discard_run(self, run_id: str) -> bool:
        """Delete a run that is still `accepted`, freeing its Idempotency-Key.

        Only for a run no generator has started; a run in any other status is left alone.
        Return whether the run was deleted.
        """

    def find_run(self, run_id: str) -> RunSnapshot | None: ...

    def find_run_scoped(
        self, *, run_id: str, tenant_id: str, project_id: str, environment: str
    ) -> RunSnapshot | None:
        """Read one run only when its tenant, project and environment match exactly."""

    def find_by_idempotency(
        self, *, tenant_id: str, project_id: str, environment: str, idempotency_key: str
    ) -> RunSnapshot | None: ...

    def unfinished_runs(self) -> tuple[RunSnapshot, ...]:
        """Runs this or an earlier process left in a non-terminal state."""

    def evict(self, *, now: datetime) -> tuple[str, ...]:
        """Drop finished runs past `FINISHED_RUN_TTL`, then the oldest finished runs beyond
        `MAX_STORED_RUNS`. Never an unfinished run. Return the ids dropped."""


class InMemoryGenerationRepository:
    """The run store. Everything is lost on restart; memory is bounded by `evict`."""

    def __init__(
        self,
        *,
        max_runs: int = MAX_STORED_RUNS,
        finished_ttl: timedelta = FINISHED_RUN_TTL,
    ) -> None:
        if max_runs < 1:
            raise ValueError("max_runs must be at least 1.")
        self._lock = RLock()
        self._runs: dict[str, RunSnapshot] = {}
        self._by_key: dict[tuple[str, str, str, str], str] = {}
        self._max_runs = max_runs
        self._finished_ttl = finished_ttl

    def __len__(self) -> int:
        with self._lock:
            return len(self._runs)

    def start(self) -> None:
        return None

    def close(self) -> None:
        return None

    def save_run(self, snapshot: RunSnapshot) -> None:
        with self._lock:
            self._runs[snapshot.run_id] = snapshot
            self._by_key[
                (
                    snapshot.tenant_id,
                    snapshot.project_id,
                    snapshot.environment,
                    snapshot.idempotency_key,
                )
            ] = snapshot.run_id

    def replace_request(
        self, run_id: str, request: dict[str, Any], material_source: str | None = None
    ) -> None:
        with self._lock:
            run = self._runs.get(run_id)
            if run is not None:
                self._runs[run_id] = replace(run, request=request, material_source=material_source)

    def discard_run(self, run_id: str) -> bool:
        with self._lock:
            run = self._runs.get(run_id)
            if run is None or run.status != "accepted":
                return False
            del self._runs[run_id]
            key = (run.tenant_id, run.project_id, run.environment, run.idempotency_key)
            if self._by_key.get(key) == run_id:
                del self._by_key[key]
            return True

    def find_run(self, run_id: str) -> RunSnapshot | None:
        with self._lock:
            return self._runs.get(run_id)

    def find_run_scoped(
        self, *, run_id: str, tenant_id: str, project_id: str, environment: str
    ) -> RunSnapshot | None:
        with self._lock:
            run = self._runs.get(run_id)
            if run is None or (run.tenant_id, run.project_id, run.environment) != (
                tenant_id,
                project_id,
                environment,
            ):
                return None
            return run

    def find_by_idempotency(
        self, *, tenant_id: str, project_id: str, environment: str, idempotency_key: str
    ) -> RunSnapshot | None:
        with self._lock:
            run_id = self._by_key.get((tenant_id, project_id, environment, idempotency_key))
            return self._runs.get(run_id) if run_id else None

    def unfinished_runs(self) -> tuple[RunSnapshot, ...]:
        with self._lock:
            return tuple(
                run
                for run in self._runs.values()
                if run.status not in {"completed", "failed", "cancelled"}
            )

    def evict(self, *, now: datetime) -> tuple[str, ...]:
        with self._lock:
            # Oldest last change first, so expired runs are a prefix and the cap takes the
            # oldest of the rest.
            finished = sorted(
                (run for run in self._runs.values() if run.status in TERMINAL_STATUSES),
                key=_finished_order,
            )
            cutoff = now.astimezone(UTC) - self._finished_ttl
            expired = sum(1 for run in finished if _last_change(run) < cutoff)
            excess = max(0, len(self._runs) - expired - self._max_runs)
            doomed = finished[: expired + excess]
            for run in doomed:
                self._forget(run)
            return tuple(run.run_id for run in doomed)

    def _forget(self, run: RunSnapshot) -> None:
        del self._runs[run.run_id]
        key = (run.tenant_id, run.project_id, run.environment, run.idempotency_key)
        if self._by_key.get(key) == run.run_id:
            del self._by_key[key]


def _last_change(run: RunSnapshot) -> datetime:
    return run.updated_at.astimezone(UTC)


def _finished_order(run: RunSnapshot) -> tuple[datetime, datetime, str]:
    return (_last_change(run), run.created_at.astimezone(UTC), run.run_id)


__all__ = [
    "FINISHED_RUN_TTL",
    "MAX_STORED_RUNS",
    "GenerationRepository",
    "InMemoryGenerationRepository",
    "RunSnapshot",
]
