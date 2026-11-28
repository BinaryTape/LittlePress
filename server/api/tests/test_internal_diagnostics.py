from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import Event, Lock
import time
from typing import Any

import pytest
from fastapi.testclient import TestClient
from fastapi.routing import APIRoute
from littlepress_foundation.contracts import GenerateRequest, GenerationEvent

from littlepress_api.api.auth import STUDIO_PRINCIPAL, require_principal
from littlepress_api.core.config import Settings
from littlepress_api.runs.diagnostics import (
    MAX_STAGES,
    DiagnosticCollector,
    DiagnosticRunSnapshot,
    DiagnosticStore,
    InMemoryDiagnosticRepository,
)
from littlepress_api.runs.models import UsageSummary
from littlepress_api.runs.repository import InMemoryGenerationRepository, RunSnapshot
from littlepress_api.runs.service import GenerationService
from littlepress_api.runs.store import GenerationStore, Principal
from littlepress_api.main import create_app
from littlepress_generation import DiagnosticCheckpoint
from littlepress_generation import InferenceSettings

from test_live_model_wiring import (
    FakeChatCompletions,
    TOKEN as LIVE_TOKEN,
    _answered,
    _body as _live_report_body,
)
from test_report_generations import _body as _report_body
from test_widget_generations import FakeGenerator, _request


PUBLIC_TOKEN = "lp_test_diagnostics_public_0001"


def _settings(*, enabled: bool = True) -> Settings:
    return Settings(token=PUBLIC_TOKEN, internal_diagnostics_enabled=enabled)


def _formal(run_id: str = "run.diagnostic") -> RunSnapshot:
    now = datetime.now(UTC)
    return RunSnapshot(
        run_id=run_id,
        tenant_id=STUDIO_PRINCIPAL.tenant_id,
        project_id=STUDIO_PRINCIPAL.project_id,
        environment=STUDIO_PRINCIPAL.environment,
        idempotency_key=f"key.{run_id}",
        request_hash="hash",
        partial_ui=False,
        engine="offline",
        status="completed",
        created_at=now,
        updated_at=now,
        request={"request_id": f"request.{run_id}"},
        usage=UsageSummary(model_calls=0),
        product="widget",
    )


def _diagnostic(run_id: str = "run.diagnostic") -> DiagnosticRunSnapshot:
    now = datetime.now(UTC)
    return DiagnosticRunSnapshot(
        schema_version=1,
        run_id=run_id,
        collection_status="complete",
        created_at=now,
        expires_at=now + timedelta(hours=24),
        truncated=False,
        stages=(
            {
                "sequence": 1,
                "stage": "model",
                "attempt": 1,
                "outcome": "success",
                "elapsed_ms": 12.5,
                "raw_text": "<lpml />",
                "lpml": "<lpml />",
                "validation": {"valid": True},
                "qa": None,
                "publish_policy": None,
                "timings_ms": {"model": 12.5},
                "auxiliary_run_id": None,
                "check_error": None,
                "error_code": None,
            },
        ),
    )


def _settled_diagnostic(client: TestClient, run_id: str, token: str = PUBLIC_TOKEN) -> Any:
    for _ in range(100):
        response = client.get(
            f"/internal/diagnostics/runs/{run_id}",
            headers={"Authorization": f"Bearer {token}"},
        )
        if response.json().get("collection_status") != "collecting":
            return response
        time.sleep(0.01)
    return response


def test_enabled_diagnostics_live_in_this_process_like_the_runs() -> None:
    app = create_app(_settings(), repository=InMemoryGenerationRepository())
    assert isinstance(app.state.diagnostic_repository, InMemoryDiagnosticRepository)


def test_the_enablement_name_is_exact_and_read_from_the_secret_files_too(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("LITTLEPRESS_CLOUD_INTERNAL_DIAGNOSTICS_ENABLED", "true")
    monkeypatch.setenv("INTERNAL_DIAGNOSTICS_ENABLED", "true")
    assert Settings().internal_diagnostics_enabled is False
    monkeypatch.setenv("LITTLEPRESS_INTERNAL_DIAGNOSTICS_ENABLED", "true")
    assert Settings().internal_diagnostics_enabled is True
    monkeypatch.delenv("LITTLEPRESS_INTERNAL_DIAGNOSTICS_ENABLED")
    (tmp_path / "LITTLEPRESS_INTERNAL_DIAGNOSTICS_ENABLED").write_text("true")
    monkeypatch.setenv("LITTLEPRESS_SECRETS_DIR", str(tmp_path))
    assert Settings().internal_diagnostics_enabled is True


def test_collector_bounds_text_stage_count_total_rows_and_late_writes() -> None:
    header = _diagnostic()
    collector = DiagnosticCollector(header)
    collector.record(DiagnosticCheckpoint(stage="model", raw_text="字" * 100_000))
    for sequence in range(MAX_STAGES - 1):
        collector.record(DiagnosticCheckpoint(stage=f"stage-{sequence}"))
    collector.record(DiagnosticCheckpoint(stage="one-too-many"))
    sealed = collector.seal("complete")
    collector.record(DiagnosticCheckpoint(stage="late-worker-write"))

    assert len(sealed.stages) == MAX_STAGES
    assert sealed.truncated is True
    assert len(sealed.stages[0]["raw_text"].encode("utf-8")) <= 256 * 1024
    assert all(stage["stage"] != "late-worker-write" for stage in collector.snapshot().stages)

    repository = InMemoryDiagnosticRepository(max_rows=1)
    assert repository.admit(_diagnostic("run.one")) is True
    assert repository.admit(_diagnostic("run.two")) is False

    structured = DiagnosticCollector(_diagnostic("run.structured"))
    structured.record(
        DiagnosticCheckpoint(
            stage="structured",
            validation={"items": ["x" * (256 * 1024) for _ in range(12)]},
        )
    )
    structured_snapshot = structured.snapshot()
    assert structured_snapshot.truncated is True
    assert structured_snapshot.stages[0]["validation"] is None


def test_process_collector_limit_is_sixteen() -> None:
    async def exercise() -> None:
        repository = InMemoryDiagnosticRepository()
        store = DiagnosticStore(repository, enabled=True)
        collectors = []
        for index in range(17):
            prepared = store.prepare(run_id=f"run.{index}")
            collectors.append(await store.admit(prepared))
        assert sum(item is not None for item in collectors) == 16
        for collector in collectors:
            sealed = store.seal(collector, complete=True)
            await store.persist_sealed(sealed)

    asyncio.run(exercise())


def test_unchanged_checkpoints_skip_snapshot_copy_and_repository_save(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class _CountingRepository(InMemoryDiagnosticRepository):
        def __init__(self) -> None:
            super().__init__()
            self.save_calls = 0

        def save(self, snapshot: DiagnosticRunSnapshot) -> bool:
            self.save_calls += 1
            return super().save(snapshot)

    async def exercise() -> None:
        repository = _CountingRepository()
        store = DiagnosticStore(repository, enabled=True)
        collector = await store.admit(store.prepare(run_id="run.versioned"))
        assert collector is not None

        import littlepress_api.runs.diagnostics as diagnostics_module

        real_deepcopy = diagnostics_module.__dict__["deepcopy"]
        copy_calls = 0

        def counted_deepcopy(value: Any) -> Any:
            nonlocal copy_calls
            copy_calls += 1
            return real_deepcopy(value)

        monkeypatch.setattr(diagnostics_module, "deepcopy", counted_deepcopy)
        for _ in range(5):
            await store.checkpoint(collector)
        assert repository.save_calls == 0
        assert copy_calls == 0

        collector.record(DiagnosticCheckpoint(stage="new-stage"))
        copies_after_record = copy_calls
        await store.checkpoint(collector)
        assert repository.save_calls == 1
        assert copy_calls > copies_after_record

        copies_after_save = copy_calls
        for _ in range(5):
            await store.checkpoint(collector)
        assert repository.save_calls == 1
        assert copy_calls == copies_after_save

        for index in range(MAX_STAGES - 1):
            collector.record(DiagnosticCheckpoint(stage=f"stage-{index}"))
        await store.checkpoint(collector)
        assert repository.save_calls == 2

        # The first rejected stage changes only `truncated`. That state still needs one
        # write even though the stored stage list cannot grow.
        collector.record(DiagnosticCheckpoint(stage="one-too-many"))
        await store.checkpoint(collector)
        assert repository.save_calls == 3
        stored = repository.find("run.versioned", now=datetime.now(UTC))
        assert stored is not None
        assert stored.truncated is True
        assert len(stored.stages) == MAX_STAGES

        copies_after_truncation = copy_calls
        await store.checkpoint(collector)
        assert repository.save_calls == 3
        assert copy_calls == copies_after_truncation

        sealed = store.seal(collector, complete=True)
        await store.persist_sealed(sealed)
        assert repository.save_calls == 4

    asyncio.run(exercise())


def test_checkpoint_does_not_mark_a_later_collector_version_as_saved() -> None:
    class _BlockingRepository(InMemoryDiagnosticRepository):
        def __init__(self) -> None:
            super().__init__()
            self.started = Event()
            self.release = Event()
            self.save_calls = 0

        def save(self, snapshot: DiagnosticRunSnapshot) -> bool:
            self.save_calls += 1
            if self.save_calls == 1:
                self.started.set()
                assert self.release.wait(timeout=1)
            return super().save(snapshot)

    async def exercise() -> None:
        repository = _BlockingRepository()
        store = DiagnosticStore(repository, enabled=True)
        collector = await store.admit(store.prepare(run_id="run.version-race"))
        assert collector is not None

        collector.record(DiagnosticCheckpoint(stage="first"))
        first_write = asyncio.create_task(store.checkpoint(collector))
        assert await asyncio.to_thread(repository.started.wait, 1)
        collector.record(DiagnosticCheckpoint(stage="second"))
        repository.release.set()
        await first_write

        await store.checkpoint(collector)
        stored = repository.find("run.version-race", now=datetime.now(UTC))
        assert repository.save_calls == 2
        assert stored is not None
        assert [stage["stage"] for stage in stored.stages] == ["first", "second"]

        await store.persist_sealed(store.seal(collector, complete=True))

    asyncio.run(exercise())


def test_formal_cancellation_precedes_blocked_diagnostic_save_and_late_write_cannot_regress() -> None:
    class _BlockingRepository(InMemoryDiagnosticRepository):
        def __init__(self) -> None:
            super().__init__()
            self.started = Event()
            self.release = Event()
            self.finished = Event()
            self.results: list[tuple[str, bool]] = []

        def save(self, snapshot: DiagnosticRunSnapshot) -> bool:
            blocked = snapshot.collection_status == "collecting" and not self.started.is_set()
            if blocked:
                self.started.set()
                assert self.release.wait(timeout=2)
            result = super().save(snapshot)
            self.results.append((snapshot.collection_status, result))
            if blocked:
                self.finished.set()
            return result

        def mark_incomplete(self, snapshot: DiagnosticRunSnapshot) -> bool:
            result = super().mark_incomplete(snapshot)
            self.results.append((snapshot.collection_status, result))
            return result

    class _ObservedFormalRepository(InMemoryGenerationRepository):
        def __init__(self) -> None:
            super().__init__()
            self.cancelled = Event()

        def save_run(self, snapshot: RunSnapshot) -> None:
            super().save_run(snapshot)
            if snapshot.status == "cancelled":
                self.cancelled.set()

    async def exercise() -> None:
        formal_repository = _ObservedFormalRepository()
        formal_store = GenerationStore(repository=formal_repository)
        diagnostic_repository = _BlockingRepository()
        diagnostic_store = DiagnosticStore(diagnostic_repository, enabled=True)
        service = GenerationService(
            formal_store,
            _DiagnosticFakeGenerator(),
            diagnostic_store=diagnostic_store,
        )
        principal = Principal(
            tenant_id="tenant.one",
            project_id="project.one",
            environment="test",
            allowed_catalogs=frozenset(),
        )
        record, _ = await formal_store.create_or_get(
            run_id="run.cancelled-writer",
            principal=principal,
            idempotency_key="cancelled-writer",
            request=GenerateRequest.model_validate(_request()),
        )

        running = asyncio.create_task(service.run(record.run_id))
        assert await asyncio.to_thread(diagnostic_repository.started.wait, 1)
        running.cancel()

        # The formal cancelled event is stored while the older collecting save is blocked.
        assert await asyncio.to_thread(formal_repository.cancelled.wait, 1)
        for _ in range(100):
            if record.status == "cancelled":
                break
            await asyncio.sleep(0)
        assert not diagnostic_repository.finished.is_set()
        assert record.status == "cancelled"
        with pytest.raises(asyncio.CancelledError):
            await running

        terminal = diagnostic_repository.find(record.run_id, now=datetime.now(UTC))
        assert terminal is not None and terminal.collection_status == "incomplete"

        diagnostic_repository.release.set()
        assert await asyncio.to_thread(diagnostic_repository.finished.wait, 1)
        after_late_write = diagnostic_repository.find(record.run_id, now=datetime.now(UTC))
        assert after_late_write is not None
        assert after_late_write.collection_status == "incomplete"
        assert sorted(diagnostic_repository.results) == [
            ("collecting", False),
            ("incomplete", True),
        ]

    asyncio.run(exercise())


class _CooperativeDiagnosticGenerator(FakeGenerator):
    async def generate_with_diagnostics(
        self,
        request: GenerateRequest,
        *,
        diagnostic_sink: Any,
        run_id: str | None = None,
        cancellation: Any = None,
        **_kwargs: Any,
    ) -> Any:
        assert run_id is not None
        assert cancellation is not None
        diagnostic_sink.record(DiagnosticCheckpoint(stage="before-cancel"))
        yield GenerationEvent(
            contract_version="1.0",
            event="started",
            request_id=request.request_id,
            run_id=run_id,
            sequence=0,
            stage="started",
        )
        while not cancellation.cancelled:
            await asyncio.sleep(0)
        yield GenerationEvent(
            contract_version="1.0",
            event="cancelled",
            request_id=request.request_id,
            run_id=run_id,
            sequence=1,
            stage="cancelled",
        )


def test_cancel_route_is_not_blocked_by_diagnostic_checkpoint() -> None:
    class _BlockingRepository(InMemoryDiagnosticRepository):
        def __init__(self) -> None:
            super().__init__()
            self.started = Event()
            self.release = Event()
            self.finished = Event()
            self.cancelled_written = Event()

        def save(self, snapshot: DiagnosticRunSnapshot) -> bool:
            blocked = snapshot.collection_status == "collecting" and not self.started.is_set()
            if blocked:
                self.started.set()
                assert self.release.wait(timeout=2)
            result = super().save(snapshot)
            if blocked:
                self.finished.set()
            return result

        def mark_incomplete(self, snapshot: DiagnosticRunSnapshot) -> bool:
            result = super().mark_incomplete(snapshot)
            self.cancelled_written.set()
            return result

    diagnostic_repository = _BlockingRepository()
    app = create_app(
        _settings(),
        generator=_CooperativeDiagnosticGenerator(),
        repository=InMemoryGenerationRepository(),
        diagnostic_repository=diagnostic_repository,
    )
    headers = {
        "Authorization": f"Bearer {PUBLIC_TOKEN}",
        "Idempotency-Key": "cooperative-diagnostic-cancel",
        "Prefer": "respond-async",
    }
    with TestClient(app) as client:
        created = client.post("/v1/widget-generations", json=_request(), headers=headers)
        run_id = created.json()["run_id"]
        assert created.status_code == 202
        assert diagnostic_repository.started.wait(timeout=1)

        started = time.monotonic()
        cancelled = client.post(
            f"/v1/widget-generations/{run_id}/cancel",
            headers={"Authorization": f"Bearer {PUBLIC_TOKEN}"},
        )
        assert cancelled.status_code == 200
        for _ in range(100):
            formal = client.get(
                f"/v1/widget-generations/{run_id}",
                headers={"Authorization": f"Bearer {PUBLIC_TOKEN}"},
            )
            if formal.json()["status"] == "cancelled":
                break
            time.sleep(0.005)
        assert time.monotonic() - started < 0.75
        assert formal.json()["status"] == "cancelled"
        assert not diagnostic_repository.finished.is_set()
        # Formal cancellation is deliberately visible before best-effort diagnostics.
        assert diagnostic_repository.cancelled_written.wait(timeout=1)
        terminal = diagnostic_repository.find(run_id, now=datetime.now(UTC))
        assert terminal is not None
        assert terminal.collection_status == "incomplete"

        diagnostic_repository.release.set()
        assert diagnostic_repository.finished.wait(timeout=1)
        after_late_write = diagnostic_repository.find(run_id, now=datetime.now(UTC))
        assert after_late_write is not None
        assert after_late_write.collection_status == "incomplete"


def test_cancel_route_during_admission_cannot_leave_a_collecting_row() -> None:
    class _BlockingAdmissionRepository(InMemoryDiagnosticRepository):
        def __init__(self) -> None:
            super().__init__()
            self.started = Event()
            self.release = Event()
            self.finished = Event()
            self.cancelled_written = Event()

        def admit(self, snapshot: DiagnosticRunSnapshot) -> bool:
            self.started.set()
            assert self.release.wait(timeout=2)
            result = super().admit(snapshot)
            self.finished.set()
            return result

        def mark_incomplete(self, snapshot: DiagnosticRunSnapshot) -> bool:
            result = super().mark_incomplete(snapshot)
            self.cancelled_written.set()
            return result

    diagnostic_repository = _BlockingAdmissionRepository()
    app = create_app(
        _settings(),
        generator=_CooperativeDiagnosticGenerator(),
        repository=InMemoryGenerationRepository(),
        diagnostic_repository=diagnostic_repository,
    )
    headers = {
        "Authorization": f"Bearer {PUBLIC_TOKEN}",
        "Idempotency-Key": "cooperative-admission-cancel",
        "Prefer": "respond-async",
    }
    with TestClient(app) as client:
        created = client.post("/v1/widget-generations", json=_request(), headers=headers)
        run_id = created.json()["run_id"]
        assert created.status_code == 202
        assert diagnostic_repository.started.wait(timeout=1)

        client.post(
            f"/v1/widget-generations/{run_id}/cancel",
            headers={"Authorization": f"Bearer {PUBLIC_TOKEN}"},
        )
        for _ in range(100):
            formal = client.get(
                f"/v1/widget-generations/{run_id}",
                headers={"Authorization": f"Bearer {PUBLIC_TOKEN}"},
            )
            if formal.json()["status"] == "cancelled":
                break
            time.sleep(0.005)
        assert formal.json()["status"] == "cancelled"
        # Formal cancellation is deliberately visible before best-effort diagnostics.
        assert diagnostic_repository.cancelled_written.wait(timeout=1)
        terminal = diagnostic_repository.find(run_id, now=datetime.now(UTC))
        assert terminal is not None
        assert terminal.collection_status == "incomplete"

        diagnostic_repository.release.set()
        assert diagnostic_repository.finished.wait(timeout=1)
        after_late_admission = diagnostic_repository.find(run_id, now=datetime.now(UTC))
        assert after_late_admission is not None
        assert after_late_admission.collection_status == "incomplete"


def test_terminal_event_persists_one_final_diagnostic_snapshot() -> None:
    class _CountingRepository(InMemoryDiagnosticRepository):
        def __init__(self) -> None:
            super().__init__()
            self.snapshots: list[DiagnosticRunSnapshot] = []

        def save(self, snapshot: DiagnosticRunSnapshot) -> bool:
            self.snapshots.append(snapshot)
            return super().save(snapshot)

    class _TerminalCheckpointGenerator(FakeGenerator):
        async def generate_with_diagnostics(
            self, request: GenerateRequest, *, diagnostic_sink: Any, **kwargs: Any
        ) -> Any:
            diagnostic_sink.record(DiagnosticCheckpoint(stage="started"))
            async for event in self.generate(request, **kwargs):
                if event.event == "completed":
                    diagnostic_sink.record(DiagnosticCheckpoint(stage="terminal"))
                yield event

    async def exercise() -> None:
        repository = _CountingRepository()
        formal_store = GenerationStore(repository=InMemoryGenerationRepository())
        service = GenerationService(
            formal_store,
            _TerminalCheckpointGenerator(),
            diagnostic_store=DiagnosticStore(repository, enabled=True),
        )
        record, _ = await formal_store.create_or_get(
            run_id="run.single-terminal-write",
            principal=Principal(
                tenant_id="tenant.one",
                project_id="project.one",
                environment="test",
                allowed_catalogs=frozenset(),
            ),
            idempotency_key="single-terminal-write",
            request=GenerateRequest.model_validate(_request()),
        )

        await service.run(record.run_id)

        assert [item.collection_status for item in repository.snapshots] == [
            "collecting",
            "complete",
        ]
        assert [stage["stage"] for stage in repository.snapshots[-1].stages] == [
            "started",
            "terminal",
        ]

    asyncio.run(exercise())


def test_terminal_event_drains_the_generator_after_persisting_diagnostics() -> None:
    class _ObservedGenerator(FakeGenerator):
        exhausted = False

        async def generate_with_diagnostics(
            self, request: GenerateRequest, *, diagnostic_sink: Any, **kwargs: Any
        ) -> Any:
            async for event in self.generate(request, **kwargs):
                yield event
            self.exhausted = True

    async def exercise() -> None:
        generator = _ObservedGenerator()
        formal_store = GenerationStore(repository=InMemoryGenerationRepository())
        service = GenerationService(
            formal_store,
            generator,
            diagnostic_store=DiagnosticStore(
                InMemoryDiagnosticRepository(), enabled=True
            ),
        )
        record, _ = await formal_store.create_or_get(
            run_id="run.terminal-drains-generator",
            principal=Principal(
                tenant_id="tenant.one",
                project_id="project.one",
                environment="test",
                allowed_catalogs=frozenset(),
            ),
            idempotency_key="terminal-drains-generator",
            request=GenerateRequest.model_validate(_request()),
        )

        await service.run(record.run_id)

        assert generator.exhausted is True

    asyncio.run(exercise())


def test_sixteen_cancelled_runs_finish_while_four_diagnostic_writers_remain_blocked() -> None:
    class _FourBlockedWriters(InMemoryDiagnosticRepository):
        def __init__(self) -> None:
            super().__init__()
            self.lock = Lock()
            self.release = Event()
            self.all_admitted = Event()
            self.four_blocked = Event()
            self.four_finished = Event()
            self.admitted = 0
            self.active = 0
            self.finished = 0
            self.peak = 0

        def admit(self, snapshot: DiagnosticRunSnapshot) -> bool:
            result = super().admit(snapshot)
            if result:
                with self.lock:
                    self.admitted += 1
                    if self.admitted == 16:
                        self.all_admitted.set()
            return result

        def save(self, snapshot: DiagnosticRunSnapshot) -> bool:
            if snapshot.collection_status != "collecting":
                return super().save(snapshot)
            with self.lock:
                self.active += 1
                self.peak = max(self.peak, self.active)
                if self.active == 4:
                    self.four_blocked.set()
            assert self.release.wait(timeout=3)
            try:
                return super().save(snapshot)
            finally:
                with self.lock:
                    self.active -= 1
                    self.finished += 1
                    if self.finished == 4:
                        self.four_finished.set()

    class _FormalRepository(InMemoryGenerationRepository):
        def __init__(self) -> None:
            super().__init__()
            self.lock = Lock()
            self.cancelled: set[str] = set()

        def save_run(self, snapshot: RunSnapshot) -> None:
            super().save_run(snapshot)
            if snapshot.status == "cancelled":
                with self.lock:
                    self.cancelled.add(snapshot.run_id)

    async def exercise() -> None:
        formal_repository = _FormalRepository()
        formal_store = GenerationStore(repository=formal_repository)
        diagnostic_repository = _FourBlockedWriters()
        service = GenerationService(
            formal_store,
            _DiagnosticFakeGenerator(),
            diagnostic_store=DiagnosticStore(diagnostic_repository, enabled=True),
        )
        principal = Principal(
            tenant_id="tenant.one",
            project_id="project.one",
            environment="test",
            allowed_catalogs=frozenset(),
        )
        records = []
        for index in range(16):
            record, _ = await formal_store.create_or_get(
                run_id=f"run.shutdown.{index}",
                principal=principal,
                idempotency_key=f"shutdown-{index}",
                request=GenerateRequest.model_validate(
                    _request(request_id=f"request.shutdown.{index}")
                ),
            )
            records.append(record)

        running = [asyncio.create_task(service.run(record.run_id)) for record in records]
        assert await asyncio.to_thread(diagnostic_repository.all_admitted.wait, 1)
        assert await asyncio.to_thread(diagnostic_repository.four_blocked.wait, 1)
        assert diagnostic_repository.peak == 4

        started = asyncio.get_running_loop().time()
        for task in running:
            task.cancel()
        try:
            results = await asyncio.wait_for(
                asyncio.gather(*running, return_exceptions=True), timeout=0.75
            )
            elapsed = asyncio.get_running_loop().time() - started
            assert elapsed < 0.75
            assert all(isinstance(result, asyncio.CancelledError) for result in results)
            assert formal_repository.cancelled == {record.run_id for record in records}
            assert all(record.status == "cancelled" for record in records)
            assert not diagnostic_repository.release.is_set()
            for record in records:
                snapshot = diagnostic_repository.find(record.run_id, now=datetime.now(UTC))
                assert snapshot is not None
                assert snapshot.collection_status == "collecting"
        finally:
            diagnostic_repository.release.set()

        assert await asyncio.to_thread(diagnostic_repository.four_finished.wait, 1)
        await asyncio.sleep(0)
        assert diagnostic_repository.peak == 4

    asyncio.run(exercise())


def test_private_route_is_behind_the_token_and_never_enters_openapi() -> None:
    formal_repository = InMemoryGenerationRepository()
    formal_repository.save_run(_formal())
    diagnostic_repository = InMemoryDiagnosticRepository()
    assert diagnostic_repository.admit(_diagnostic())
    app = create_app(
        _settings(),
        repository=formal_repository,
        diagnostic_repository=diagnostic_repository,
    )
    private_route = next(
        route
        for route in app.routes
        if isinstance(route, APIRoute)
        and route.path == "/internal/diagnostics/runs/{run_id}"
    )
    assert require_principal in {
        dependency.call for dependency in private_route.dependant.dependencies
    }

    with TestClient(app) as client:
        paths = app.openapi()["paths"]
        assert "/internal/diagnostics/runs/{run_id}" not in paths

        unauthenticated = [
            client.get("/internal/diagnostics/runs/run.diagnostic"),
            client.get(
                "/internal/diagnostics/runs/run.diagnostic",
                headers={"Authorization": "Bearer wrong-diagnostic-token"},
            ),
        ]
        assert [item.status_code for item in unauthenticated] == [401, 401]
        missing = client.get(
            "/internal/diagnostics/runs/run.missing",
            headers={"Authorization": f"Bearer {PUBLIC_TOKEN}"},
        )
        assert missing.status_code == 404
        assert missing.json()["error"]["message"] == "Not found."
        assert missing.headers["cache-control"] == "no-store"

        response = client.get(
            "/internal/diagnostics/runs/run.diagnostic",
            headers={"Authorization": f"Bearer {PUBLIC_TOKEN}"},
        )

    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "schema_version": 1,
        "run_id": "run.diagnostic",
        "run_status": "completed",
        "availability": "available",
        "collection_status": "complete",
        "expires_at": response.json()["expires_at"],
        "truncated": False,
        "stages": [dict(_diagnostic().stages[0])],
        "usage": {
            "provider": None,
            "model": None,
            "input_tokens": 0,
            "output_tokens": 0,
            "reasoning_tokens": None,
            "estimated_cost_usd": 0.0,
            "model_calls": 0,
        },
    }


def test_formal_run_without_diagnostics_is_available_as_honest_unavailable() -> None:
    formal_repository = InMemoryGenerationRepository()
    formal_repository.save_run(_formal())
    app = create_app(
        _settings(),
        repository=formal_repository,
        diagnostic_repository=InMemoryDiagnosticRepository(),
    )
    with TestClient(app) as client:
        response = client.get(
            "/internal/diagnostics/runs/run.diagnostic",
            headers={"Authorization": f"Bearer {PUBLIC_TOKEN}"},
        )
    assert response.status_code == 200
    assert response.json()["availability"] == "unavailable"
    assert response.json()["collection_status"] == "unavailable"
    assert response.json()["stages"] == []


def test_expired_header_never_returns_raw_stages() -> None:
    class _UncleanedRepository(InMemoryDiagnosticRepository):
        def cleanup_expired(self, *, now: datetime) -> int:
            return 0

    formal_repository = InMemoryGenerationRepository()
    formal_repository.save_run(_formal())
    diagnostic_repository = _UncleanedRepository()
    expired = _diagnostic()
    expired = replace(
        expired,
        created_at=datetime.now(UTC) - timedelta(hours=25),
        expires_at=datetime.now(UTC) - timedelta(hours=1),
    )
    assert diagnostic_repository.admit(expired)
    app = create_app(
        _settings(),
        repository=formal_repository,
        diagnostic_repository=diagnostic_repository,
    )
    with TestClient(app) as client:
        response = client.get(
            "/internal/diagnostics/runs/run.diagnostic",
            headers={"Authorization": f"Bearer {PUBLIC_TOKEN}"},
        )
    assert response.status_code == 200
    assert response.json()["availability"] == "expired"
    assert response.json()["collection_status"] == "unavailable"
    assert response.json()["stages"] == []


class _DiagnosticFakeGenerator(FakeGenerator):
    def __init__(self) -> None:
        self.diagnostic_calls = 0

    def generate_with_diagnostics(
        self, request: Any, *, diagnostic_sink: Any, **kwargs: Any
    ) -> Any:
        self.diagnostic_calls += 1
        diagnostic_sink.record(
            DiagnosticCheckpoint(
                stage="fake_model", attempt=1, outcome="success", raw_text="safe output"
            )
        )
        return self.generate(request, **kwargs)


class _PartiallySupportedDiagnosticFakeGenerator(_DiagnosticFakeGenerator):
    diagnostics_supported = False


def test_service_collects_capable_generators_and_marks_plain_fakes_incomplete() -> None:
    for generator, expected_status, expected_stage_count in (
        (_DiagnosticFakeGenerator(), "complete", 1),
        (_PartiallySupportedDiagnosticFakeGenerator(), "incomplete", 1),
        (FakeGenerator(), "incomplete", 0),
    ):
        formal_repository = InMemoryGenerationRepository()
        diagnostic_repository = InMemoryDiagnosticRepository()
        app = create_app(
            _settings(),
            generator=generator,
            repository=formal_repository,
            diagnostic_repository=diagnostic_repository,
        )
        with TestClient(app) as client:
            created = client.post(
                "/v1/widget-generations",
                json=_request(),
                headers={
                    "Authorization": f"Bearer {PUBLIC_TOKEN}",
                    "Idempotency-Key": f"diagnostics-{expected_status}",
                },
            )
            assert created.status_code == 200, created.text
            diagnostic = _settled_diagnostic(client, created.json()["run_id"])
        assert diagnostic.status_code == 200
        assert diagnostic.json()["collection_status"] == expected_status
        assert len(diagnostic.json()["stages"]) == expected_stage_count


def test_idempotent_replay_does_not_recollect() -> None:
    generator = _DiagnosticFakeGenerator()
    app = create_app(
        _settings(),
        generator=generator,
        repository=InMemoryGenerationRepository(),
        diagnostic_repository=InMemoryDiagnosticRepository(),
    )
    headers = {
        "Authorization": f"Bearer {PUBLIC_TOKEN}",
        "Idempotency-Key": "diagnostics-replay",
    }
    with TestClient(app) as client:
        first = client.post("/v1/widget-generations", json=_request(), headers=headers)
        replay = client.post("/v1/widget-generations", json=_request(), headers=headers)
        diagnostic = _settled_diagnostic(client, first.json()["run_id"])
    assert replay.json()["run_id"] == first.json()["run_id"]
    assert generator.diagnostic_calls == 1
    assert len(diagnostic.json()["stages"]) == 1


@pytest.mark.parametrize(
    "path,body",
    [
        ("/v1/widget-generations?engine=offline", _request()),
        ("/v1/report-generations?engine=offline", _report_body()),
    ],
)
def test_real_offline_generators_expose_per_call_diagnostics(
    path: str, body: dict[str, Any]
) -> None:
    app = create_app(
        _settings(),
        inference=InferenceSettings.model_construct(),
        repository=InMemoryGenerationRepository(),
        diagnostic_repository=InMemoryDiagnosticRepository(),
    )
    with TestClient(app) as client:
        created = client.post(
            path,
            json=body,
            headers={
                "Authorization": f"Bearer {PUBLIC_TOKEN}",
                "Idempotency-Key": f"offline-{path}",
            },
        )
        assert created.status_code == 200, created.text
        diagnostic = _settled_diagnostic(client, created.json()["run_id"])
    assert diagnostic.status_code == 200
    assert diagnostic.json()["collection_status"] == "complete"
    assert diagnostic.json()["stages"]


def test_model_factory_diagnostics_use_the_selected_fake_provider(
    tmp_path: Path,
) -> None:
    fake = FakeChatCompletions([_answered()])
    settings = Settings(token=LIVE_TOKEN, internal_diagnostics_enabled=True)
    app = create_app(
        settings,
        inference=fake.inference(),
        repository=InMemoryGenerationRepository(),
        diagnostic_repository=InMemoryDiagnosticRepository(),
    )
    try:
        with TestClient(app) as client:
            created = client.post(
                "/v1/report-generations",
                json=_live_report_body(),
                headers={
                    "Authorization": f"Bearer {LIVE_TOKEN}",
                    "Idempotency-Key": "diagnostic-model-factory",
                },
            )
            assert created.status_code == 200, created.text
            diagnostic = _settled_diagnostic(client, created.json()["run_id"], LIVE_TOKEN)
    finally:
        fake.server.shutdown()
        fake.server.server_close()
    assert diagnostic.status_code == 200
    assert diagnostic.json()["collection_status"] == "complete"
    assert any(stage["raw_text"] for stage in diagnostic.json()["stages"])
    assert fake.paths == ["/v1/chat/completions"]
    assert fake.models == ["report-accurate"]


def test_concurrent_runs_keep_selected_models_through_api_core_and_local_provider(
    tmp_path: Path,
) -> None:
    fast_path = "widget-fast"
    accurate_path = "report-accurate"
    fake = FakeChatCompletions(
        [],
        replies_by_model={
            fast_path: [_answered()],
            accurate_path: [_answered()],
        },
    )
    settings = Settings(token=LIVE_TOKEN, internal_diagnostics_enabled=True)
    app = create_app(
        settings,
        inference=fake.inference(),
        repository=InMemoryGenerationRepository(),
        diagnostic_repository=InMemoryDiagnosticRepository(),
    )

    def submit(client: TestClient, token: str, model: str, suffix: str) -> Any:
        return client.post(
            "/v1/report-generations",
            json={**_live_report_body(), "request_id": f"report.{suffix}", "model": model},
            headers={
                "Authorization": f"Bearer {token}",
                "Idempotency-Key": f"diagnostic-{suffix}",
            },
        )

    try:
        with TestClient(app) as client, ThreadPoolExecutor(max_workers=2) as workers:
            pending = [
                workers.submit(
                    submit,
                    client,
                    LIVE_TOKEN,
                    "widget-fast",
                    "project-one-fast",
                ),
                workers.submit(
                    submit,
                    client,
                    LIVE_TOKEN,
                    "report-accurate",
                    "project-two-accurate",
                ),
            ]
            results = [future.result() for future in pending]
            diagnostics = [
                _settled_diagnostic(client, result.json()["run_id"], LIVE_TOKEN)
                for result in results
            ]
    finally:
        fake.server.shutdown()
        fake.server.server_close()

    assert all(result.status_code == 200 for result in results)
    assert {result.json()["usage"]["model"] for result in results} == {
        "widget-fast",
        "report-accurate",
    }
    assert sorted(fake.models) == sorted([fast_path, accurate_path])
    assert all(item.json()["collection_status"] == "complete" for item in diagnostics)
    assert all(any(stage["raw_text"] for stage in item.json()["stages"]) for item in diagnostics)


def test_diagnostic_write_failure_does_not_change_formal_result() -> None:
    class _FailingDiagnosticRepository(InMemoryDiagnosticRepository):
        def save(self, snapshot: DiagnosticRunSnapshot) -> bool:
            raise RuntimeError("private storage failed")

    app = create_app(
        _settings(),
        generator=_DiagnosticFakeGenerator(),
        repository=InMemoryGenerationRepository(),
        diagnostic_repository=_FailingDiagnosticRepository(),
    )
    with TestClient(app) as client:
        response = client.post(
            "/v1/widget-generations",
            json=_request(),
            headers={
                "Authorization": f"Bearer {PUBLIC_TOKEN}",
                "Idempotency-Key": "diagnostics-write-failure",
            },
        )
    assert response.status_code == 200
    assert response.json()["status"] == "completed"


def test_disabled_mode_has_no_route_collection_or_cleanup() -> None:
    diagnostic_repository = InMemoryDiagnosticRepository()
    expired = replace(
        _diagnostic("run.old-disabled"),
        created_at=datetime.now(UTC) - timedelta(hours=25),
        expires_at=datetime.now(UTC) - timedelta(hours=1),
    )
    assert diagnostic_repository.admit(expired)
    app = create_app(
        _settings(enabled=False),
        generator=_DiagnosticFakeGenerator(),
        repository=InMemoryGenerationRepository(),
        diagnostic_repository=diagnostic_repository,
    )
    with TestClient(app) as client:
        created = client.post(
            "/v1/widget-generations",
            json=_request(),
            headers={
                "Authorization": f"Bearer {PUBLIC_TOKEN}",
                "Idempotency-Key": "diagnostics-disabled",
            },
        )
        run_id = created.json()["run_id"]
        response = client.get(f"/internal/diagnostics/runs/{run_id}")
    assert created.status_code == 200
    assert response.status_code == 404
    assert diagnostic_repository.find(run_id, now=datetime.now(UTC)) is None
    assert diagnostic_repository.find("run.old-disabled", now=datetime.now(UTC)) is not None
    assert not any(
        isinstance(route, APIRoute)
        and route.path == "/internal/diagnostics/runs/{run_id}"
        for route in app.routes
    )


def test_disabled_mode_has_no_diagnostic_store() -> None:
    app = create_app(_settings(enabled=False), generator=FakeGenerator())
    assert app.state.diagnostic_repository is None
