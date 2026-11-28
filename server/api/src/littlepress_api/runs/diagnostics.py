"""Bounded private diagnostics for the Cloud generation boundary.

The Core callback is synchronous because Widget work may run in a worker thread. It only
copies an already-produced checkpoint into a small locked buffer. Storage work stays on the
API event loop side and follows the corresponding formal event write. Cancellation may leave
one bounded diagnostic write finishing after the formal cancelled event is stored.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator, Mapping
from copy import deepcopy
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
import json
import logging
import math
from threading import RLock
from typing import Any, Literal, Protocol, TypeAlias, cast

from littlepress_generation import DiagnosticCheckpoint


logger = logging.getLogger(__name__)

DIAGNOSTIC_SCHEMA_VERSION = 1
DIAGNOSTIC_TTL = timedelta(hours=24)
MAX_RUN_BYTES = 2 * 1024 * 1024
MAX_TEXT_BYTES = 256 * 1024
MAX_STAGES = 64
MAX_DEPLOYMENT_ROWS = 256
MAX_PROCESS_COLLECTORS = 16
MAX_CONCURRENT_WRITERS = 4
_CANCELLED_PERSIST_SECONDS = 0.025

CollectionStatus: TypeAlias = Literal["collecting", "complete", "incomplete"]
CheckpointData: TypeAlias = dict[str, Any]


@dataclass(frozen=True, slots=True)
class DiagnosticRunSnapshot:
    schema_version: int
    run_id: str
    collection_status: CollectionStatus
    created_at: datetime
    expires_at: datetime
    truncated: bool
    stages: tuple[CheckpointData, ...]


class DiagnosticRepository(Protocol):
    """Storage separate from formal generation rows and their usage."""

    def start(self) -> None: ...

    def close(self) -> None: ...

    def admit(self, snapshot: DiagnosticRunSnapshot) -> bool:
        """Insert one collecting header if the deployment still has room."""

    def save(self, snapshot: DiagnosticRunSnapshot) -> bool: ...

    def mark_incomplete(self, snapshot: DiagnosticRunSnapshot) -> bool:
        """Upsert a cancelled snapshot so a late admission cannot leave it collecting."""

    def find(self, run_id: str, *, now: datetime) -> DiagnosticRunSnapshot | None: ...

    def cleanup_expired(self, *, now: datetime) -> int: ...


class DiagnosticCollector:
    """One thread-safe, size-bounded callback passed to Generation Core."""

    def __init__(
        self,
        header: DiagnosticRunSnapshot,
        *,
        max_run_bytes: int = MAX_RUN_BYTES,
        max_text_bytes: int = MAX_TEXT_BYTES,
        max_stages: int = MAX_STAGES,
    ) -> None:
        self._lock = RLock()
        self._header = header
        self._max_run_bytes = min(max_run_bytes, MAX_RUN_BYTES)
        self._max_text_bytes = min(max_text_bytes, MAX_TEXT_BYTES)
        self._max_stages = min(max_stages, MAX_STAGES)
        self._stages: list[CheckpointData] = []
        self._truncated = False
        self._closed = False
        self._status: CollectionStatus = "collecting"
        self._version = 0

    def record(self, checkpoint: DiagnosticCheckpoint) -> None:
        """Copy one checkpoint without blocking on I/O or leaking callback failures."""
        try:
            with self._lock:
                if self._closed:
                    return
                if len(self._stages) >= self._max_stages:
                    self._set_truncated_locked()
                    return
                data, shortened = _checkpoint_data(
                    checkpoint,
                    sequence=len(self._stages) + 1,
                    max_text_bytes=self._max_text_bytes,
                    max_structured_bytes=self._max_run_bytes,
                )
                candidate = [*self._stages, data]
                snapshot = self._snapshot_locked(stages=candidate, truncated=self._truncated or shortened)
                if _snapshot_size(snapshot) > self._max_run_bytes:
                    # Keep the stage order when possible, but discard its large payload first.
                    data = {
                        **data,
                        "raw_text": None,
                        "lpml": None,
                        "validation": None,
                        "qa": None,
                        "publish_policy": None,
                        "timings_ms": None,
                    }
                    candidate = [*self._stages, data]
                    snapshot = self._snapshot_locked(stages=candidate, truncated=True)
                    if _snapshot_size(snapshot) > self._max_run_bytes:
                        self._set_truncated_locked()
                        return
                    shortened = True
                self._stages.append(data)
                self._truncated |= shortened
                self._version += 1
        except Exception:
            # A diagnostic callback is never allowed to change generation behavior.
            with self._lock:
                self._set_truncated_locked()

    def seal(self, status: Literal["complete", "incomplete"]) -> DiagnosticRunSnapshot:
        """Synchronously reject late worker writes before any awaited terminal work."""
        with self._lock:
            self._closed = True
            self._status = status
            self._version += 1
            return self._snapshot_locked()

    def snapshot(self) -> DiagnosticRunSnapshot:
        with self._lock:
            return self._snapshot_locked()

    def versioned_snapshot(self) -> tuple[int, DiagnosticRunSnapshot]:
        """Return one snapshot and the version it represents under the same lock."""
        with self._lock:
            return self._version, self._snapshot_locked()

    def snapshot_if_changed(
        self, previous_version: int
    ) -> tuple[int, DiagnosticRunSnapshot] | None:
        """Avoid copying the bounded payload when no checkpoint changed it."""
        with self._lock:
            if self._version == previous_version:
                return None
            return self._version, self._snapshot_locked()

    @property
    def run_id(self) -> str:
        return self._header.run_id

    def _set_truncated_locked(self) -> None:
        if not self._truncated:
            self._truncated = True
            self._version += 1

    def _snapshot_locked(
        self,
        *,
        stages: list[CheckpointData] | None = None,
        truncated: bool | None = None,
    ) -> DiagnosticRunSnapshot:
        return DiagnosticRunSnapshot(
            schema_version=self._header.schema_version,
            run_id=self._header.run_id,
            collection_status=self._status,
            created_at=self._header.created_at,
            expires_at=self._header.expires_at,
            truncated=self._truncated if truncated is None else truncated,
            stages=tuple(deepcopy(self._stages if stages is None else stages)),
        )


class DiagnosticStore:
    """Async lifecycle around a synchronous repository with bounded awaited writers."""

    def __init__(
        self,
        repository: DiagnosticRepository,
        *,
        enabled: bool,
        clock: Any = None,
        cleanup_interval_seconds: float = 300.0,
    ) -> None:
        self.repository = repository
        self.enabled = enabled
        self._clock = clock or (lambda: datetime.now(UTC))
        self._cleanup_interval_seconds = cleanup_interval_seconds
        self._writers = asyncio.Semaphore(MAX_CONCURRENT_WRITERS)
        self._collector_lock = RLock()
        # The value is the last collector version successfully saved. A value of -1 is a
        # slot reserved before the collecting header is admitted.
        self._collectors: dict[str, int] = {}

    def prepare(
        self,
        *,
        run_id: str,
    ) -> DiagnosticCollector | None:
        """Reserve one process slot before an awaited header write can be cancelled."""
        if not self.enabled:
            return None
        with self._collector_lock:
            if len(self._collectors) >= MAX_PROCESS_COLLECTORS:
                return None
            # Reserve before the awaited admission so concurrent runs cannot all pass.
            self._collectors[run_id] = -1
        now = self._clock().astimezone(UTC)
        header = DiagnosticRunSnapshot(
            schema_version=DIAGNOSTIC_SCHEMA_VERSION,
            run_id=run_id,
            collection_status="collecting",
            created_at=now,
            expires_at=now + DIAGNOSTIC_TTL,
            truncated=False,
            stages=(),
        )
        return DiagnosticCollector(header)

    async def admit(
        self, collector: DiagnosticCollector | None
    ) -> DiagnosticCollector | None:
        if collector is None:
            return None
        version, header = collector.versioned_snapshot()
        try:
            admitted = await self._call(self.repository.admit, header)
        except Exception as exc:
            logger.warning("Diagnostic header write failed (%s).", type(exc).__name__)
            admitted = False
        if not admitted:
            self._release(header.run_id)
            return None
        self._mark_saved(header.run_id, version)
        return collector

    async def checkpoint(self, collector: DiagnosticCollector | None) -> None:
        if collector is None:
            return
        previous_version = self._saved_version(collector.run_id)
        if previous_version is None:
            return
        changed = collector.snapshot_if_changed(previous_version)
        if changed is None:
            return
        version, snapshot = changed
        if await self._save(snapshot):
            self._mark_saved(snapshot.run_id, version)

    def seal(
        self,
        collector: DiagnosticCollector | None,
        *,
        complete: bool,
    ) -> DiagnosticRunSnapshot | None:
        if collector is None:
            return None
        return collector.seal("complete" if complete else "incomplete")

    async def persist_sealed(self, snapshot: DiagnosticRunSnapshot | None) -> None:
        if snapshot is None:
            return
        try:
            await self._save(snapshot)
        finally:
            self._release(snapshot.run_id)

    async def persist_cancelled(self, snapshot: DiagnosticRunSnapshot | None) -> None:
        """Give a cancelled run only a tiny best-effort terminal-write window.

        A timeout stops waiting, not the repository thread. `_call` keeps its writer permit
        until that real operation finishes. If all writers are busy, no new thread starts and
        the persisted diagnostic row honestly remains `collecting`/unknown.
        """
        if snapshot is None:
            return
        try:
            async with asyncio.timeout(_CANCELLED_PERSIST_SECONDS):
                await self._mark_incomplete(snapshot)
        except TimeoutError:
            pass
        finally:
            self._release(snapshot.run_id)

    async def _mark_incomplete(self, snapshot: DiagnosticRunSnapshot) -> bool:
        try:
            return bool(await self._call(self.repository.mark_incomplete, snapshot))
        except Exception as exc:
            logger.warning("Diagnostic cancellation write failed (%s).", type(exc).__name__)
            return False

    async def _save(self, snapshot: DiagnosticRunSnapshot) -> bool:
        try:
            return bool(await self._call(self.repository.save, snapshot))
        except Exception as exc:
            logger.warning("Diagnostic checkpoint write failed (%s).", type(exc).__name__)
            return False

    async def cleanup_loop(self, stop: asyncio.Event) -> None:
        """Remove expired rows while diagnostic collection is enabled."""
        while not stop.is_set():
            try:
                await self._call(
                    self.repository.cleanup_expired, now=self._clock().astimezone(UTC)
                )
            except Exception as exc:
                logger.warning("Diagnostic cleanup failed (%s).", type(exc).__name__)
            try:
                await asyncio.wait_for(stop.wait(), timeout=self._cleanup_interval_seconds)
            except TimeoutError:
                continue

    async def _call(self, function: Any, *args: Any, **kwargs: Any) -> Any:
        # Keep the writer permit until the real thread finishes, even when its caller is
        # cancelled. This caps both active threads and detached tasks at four, while allowing
        # the service to persist its formal cancelled event immediately.
        await self._writers.acquire()
        try:
            task = asyncio.create_task(asyncio.to_thread(function, *args, **kwargs))
        except BaseException:
            self._writers.release()
            raise
        detached = False
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            detached = True
            task.add_done_callback(self._detached_write_finished)
            raise
        finally:
            if not detached:
                self._writers.release()

    def _detached_write_finished(self, task: asyncio.Task[Any]) -> None:
        try:
            task.result()
        except asyncio.CancelledError:
            pass
        except Exception as exc:
            logger.warning("Detached diagnostic write failed (%s).", type(exc).__name__)
        finally:
            self._writers.release()

    def _release(self, run_id: str) -> None:
        with self._collector_lock:
            self._collectors.pop(run_id, None)

    def _saved_version(self, run_id: str) -> int | None:
        with self._collector_lock:
            return self._collectors.get(run_id)

    def _mark_saved(self, run_id: str, version: int) -> None:
        with self._collector_lock:
            previous = self._collectors.get(run_id)
            if previous is not None:
                self._collectors[run_id] = max(previous, version)


class InMemoryDiagnosticRepository:
    """The diagnostic store: bounded rows with an expiry, in this process like the runs."""

    def __init__(self, *, max_rows: int = MAX_DEPLOYMENT_ROWS) -> None:
        self._lock = RLock()
        self._rows: dict[str, DiagnosticRunSnapshot] = {}
        self._max_rows = min(max_rows, MAX_DEPLOYMENT_ROWS)

    def start(self) -> None:
        return None

    def close(self) -> None:
        return None

    def admit(self, snapshot: DiagnosticRunSnapshot) -> bool:
        _validate_snapshot(snapshot)
        with self._lock:
            self._cleanup_locked(snapshot.created_at)
            if snapshot.run_id in self._rows or len(self._rows) >= self._max_rows:
                return False
            self._rows[snapshot.run_id] = deepcopy(snapshot)
            return True

    def save(self, snapshot: DiagnosticRunSnapshot) -> bool:
        _validate_snapshot(snapshot)
        with self._lock:
            existing = self._rows.get(snapshot.run_id)
            if existing is None or existing.expires_at <= datetime.now(UTC):
                return False
            if existing.collection_status != "collecting":
                return False
            self._rows[snapshot.run_id] = deepcopy(snapshot)
            return True

    def mark_incomplete(self, snapshot: DiagnosticRunSnapshot) -> bool:
        _validate_snapshot(snapshot)
        if snapshot.collection_status != "incomplete":
            raise ValueError("Cancelled diagnostics must be marked incomplete.")
        with self._lock:
            self._cleanup_locked(snapshot.created_at)
            existing = self._rows.get(snapshot.run_id)
            if existing is not None and existing.collection_status != "collecting":
                return False
            if existing is None and len(self._rows) >= self._max_rows:
                return False
            self._rows[snapshot.run_id] = deepcopy(snapshot)
            return True

    def find(self, run_id: str, *, now: datetime) -> DiagnosticRunSnapshot | None:
        with self._lock:
            snapshot = self._rows.get(run_id)
            if snapshot is None:
                return None
            copy = deepcopy(snapshot)
        if copy.expires_at <= now:
            return DiagnosticRunSnapshot(
                **{
                    **_snapshot_payload(copy),
                    "created_at": copy.created_at,
                    "expires_at": copy.expires_at,
                    "collection_status": copy.collection_status,
                    "stages": (),
                }
            )
        return copy

    def cleanup_expired(self, *, now: datetime) -> int:
        with self._lock:
            return self._cleanup_locked(now)

    def _cleanup_locked(self, now: datetime) -> int:
        expired = [run_id for run_id, row in self._rows.items() if row.expires_at <= now]
        for run_id in expired:
            del self._rows[run_id]
        return len(expired)


def _checkpoint_data(
    checkpoint: DiagnosticCheckpoint,
    *,
    sequence: int,
    max_text_bytes: int,
    max_structured_bytes: int,
) -> tuple[CheckpointData, bool]:
    shortened = False
    budget = [max_structured_bytes]

    def text(value: str | None) -> str | None:
        nonlocal shortened
        if value is None:
            return None
        bounded, was_shortened = _bounded_text(value, max_text_bytes)
        if len(bounded.encode("utf-8")) > budget[0]:
            bounded, _ = _bounded_text(bounded, max(0, budget[0]))
            was_shortened = True
        shortened |= was_shortened
        _consume_budget(budget, len(bounded.encode("utf-8")))
        return bounded

    def mapping(value: Mapping[str, Any] | None) -> dict[str, Any] | None:
        nonlocal shortened
        if value is None:
            return None
        try:
            plain, was_shortened = _plain_json(
                value,
                max_text_bytes=max_text_bytes,
                budget=budget,
            )
        except _CaptureLimit:
            shortened = True
            budget[0] = 0
            return None
        shortened |= was_shortened
        return cast(dict[str, Any], plain)

    return (
        {
            "sequence": sequence,
            "stage": text(checkpoint.stage),
            "attempt": checkpoint.attempt,
            "outcome": checkpoint.outcome,
            "elapsed_ms": checkpoint.elapsed_ms,
            "raw_text": text(checkpoint.raw_text),
            "lpml": text(checkpoint.lpml),
            "validation": mapping(checkpoint.validation),
            "qa": mapping(checkpoint.qa),
            "publish_policy": mapping(checkpoint.publish_policy),
            "timings_ms": mapping(checkpoint.timings_ms),
            "auxiliary_run_id": text(checkpoint.auxiliary_run_id),
            "check_error": text(checkpoint.check_error),
            "error_code": text(checkpoint.error_code),
        },
        shortened,
    )


class _CaptureLimit(ValueError):
    pass


def _plain_json(
    value: Any, *, max_text_bytes: int, budget: list[int]
) -> tuple[Any, bool]:
    shortened = False
    if value is None or isinstance(value, (bool, int)):
        _consume_budget(budget, 8)
        return value, shortened
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("Diagnostic JSON cannot contain a non-finite number.")
        _consume_budget(budget, 24)
        return value, shortened
    if isinstance(value, str):
        bounded, was_shortened = _bounded_text(value, max_text_bytes)
        _consume_budget(budget, len(bounded.encode("utf-8")))
        return bounded, was_shortened
    if isinstance(value, Mapping):
        result: dict[str, Any] = {}
        for key, item in value.items():
            bounded_key, key_shortened = _bounded_text(str(key), max_text_bytes)
            _consume_budget(budget, len(bounded_key.encode("utf-8")) + 4)
            plain, item_shortened = _plain_json(
                item, max_text_bytes=max_text_bytes, budget=budget
            )
            result[bounded_key] = plain
            shortened |= key_shortened or item_shortened
        return result, shortened
    if isinstance(value, (list, tuple)):
        result_list: list[Any] = []
        for item in value:
            _consume_budget(budget, 1)
            plain, item_shortened = _plain_json(
                item, max_text_bytes=max_text_bytes, budget=budget
            )
            result_list.append(plain)
            shortened |= item_shortened
        return result_list, shortened
    raise TypeError("Diagnostic mappings may contain only JSON values.")


def _consume_budget(budget: list[int], amount: int) -> None:
    budget[0] -= amount
    if budget[0] < 0:
        raise _CaptureLimit("Diagnostic structured-data byte limit exceeded.")


def _bounded_text(value: str, max_bytes: int) -> tuple[str, bool]:
    encoded = value.encode("utf-8")
    if len(encoded) <= max_bytes:
        return value, False
    return encoded[:max_bytes].decode("utf-8", errors="ignore"), True


def _snapshot_payload(snapshot: DiagnosticRunSnapshot) -> dict[str, Any]:
    return {
        "schema_version": snapshot.schema_version,
        "run_id": snapshot.run_id,
        "collection_status": snapshot.collection_status,
        "created_at": snapshot.created_at.isoformat(),
        "expires_at": snapshot.expires_at.isoformat(),
        "truncated": snapshot.truncated,
        "stages": list(snapshot.stages),
    }


def canonical_snapshot_json(snapshot: DiagnosticRunSnapshot) -> str:
    return json.dumps(
        _snapshot_payload(snapshot),
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    )


def _snapshot_size(snapshot: DiagnosticRunSnapshot) -> int:
    return len(canonical_snapshot_json(snapshot).encode("utf-8"))


def _validate_snapshot(snapshot: DiagnosticRunSnapshot) -> None:
    if snapshot.schema_version != DIAGNOSTIC_SCHEMA_VERSION:
        raise ValueError("Unsupported diagnostic schema version.")
    if len(snapshot.stages) > MAX_STAGES:
        raise ValueError("Diagnostic stage limit exceeded.")
    if _snapshot_size(snapshot) > MAX_RUN_BYTES:
        raise ValueError("Diagnostic run byte limit exceeded.")
    for value in _walk_strings(_snapshot_payload(snapshot)):
        if len(value.encode("utf-8")) > MAX_TEXT_BYTES:
            raise ValueError("Diagnostic text field byte limit exceeded.")


def _walk_strings(value: Any) -> Iterator[str]:
    if isinstance(value, str):
        yield value
    elif isinstance(value, Mapping):
        for key, item in value.items():
            yield str(key)
            yield from _walk_strings(item)
    elif isinstance(value, (list, tuple)):
        for item in value:
            yield from _walk_strings(item)


__all__ = [
    "DIAGNOSTIC_SCHEMA_VERSION",
    "DIAGNOSTIC_TTL",
    "MAX_DEPLOYMENT_ROWS",
    "MAX_PROCESS_COLLECTORS",
    "MAX_RUN_BYTES",
    "MAX_STAGES",
    "MAX_TEXT_BYTES",
    "DiagnosticCollector",
    "DiagnosticRepository",
    "DiagnosticRunSnapshot",
    "DiagnosticStore",
    "InMemoryDiagnosticRepository",
    "canonical_snapshot_json",
]
