"""The in-memory run store stays bounded (docs/architecture/generation-history.md).

A finished run is kept for 24 hours after its last change and at most 500 runs are kept, the
oldest finished ones going first. A run that has not finished is never evicted.
"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi.testclient import TestClient
from littlepress_foundation.contracts import GenerateRequest, UsageSummary

from littlepress_api.core.config import Settings
from littlepress_api.runs.history import purge_loop
from littlepress_api.runs.repository import (
    FINISHED_RUN_TTL,
    MAX_STORED_RUNS,
    InMemoryGenerationRepository,
    RunSnapshot,
)
from littlepress_api.runs.store import GenerationStore, Principal
from littlepress_api.main import create_app
from test_widget_generations import TOKEN, FakeGenerator, _request

NOW = datetime(2026, 10, 22, 12, 0, tzinfo=UTC)
PRINCIPAL = Principal("tenant.bound", "project.bound", "test")


def _run(
    run_id: str,
    *,
    status: str = "completed",
    changed_at: datetime = NOW,
    created_at: datetime | None = None,
) -> RunSnapshot:
    return RunSnapshot(
        run_id=run_id,
        tenant_id=PRINCIPAL.tenant_id,
        project_id=PRINCIPAL.project_id,
        environment=PRINCIPAL.environment,
        idempotency_key=f"key.{run_id}",
        request_hash="hash",
        partial_ui=False,
        engine="offline",
        status=status,  # type: ignore[arg-type]
        created_at=created_at or changed_at - timedelta(seconds=3),
        updated_at=changed_at,
        request={"request_id": f"req.{run_id}", "question": "How did sales do?"},
        usage=UsageSummary(input_tokens=10, output_tokens=5),
    )


CANDIDATES = ("old", "fresh", "accepted", "old.running", *(f"run.{index}" for index in range(5)))


def _ids(repository: InMemoryGenerationRepository) -> set[str]:
    return {run_id for run_id in CANDIDATES if repository.find_run(run_id) is not None}


def test_the_defaults_are_a_day_and_five_hundred_runs() -> None:
    assert FINISHED_RUN_TTL == timedelta(hours=24)
    assert MAX_STORED_RUNS == 500


def test_finished_runs_older_than_a_day_go_and_unfinished_ones_stay() -> None:
    repository = InMemoryGenerationRepository()
    repository.save_run(_run("old", changed_at=NOW - timedelta(hours=25)))
    repository.save_run(_run("fresh", changed_at=NOW - timedelta(hours=23)))
    repository.save_run(_run("old.running", status="running", changed_at=NOW - timedelta(days=9)))
    repository.save_run(_run("accepted", status="accepted", changed_at=NOW - timedelta(days=9)))

    assert repository.evict(now=NOW) == ("old",)
    assert _ids(repository) == {"fresh", "old.running", "accepted"}
    # The key of an evicted run is free again; a replay with it starts a new run.
    assert repository.find_by_idempotency(
        tenant_id=PRINCIPAL.tenant_id, project_id=PRINCIPAL.project_id,
        environment=PRINCIPAL.environment, idempotency_key="key.old",
    ) is None


def test_the_last_change_counts_not_the_creation() -> None:
    """A Widget refreshed an hour ago was created two days ago; it is still in use."""
    repository = InMemoryGenerationRepository()
    repository.save_run(
        _run("fresh", changed_at=NOW - timedelta(hours=1), created_at=NOW - timedelta(days=2))
    )
    assert repository.evict(now=NOW) == ()


def test_beyond_the_cap_the_oldest_finished_runs_go_first() -> None:
    repository = InMemoryGenerationRepository(max_runs=3)
    repository.save_run(_run("run.0", changed_at=NOW - timedelta(minutes=50)))
    repository.save_run(_run("run.1", status="running", changed_at=NOW - timedelta(hours=5)))
    repository.save_run(_run("run.2", changed_at=NOW - timedelta(minutes=10)))
    repository.save_run(_run("run.3", changed_at=NOW - timedelta(minutes=30)))
    repository.save_run(_run("run.4", changed_at=NOW - timedelta(minutes=20)))

    # Five runs, three allowed: the two oldest finished go; the older running one stays.
    assert repository.evict(now=NOW) == ("run.0", "run.3")
    assert _ids(repository) == {"run.1", "run.2", "run.4"}
    assert len(repository) == 3


def test_a_cap_full_of_unfinished_runs_evicts_nothing_it_may_not() -> None:
    repository = InMemoryGenerationRepository(max_runs=2)
    for index in range(3):
        repository.save_run(_run(f"run.{index}", status="running"))
    repository.save_run(_run("run.3"))

    assert repository.evict(now=NOW) == ("run.3",)
    assert repository.evict(now=NOW) == ()
    assert len(repository) == 3, "running runs are never evicted, even over the cap"


def test_a_new_run_applies_the_bound_and_the_store_lets_the_evicted_run_go() -> None:
    async def scenario() -> None:
        repository = InMemoryGenerationRepository(max_runs=2)
        store = GenerationStore(repository=repository, clock=lambda: NOW)
        finished = []
        for index in range(2):
            record, _ = await store.create_or_get(
                run_id=f"run.{index}",
                principal=PRINCIPAL,
                idempotency_key=f"key.{index}",
                request=GenerateRequest.model_validate(_request(request_id=f"request.{index}")),
            )
            await store.finalize_unfinished(
                record.run_id, event="failed", code="internal", message="stopped for the test"
            )
            finished.append(record.run_id)
        del record

        await store.create_or_get(
            run_id="run.2",
            principal=PRINCIPAL,
            idempotency_key="key.2",
            request=GenerateRequest.model_validate(_request(request_id="request.2")),
        )
        assert repository.find_run("run.0") is None, "the oldest finished run went"
        assert repository.find_run("run.1") is not None
        assert repository.find_run("run.2") is not None
        assert await store.get("run.0", PRINCIPAL) is None
        # The evicted key is free: the same key starts a new run instead of replaying.
        replayed, created = await store.create_or_get(
            run_id="run.0b",
            principal=PRINCIPAL,
            idempotency_key="key.0",
            request=GenerateRequest.model_validate(_request(request_id="request.0")),
        )
        assert created and replayed.run_id == "run.0b"

    asyncio.run(scenario())


def test_a_consumer_still_holding_an_evicted_record_keeps_reading_it() -> None:
    async def scenario() -> None:
        repository = InMemoryGenerationRepository()
        clock = [NOW]
        store = GenerationStore(repository=repository, clock=lambda: clock[0])
        record, _ = await store.create_or_get(
            run_id="run.held",
            principal=PRINCIPAL,
            idempotency_key="key.held",
            request=GenerateRequest.model_validate(_request()),
        )
        await store.finalize_unfinished(
            record.run_id, event="cancelled", code="cancelled", message="stopped"
        )
        clock[0] = NOW + timedelta(hours=25)
        assert await store.evict_finished_runs() == 1
        # The caller following its events still has the same object and its events.
        assert store.find("run.held") is record
        assert record.events[-1].event == "cancelled"
        del record

    asyncio.run(scenario())


def test_the_sweep_evicts_while_idle_survives_a_failure_and_stops_when_asked() -> None:
    calls: list[str] = []

    async def evict() -> int:
        calls.append("sweep")
        if len(calls) == 1:
            raise RuntimeError("storage down")
        return 0

    async def run() -> None:
        stop = asyncio.Event()
        task = asyncio.create_task(purge_loop(evict, stop, interval=0.01))
        while len(calls) < 3:
            await asyncio.sleep(0.005)
        stop.set()
        await task

    asyncio.run(run())
    assert len(calls) >= 3


def test_the_app_bounds_its_store_end_to_end() -> None:
    repository = InMemoryGenerationRepository(max_runs=2)
    settings = Settings(
        token=TOKEN
    )
    app = create_app(settings, generator=FakeGenerator(), repository=repository)
    headers: dict[str, Any] = {"Authorization": f"Bearer {TOKEN}"}
    with TestClient(app) as client:
        run_ids = []
        for index in range(4):
            response = client.post(
                "/v1/widget-generations",
                json=_request(request_id=f"request.bound.{index}"),
                headers={**headers, "Idempotency-Key": f"bound-{index}"},
            )
            assert response.status_code == 200, response.text
            run_ids.append(response.json()["run_id"])
        assert len(repository) == 2
        assert client.get(f"/v1/widget-generations/{run_ids[0]}", headers=headers).status_code == 404
        assert client.get(f"/v1/widget-generations/{run_ids[-1]}", headers=headers).status_code == 200
