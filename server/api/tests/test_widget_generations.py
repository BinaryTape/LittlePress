from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
import json
import threading
from time import monotonic
import time
from typing import Any, Literal
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from littlepress_generation.lpml import compile_surface_ir
from littlepress_foundation.contracts import (
    ArtifactSource,
    GenerateRequest,
    GenerationEvent,
    SurfaceArtifact,
    SurfaceIR,
)
from littlepress_generation import (
    CancellationSignal, GenerationUsage, SurfaceDataUpdate, offline_surface_generator,
)

from littlepress_api.api.auth import STUDIO_PRINCIPAL
from littlepress_api.core.config import Settings
from littlepress_api.runs.service import GenerationService, SurfaceGenerator
from littlepress_api.runs.repository import (
    InMemoryGenerationRepository,
    RunSnapshot,
)
from littlepress_api.runs.store import GenerationStore, Principal
from littlepress_api.main import create_app

from test_partner_api_doc_example import _documented_request
from helpers import assert_event_payloads, stored_runs


TOKEN = "test-project-token-0001"
CATALOG_ID = "https://littlepress.ai/catalogs/base"


def _request(
    *, request_id: str = "request.cloud.1", intent: str = "Show result"
) -> dict[str, object]:
    return {
        "contract_version": "1.0",
        "request_id": request_id,
        "question": intent,
        "data": {"title": "Ready"},
        "actions": {"allowed": [], "required": []},
        "locale": "en",
        "footprint": "medium",
        "state": "success",
        "chrome": {
            "frame": "card",
            "section_dividers": "subtle",
            "item_dividers": "inset",
        },
        "render_target": {
            "protocol": "a2ui",
            "protocol_version": "1.0",
            "catalog": {"id": CATALOG_ID, "version": "0.1"},
            "capabilities": [],
        },
    }


class FakeGenerator:
    async def generate(
        self,
        request: GenerateRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
    ) -> AsyncIterator[GenerationEvent]:
        assert run_id is not None
        yield GenerationEvent(
            contract_version="1.0",
            event="started",
            request_id=request.request_id,
            run_id=run_id,
            sequence=0,
            stage="accepted",
        )
        if cancellation is not None and cancellation.cancelled:
            yield GenerationEvent(
                contract_version="1.0",
                event="cancelled",
                request_id=request.request_id,
                run_id=run_id,
                sequence=1,
                stage="cancelled",
            )
            return
        ir = SurfaceIR.model_validate(
            {
                "contract_version": "1.0",
                "surface_id": f"surface.{run_id.removeprefix('run.')}",
                "catalog": request.render_target.catalog.model_dump(mode="json"),
                "renderer_hints": {"footprint": request.footprint},
                "components": [{"id": "root", "component": "LPText_Default", "text": "Ready"}],
                "data_model": {"title": "Ready"},
                "authoring": {"id": "littlepress.widget-lpml", "version": "0.1"},
            }
        )
        artifact = compile_surface_ir(
            ir,
            request_id=request.request_id,
            run_id=run_id,
            artifact_id=f"artifact.{run_id.removeprefix('run.')}",
            source=ArtifactSource(id="test.fake", version="1"),
        )
        yield GenerationEvent(
            contract_version="1.0",
            event="completed",
            request_id=request.request_id,
            run_id=run_id,
            sequence=1,
            stage="completed",
            artifact=artifact,
        )


def _client() -> TestClient:
    settings = Settings(
        token=TOKEN
    )
    return TestClient(create_app(settings, generator=FakeGenerator()))


def _headers(key: str = "operation-1") -> dict[str, str]:
    """Asynchronous create: answer 202 at once, follow the event stream afterwards."""
    return {
        "Authorization": f"Bearer {TOKEN}",
        "Idempotency-Key": key,
        "Prefer": "respond-async",
    }


def _sync_headers(key: str = "operation-1", **extra: str) -> dict[str, str]:
    """Plain create without Prefer/Accept: waits for the result and answers 200."""
    return {"Authorization": f"Bearer {TOKEN}", "Idempotency-Key": key, **extra}


def test_widget_generation_auth_idempotency_status_and_sse_replay() -> None:
    with _client() as client:
        created = client.post("/v1/widget-generations", json=_request(), headers=_headers())
        assert created.status_code == 202
        run_id = created.json()["run_id"]

        replay = client.post("/v1/widget-generations", json=_request(), headers=_headers())
        assert replay.status_code == 202
        assert replay.json()["run_id"] == run_id

        events = client.get(
            f"/v1/widget-generations/{run_id}/events",
            headers={"Authorization": f"Bearer {TOKEN}", "Last-Event-ID": "0"},
        )
        assert events.status_code == 200
        assert events.headers["content-type"].startswith("text/event-stream")
        assert "id: 1" in events.text
        assert "event: completed" in events.text
        assert "id: 0" not in events.text
        assert_event_payloads(client, "widget", "get", _parse_sse(events.text))

        status = client.get(
            f"/v1/widget-generations/{run_id}",
            headers={"Authorization": f"Bearer {TOKEN}"},
        )
        assert status.status_code == 200
        assert status.json()["status"] == "completed"
        assert status.json()["artifact"]["request_id"] == "request.cloud.1"


def test_widget_generation_rejects_missing_auth_and_conflicts() -> None:
    with _client() as client:
        assert client.post("/v1/widget-generations", json=_request()).status_code == 401
        assert (
            client.post("/v1/widget-generations", json=_request(), headers=_headers()).status_code
            == 202
        )
        conflict = client.post(
            "/v1/widget-generations",
            json=_request(intent="Different"),
            headers=_headers(),
        )
        assert conflict.status_code == 409


def test_usage_is_correlated_without_storing_request_text_in_the_ledger() -> None:
    store = GenerationStore()
    principal = Principal("tenant.alpha", "project.demo", "test", frozenset({CATALOG_ID}))
    request = GenerateRequest.model_validate(_request())
    record, created = asyncio.run(store.create_or_get(
        run_id="run.usage",
        principal=principal,
        idempotency_key="usage-key",
        request=request,
    ))
    assert created
    # Nothing has called a model yet, so there is no provider or model to name.
    assert record.usage.model_dump() == {
        "provider": None,
        "model": None,
        "input_tokens": 0,
        "output_tokens": 0,
        "reasoning_tokens": None,
        "estimated_cost_usd": 0,
        "model_calls": None,
    }
    store.record_usage(
        GenerationUsage(
            "request.cloud.1", "run.usage", "provider", "model", 12, 4, 0.01, 3, model_calls=2
        )
    )
    assert record.usage.model_dump() == {
        "provider": "provider",
        "model": "model",
        "input_tokens": 12,
        "output_tokens": 4,
        "reasoning_tokens": 3,
        "estimated_cost_usd": 0.01,
        "model_calls": 2,
    }


def test_failed_initial_persist_does_not_publish_a_zombie_idempotency_entry() -> None:
    class _FailOnceRepository(InMemoryGenerationRepository):
        def __init__(self) -> None:
            super().__init__()
            self.failures_left = 1

        def save_run(self, snapshot: Any) -> None:
            if self.failures_left:
                self.failures_left -= 1
                raise RuntimeError("storage unavailable")
            super().save_run(snapshot)

    async def scenario() -> None:
        repository = _FailOnceRepository()
        store = GenerationStore(repository=repository)
        principal = Principal(
            "tenant.alpha", "project.demo", "test", frozenset({CATALOG_ID})
        )
        request = GenerateRequest.model_validate(_request())
        with pytest.raises(RuntimeError, match="storage unavailable"):
            await store.create_or_get(
                run_id="run.failed-write",
                principal=principal,
                idempotency_key="retryable-key",
                request=request,
            )
        assert store.find("run.failed-write") is None

        retried, created = await store.create_or_get(
            run_id="run.retry",
            principal=principal,
            idempotency_key="retryable-key",
            request=request,
        )
        assert created
        assert retried.run_id == "run.retry"
        assert len(repository) == 1

    asyncio.run(scenario())


def test_slow_storage_does_not_block_the_asyncio_event_loop() -> None:
    class _SlowRepository(InMemoryGenerationRepository):
        def save_run(self, snapshot: Any) -> None:
            time.sleep(0.25)
            super().save_run(snapshot)

    async def scenario() -> None:
        store = GenerationStore(repository=_SlowRepository())
        principal = Principal(
            "tenant.alpha", "project.demo", "test", frozenset({CATALOG_ID})
        )
        create = asyncio.create_task(
            store.create_or_get(
                run_id="run.slow-storage",
                principal=principal,
                idempotency_key="slow-storage",
                request=GenerateRequest.model_validate(_request()),
            )
        )
        ticks = 0
        deadline = monotonic() + 0.15
        while monotonic() < deadline:
            await asyncio.sleep(0.01)
            ticks += 1
        await create
        assert ticks >= 5, "the loop stopped while synchronous storage was sleeping"

    asyncio.run(scenario())


def test_terminal_storage_failure_becomes_a_persisted_safe_failure() -> None:
    class _FailCompletedOnceRepository(InMemoryGenerationRepository):
        def __init__(self) -> None:
            super().__init__()
            self.failed = False

        def save_run(self, snapshot: Any) -> None:
            if snapshot.status == "completed" and not self.failed:
                self.failed = True
                raise RuntimeError("postgresql://user:secret@private-host/database")
            super().save_run(snapshot)

    repository = _FailCompletedOnceRepository()
    settings = Settings(
        token=TOKEN
    )
    with TestClient(create_app(settings, generator=FakeGenerator(), repository=repository)) as client:
        response = client.post(
            "/v1/widget-generations",
            json=_request(request_id="request.terminal-write"),
            headers=_sync_headers("terminal-write"),
        )
        assert response.status_code == 200
        body = response.json()
        assert body["status"] == "failed"
        assert body["error"]["code"] == "internal"
        assert "secret" not in body["error"]["message"]
        stored = repository.find_run(body["run_id"])
        assert stored is not None
        assert stored.status == "failed"
        assert stored.terminal_event is not None
        assert stored.terminal_event["error"]["code"] == "internal"


def test_cancel_waits_for_slow_running_write_before_persisting_terminal_state() -> None:
    class _PausedRunningRepository(InMemoryGenerationRepository):
        def __init__(self) -> None:
            super().__init__()
            self.running_started = asyncio.Event()
            self.release_running = asyncio.Event()
            self.loop: asyncio.AbstractEventLoop | None = None

        def save_run(self, snapshot: Any) -> None:
            if snapshot.status == "running":
                assert self.loop is not None
                self.loop.call_soon_threadsafe(self.running_started.set)
                future = asyncio.run_coroutine_threadsafe(self.release_running.wait(), self.loop)
                future.result(timeout=3)
            super().save_run(snapshot)

    async def scenario() -> None:
        repository = _PausedRunningRepository()
        repository.loop = asyncio.get_running_loop()
        store = GenerationStore(repository=repository)
        principal = Principal(
            "tenant.alpha", "project.demo", "test", frozenset({CATALOG_ID})
        )
        request = GenerateRequest.model_validate(_request(request_id="request.cancel-write"))
        await store.create_or_get(
            run_id="run.cancel-write",
            principal=principal,
            idempotency_key="cancel-write",
            request=request,
        )
        append = asyncio.create_task(
            store.append_event(
                "run.cancel-write",
                GenerationEvent(
                    contract_version="1.0",
                    event="started",
                    request_id=request.request_id,
                    run_id="run.cancel-write",
                    sequence=0,
                    stage="accepted",
                ),
            )
        )
        await asyncio.wait_for(repository.running_started.wait(), timeout=1)
        append.cancel()
        terminal = asyncio.create_task(
            store.finalize_unfinished(
                "run.cancel-write",
                event="cancelled",
                code="cancelled",
                message="cancelled while storage was slow",
            )
        )
        await asyncio.sleep(0.05)
        assert not terminal.done(), "terminal write passed the still-running older write"
        repository.release_running.set()
        with pytest.raises(asyncio.CancelledError):
            await append
        await terminal

        stored = repository.find_run("run.cancel-write")
        assert stored is not None
        assert stored.status == "cancelled"
        assert stored.terminal_event is not None
        assert stored.terminal_event["event"] == "cancelled"

    asyncio.run(scenario())


def test_create_that_finishes_during_draining_frees_the_key_for_a_retry() -> None:
    """The 503 says retry with the same key, so that retry must start the run."""
    repository = InMemoryGenerationRepository()
    create_started = threading.Event()
    release_create = threading.Event()
    original_save = repository.save_run

    def paused_save(snapshot: RunSnapshot) -> None:
        if snapshot.status == "accepted":
            create_started.set()
            assert release_create.wait(timeout=3)
        original_save(snapshot)

    repository.save_run = paused_save  # type: ignore[method-assign]
    tenant = f"tenant.{uuid4().hex}"
    settings = Settings(
        token=TOKEN
    )
    app = create_app(settings, generator=FakeGenerator(), repository=repository)
    responses: list[Any] = []
    with TestClient(app) as client:
        creator = threading.Thread(
            target=lambda: responses.append(
                client.post(
                    "/v1/widget-generations",
                    json=_request(request_id="request.drain-create"),
                    headers=_headers("drain-create"),
                )
            ),
            daemon=True,
        )
        creator.start()
        assert create_started.wait(timeout=2)
        app.state.begin_draining()
        release_create.set()
        creator.join(timeout=5)
        assert responses and responses[0].status_code == 503
        assert responses[0].json()["error"]["details"][0]["code"] == "draining"
        assert app.state.generations.in_flight == 0
        # The generator pinned at acceptance goes with the discarded run.
        assert app.state.generations._resolved == {}
        assert (
            repository.find_by_idempotency(
                tenant_id=tenant,
                project_id="project.demo",
                environment="test",
                idempotency_key="drain-create",
            )
            is None
        )

    # The retry lands on another instance that shares the same storage.
    retry_repository = repository
    with TestClient(create_app(settings, generator=FakeGenerator(), repository=retry_repository)) as client:
        retried = client.post(
            "/v1/widget-generations",
            json=_request(request_id="request.drain-create"),
            headers=_headers("drain-create"),
        )
        assert retried.status_code == 202
        events = _stream_events(client, retried.json()["run_id"])
        assert events[-1]["event"] == "completed"


def test_cancelled_submit_closes_a_create_that_finished_in_storage() -> None:
    class _PausedCreateRepository(InMemoryGenerationRepository):
        def __init__(self) -> None:
            super().__init__()
            self.started = threading.Event()
            self.release = threading.Event()

        def save_run(self, snapshot: Any) -> None:
            if snapshot.status == "accepted":
                self.started.set()
                assert self.release.wait(timeout=3)
            super().save_run(snapshot)

    async def scenario() -> None:
        repository = _PausedCreateRepository()
        store = GenerationStore(repository=repository)
        service = GenerationService(store, FakeGenerator())
        principal = Principal(
            "tenant.alpha", "project.demo", "test", frozenset({CATALOG_ID})
        )
        submit = asyncio.create_task(
            service.submit(
                GenerateRequest.model_validate(_request()),
                principal,
                "cancelled-submit",
            )
        )
        assert await asyncio.to_thread(repository.started.wait, 1)
        submit.cancel()
        repository.release.set()
        with pytest.raises(asyncio.CancelledError):
            await submit
        assert (
            repository.find_by_idempotency(
                tenant_id=principal.tenant_id,
                project_id=principal.project_id,
                environment=principal.environment,
                idempotency_key="cancelled-submit",
            )
            is None
        )
        # The caller's retry with the same key creates a run that can start.
        record, created = await service.submit(
            GenerateRequest.model_validate(_request()), principal, "cancelled-submit"
        )
        assert created
        assert record.status == "accepted"

    asyncio.run(scenario())


def test_a_same_key_request_that_took_a_discarded_run_sees_it_cancelled() -> None:
    """The narrow race: B takes A's run just before A's request ends and drops it."""

    class _PausedFirstCreateRepository(InMemoryGenerationRepository):
        def __init__(self) -> None:
            super().__init__()
            self.started = threading.Event()
            self.release = threading.Event()

        def save_run(self, snapshot: Any) -> None:
            if snapshot.status == "accepted" and not self.release.is_set():
                self.started.set()
                assert self.release.wait(timeout=3)
            super().save_run(snapshot)

    async def scenario() -> None:
        repository = _PausedFirstCreateRepository()
        store = GenerationStore(repository=repository)
        service = GenerationService(store, FakeGenerator())
        principal = Principal(
            "tenant.alpha", "project.demo", "test", frozenset({CATALOG_ID})
        )
        request = GenerateRequest.model_validate(_request())
        first = asyncio.create_task(service.submit(request, principal, "raced"))
        assert await asyncio.to_thread(repository.started.wait, 1)
        second = asyncio.create_task(service.submit(request, principal, "raced"))
        await asyncio.sleep(0.05)  # The second request now waits for the store lock.
        first.cancel()
        repository.release.set()
        with pytest.raises(asyncio.CancelledError):
            await first
        taken, created = await second
        await asyncio.sleep(0.05)

        assert not created
        # Not a 404: the run the second caller holds still answers, as cancelled.
        found = await store.get(taken.run_id, principal)
        assert found is not None and found.status == "cancelled"
        assert found.events[-1].event == "cancelled"
        # Its next request with the same key starts a new run.
        retried, created_again = await service.submit(request, principal, "raced")
        assert created_again
        assert retried.run_id != taken.run_id

    asyncio.run(scenario())


@pytest.mark.parametrize("terminal", ["failed", "cancelled"])
def test_terminal_event_and_cursor_survive_a_store_restart(terminal: str) -> None:
    repository = InMemoryGenerationRepository()
    principal = STUDIO_PRINCIPAL
    request = GenerateRequest.model_validate(_request(request_id=f"request.{terminal}"))

    async def persist() -> None:
        first = GenerationStore(repository=repository)
        await first.create_or_get(
            run_id=f"run.{terminal}",
            principal=principal,
            idempotency_key=f"terminal-{terminal}",
            request=request,
        )
        await first.append_event(
            f"run.{terminal}",
            GenerationEvent(
                contract_version="1.0",
                event="started",
                request_id=request.request_id,
                run_id=f"run.{terminal}",
                sequence=0,
                stage="accepted",
            ),
        )
        await first.finalize_unfinished(
            f"run.{terminal}",
            event=terminal,  # type: ignore[arg-type]
            code="provider",
            message="preserve this exact failure",
        )

    asyncio.run(persist())
    token = "lp_live_terminal_restart_0001"
    settings = Settings(
        token=token
    )
    headers = {"Authorization": f"Bearer {token}", "Last-Event-ID": "0"}
    with TestClient(create_app(settings, repository=repository)) as client:
        status_response = client.get(f"/v1/widget-generations/run.{terminal}", headers=headers)
        assert status_response.status_code == 200
        assert status_response.json()["status"] == terminal
        if terminal == "failed":
            assert status_response.json()["error"]["code"] == "provider"
            assert status_response.json()["error"]["message"] == "preserve this exact failure"

        stream = client.get(
            f"/v1/widget-generations/run.{terminal}/events", headers=headers
        )
        assert f"event: {terminal}" in stream.text
        assert "id: 1" in stream.text


def _refresh_for_record(record: Any) -> SurfaceDataUpdate:
    artifact = record.artifact
    assert artifact is not None
    return SurfaceDataUpdate(
        update_id=f"update.{record.data_updates + 1}",
        request_id=record.request.request_id,
        run_id=record.run_id,
        surface_id=artifact.surface_id,
        revision=artifact.revision + 1,
        protocol=artifact.model_dump(mode="json")["protocol"],
        catalog=artifact.catalog.model_dump(mode="json"),
        messages=[
            {
                "version": "1.0",
                "updateDataModel": {
                    "surfaceId": artifact.surface_id,
                    "path": "/data",
                    "value": {"title": "Refreshed"},
                },
            }
        ],
        source=artifact.source.model_dump(mode="json"),
    )


def test_concurrent_data_update_revisions_are_persisted_without_duplicates() -> None:
    repository = InMemoryGenerationRepository()
    principal = Principal("tenant.alpha", "project.demo", "test", frozenset({CATALOG_ID}))

    async def scenario() -> None:
        store = GenerationStore(repository=repository)
        record, _ = await store.create_or_get(
            run_id="run.concurrent-updates",
            principal=principal,
            idempotency_key="concurrent-updates",
            request=GenerateRequest.model_validate(_request(request_id="request.concurrent")),
        )

        assert isinstance(record.request, GenerateRequest)
        record.artifact = _fake_artifact(record.request, record.run_id)

        async def advance() -> int:
            while True:
                expected = record.data_updates
                committed = await store.commit_data_update(
                    record.run_id,
                    expected=expected,
                                        update=_refresh_for_record(record),
                )
                if committed is not None:
                    return committed

        revisions = await asyncio.gather(*(advance() for _ in range(6)))
        assert sorted(revisions) == [1, 2, 3, 4, 5, 6]

        restarted = GenerationStore(repository=repository)
        restored = await restarted.get(record.run_id, principal)
        assert restored is not None
        assert restored.data_updates == 6

    asyncio.run(scenario())


def test_cancelled_data_update_commit_publishes_its_revision_before_cancelling() -> None:
    class _PausedRevisionRepository(InMemoryGenerationRepository):
        def __init__(self) -> None:
            super().__init__()
            self.write_started = threading.Event()
            self.release_write = threading.Event()

        def save_run(self, snapshot: Any) -> None:
            if snapshot.data_updates == 1:
                self.write_started.set()
                assert self.release_write.wait(timeout=3)
            super().save_run(snapshot)

    async def scenario() -> None:
        repository = _PausedRevisionRepository()
        store = GenerationStore(repository=repository)
        principal = Principal("tenant.alpha", "project.demo", "test", frozenset({CATALOG_ID}))
        record, _ = await store.create_or_get(
            run_id="run.cancelled-revision",
            principal=principal,
            idempotency_key="cancelled-revision",
            request=GenerateRequest.model_validate(_request()),
        )
        assert isinstance(record.request, GenerateRequest)
        record.artifact = _fake_artifact(record.request, record.run_id)
        commit = asyncio.create_task(
            store.commit_data_update(
                record.run_id,
                expected=0,
                                update=_refresh_for_record(record),
            )
        )
        assert await asyncio.to_thread(repository.write_started.wait, 1)
        commit.cancel()
        commit.cancel()
        repository.release_write.set()
        with pytest.raises(asyncio.CancelledError):
            await commit
        assert record.data_updates == 1
        assert (
            await store.commit_data_update(
                record.run_id,
                expected=1,
                                update=_refresh_for_record(record),
            )
            == 2
        )
        stored = repository.find_run(record.run_id)
        assert stored is not None
        assert stored.data_updates == 2

    asyncio.run(scenario())


class _CrashingGenerator:
    """A generator whose run dies after `started`, without a terminal event."""

    async def generate(
        self,
        request: GenerateRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
    ) -> AsyncIterator[GenerationEvent]:
        assert run_id is not None
        yield GenerationEvent(
            contract_version="1.0",
            event="started",
            request_id=request.request_id,
            run_id=run_id,
            sequence=0,
            stage="accepted",
        )
        raise RuntimeError("provider exploded")


class _SilentGenerator:
    """A generator that simply stops without completing, failing or cancelling."""

    async def generate(
        self,
        request: GenerateRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
    ) -> AsyncIterator[GenerationEvent]:
        assert run_id is not None
        yield GenerationEvent(
            contract_version="1.0",
            event="started",
            request_id=request.request_id,
            run_id=run_id,
            sequence=0,
            stage="accepted",
        )


def _client_with(generator: SurfaceGenerator) -> TestClient:
    settings = Settings(
        token=TOKEN
    )
    return TestClient(create_app(settings, generator=generator))


def _parse_sse(body: str) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    for block in body.split("\n\n"):
        for line in block.splitlines():
            if line.startswith("data: "):
                events.append(json.loads(line[len("data: ") :]))
    return events


def _read_sse(
    client: TestClient,
    method: str,
    url: str,
    *,
    headers: dict[str, str],
    json_body: dict[str, object] | None = None,
    deadline_seconds: float = 5.0,
) -> tuple[int, str, list[dict[str, Any]]]:
    """Read an SSE response to completion.

    A run that never reaches a terminal event keeps the stream open forever, so
    reaching the end is itself the assertion. The deadline is deliberate: a
    regression should fail this test, not hang CI.
    """
    parts: list[str] = []
    started = monotonic()
    with client.stream(method, url, headers=headers, json=json_body) as response:
        status_code = response.status_code
        content_type = response.headers.get("content-type", "")
        for chunk in response.iter_text():
            parts.append(chunk)
            if monotonic() - started > deadline_seconds:
                raise AssertionError(
                    "Event stream stayed open; the run never reached a terminal event."
                )
    return status_code, content_type, _parse_sse("".join(parts))


def _stream_events(client: TestClient, run_id: str) -> list[dict[str, Any]]:
    status_code, _, events = _read_sse(
        client,
        "GET",
        f"/v1/widget-generations/{run_id}/events",
        headers={"Authorization": f"Bearer {TOKEN}"},
    )
    assert status_code == 200
    assert_event_payloads(client, "widget", "get", events)
    return events


def test_crashed_generation_still_reaches_a_terminal_failed_event() -> None:
    with _client_with(_CrashingGenerator()) as client:
        created = client.post("/v1/widget-generations", json=_request(), headers=_headers())
        assert created.status_code == 202
        run_id = created.json()["run_id"]

        events = _stream_events(client, run_id)

        assert [event["event"] for event in events] == ["started", "failed"]
        assert events[-1]["sequence"] == 1
        assert events[-1]["error"]["code"] == "internal"
        # Our fault, so a new attempt may succeed: the same answer as an HTTP 500 and as
        # restart recovery.
        assert events[-1]["error"]["retryable"] is True
        assert events[-1]["error"]["message"] == (
            "Generation failed because an internal service error occurred."
        )
        assert "provider exploded" not in events[-1]["error"]["message"]

        status = client.get(
            f"/v1/widget-generations/{run_id}", headers={"Authorization": f"Bearer {TOKEN}"}
        )
        assert status.json()["status"] == "failed"


def test_usage_sink_crash_logs_types_and_frames_without_business_values(
    caplog: pytest.LogCaptureFixture,
) -> None:
    canary = "ZZQX-service-usage-canary-123"

    def broken_usage_sink(usage: GenerationUsage) -> None:
        try:
            raise KeyError(f"usage source {canary}")
        except KeyError as cause:
            raise RuntimeError(f"usage write {canary}") from cause

    generator = offline_surface_generator(usage_sink=broken_usage_sink)
    settings = Settings(token=TOKEN)
    with caplog.at_level("DEBUG"), TestClient(create_app(settings, generator=generator)) as client:
        created = client.post(
            "/v1/widget-generations",
            json=_documented_request(),
            headers=_headers("usage-sink-crash"),
        )
        assert created.status_code == 202
        run_id = created.json()["run_id"]
        events = _stream_events(client, run_id)
        assert events[-1]["event"] == "failed"
        assert events[-1]["error"]["code"] == "internal"
        assert events[-1]["error"]["retryable"] is True
        assert events[-1]["error"]["message"] == (
            "Generation failed because an internal service error occurred."
        )
        status = client.get(
            f"/v1/widget-generations/{run_id}", headers={"Authorization": f"Bearer {TOKEN}"}
        )
        assert status.json()["status"] == "failed"

    failures = [
        record for record in caplog.records
        if record.name == "littlepress_api.runs.service" and record.levelname == "ERROR"
    ]
    assert len(failures) == 1
    logged = failures[0].getMessage()
    assert f"(run_id={run_id})" in logged
    assert "builtins.RuntimeError" in logged
    assert "raised from builtins.KeyError" in logged
    assert "test_widget_generations.py:" in logged and "in broken_usage_sink" in logged
    assert failures[0].exc_info is None
    assert canary not in caplog.text
    assert canary not in json.dumps(events)


def test_generation_that_ends_without_a_terminal_event_is_reported_as_failed() -> None:
    with _client_with(_SilentGenerator()) as client:
        created = client.post("/v1/widget-generations", json=_request(), headers=_headers())
        run_id = created.json()["run_id"]

        events = _stream_events(client, run_id)

        assert [event["event"] for event in events] == ["started", "failed"]
        assert events[-1]["error"]["code"] == "internal"
        assert events[-1]["error"]["retryable"] is True


def test_finalize_unfinished_is_idempotent_and_keeps_sequence_contiguous() -> None:
    store = GenerationStore()
    principal = Principal(
        tenant_id="tenant.alpha",
        project_id="project.demo",
        environment="test",
        allowed_catalogs=frozenset({CATALOG_ID}),
    )
    request = GenerateRequest.model_validate(_request(request_id="request.finalize"))
    record, _ = asyncio.run(store.create_or_get(
        run_id="run.finalize",
        principal=principal,
        idempotency_key="finalize",
        request=request,
    ))
    asyncio.run(store.append_event(
        "run.finalize",
        GenerationEvent(
            contract_version="1.0",
            event="started",
            request_id=request.request_id,
            run_id="run.finalize",
            sequence=0,
            stage="accepted",
        ),
    ))

    asyncio.run(
        store.finalize_unfinished(
            "run.finalize", event="failed", code="internal", message="boom"
        )
    )
    assert record.status == "failed"
    assert [event.sequence for event in record.events] == [0, 1]

    # A second call must not append another terminal event.
    asyncio.run(
        store.finalize_unfinished(
            "run.finalize", event="failed", code="internal", message="boom again"
        )
    )
    assert [event.sequence for event in record.events] == [0, 1]
    assert record.events[-1].error is not None
    assert record.events[-1].error.message == "boom"


def test_cancelled_run_records_a_cancelled_event_and_propagates() -> None:
    class _CancelledGenerator:
        async def generate(
            self,
            request: GenerateRequest,
            *,
            run_id: str | None = None,
            cancellation: CancellationSignal | None = None,
            stream_sections: bool = False,
        ) -> AsyncIterator[GenerationEvent]:
            assert run_id is not None
            yield GenerationEvent(
                contract_version="1.0",
                event="started",
                request_id=request.request_id,
                run_id=run_id,
                sequence=0,
                stage="accepted",
            )
            raise asyncio.CancelledError

    store = GenerationStore()
    service = GenerationService(store, _CancelledGenerator())
    principal = Principal(
        tenant_id="tenant.alpha",
        project_id="project.demo",
        environment="test",
        allowed_catalogs=frozenset({CATALOG_ID}),
    )
    record, _ = asyncio.run(store.create_or_get(
        run_id="run.cancelled",
        principal=principal,
        idempotency_key="cancelled",
        request=GenerateRequest.model_validate(_request(request_id="request.cancelled")),
    ))

    async def drive() -> None:
        with pytest.raises(asyncio.CancelledError):
            await service.run("run.cancelled")

    asyncio.run(drive())

    assert record.status == "cancelled"
    assert [event.event for event in record.events] == ["started", "cancelled"]


def _fake_artifact(
    request: GenerateRequest, run_id: str, *, partial: bool = False
) -> SurfaceArtifact:
    ir = SurfaceIR.model_validate(
        {
            "contract_version": "1.0",
            "surface_id": f"surface.{run_id.removeprefix('run.')}",
            "catalog": request.render_target.catalog.model_dump(mode="json"),
            "renderer_hints": {"footprint": request.footprint},
            "components": [{"id": "root", "component": "LPText_Default", "text": "Ready"}],
            "data_model": {"title": "Ready"},
            "authoring": {"id": "littlepress.widget-lpml", "version": "0.1"},
        }
    )
    artifact = compile_surface_ir(
        ir,
        request_id=request.request_id,
        run_id=run_id,
        artifact_id=(
            f"artifact.{run_id.removeprefix('run.')}.partial"
            if partial
            else f"artifact.{run_id.removeprefix('run.')}"
        ),
        source=ArtifactSource(id="test.fake", version="1"),
        revision=1 if partial else 0,
    )
    return artifact


def _fake_event(
    request: GenerateRequest,
    run_id: str,
    sequence: int,
    event: Literal["started", "progress", "surface", "completed", "failed", "cancelled"],
    stage: str,
    artifact: SurfaceArtifact | None = None,
) -> GenerationEvent:
    return GenerationEvent(
        contract_version="1.0",
        event=event,
        request_id=request.request_id,
        run_id=run_id,
        sequence=sequence,
        stage=stage,
        artifact=artifact,
    )


class _SectionAwareGenerator:
    """Yields one partial artifact before the final surface only when sections were requested."""

    def __init__(self) -> None:
        self.calls: list[bool] = []

    async def generate(
        self,
        request: GenerateRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
    ) -> AsyncIterator[GenerationEvent]:
        self.calls.append(stream_sections)
        rid = run_id or "run.sections"
        yield _fake_event(request, rid, 0, "started", "accepted")
        sequence = 1
        if stream_sections:
            yield _fake_event(
                request,
                rid,
                sequence,
                "progress",
                "streaming",
                _fake_artifact(request, rid, partial=True),
            )
            sequence += 1
        yield _fake_event(
            request, rid, sequence, "surface", "validated", _fake_artifact(request, rid)
        )
        yield _fake_event(
            request, rid, sequence + 1, "completed", "completed", _fake_artifact(request, rid)
        )


def test_partial_ui_query_is_passed_through_and_replayed() -> None:
    generator = _SectionAwareGenerator()
    with _client_with(generator) as client:
        created = client.post(
            "/v1/widget-generations?partial_ui=true",
            json=_request(),
            headers=_headers("partial-1"),
        )
        assert created.status_code == 202
        run_id = created.json()["run_id"]
        events = client.get(
            f"/v1/widget-generations/{run_id}/events", headers={"Authorization": f"Bearer {TOKEN}"}
        ).text
        assert generator.calls == [True]
        assert '"stage":"streaming"' in events
        assert ".partial" in events
        assert events.index('"stage":"streaming"') < events.index("event: completed")

        replay = client.post(
            "/v1/widget-generations?partial_ui=true",
            json=_request(),
            headers=_headers("partial-1"),
        )
        assert replay.status_code == 202
        assert replay.json()["run_id"] == run_id
        assert generator.calls == [True]

        changed_mode = client.post(
            "/v1/widget-generations",
            json=_request(),
            headers=_headers("partial-1"),
        )
        assert changed_mode.status_code == 409
        assert generator.calls == [True]

        plain = client.post("/v1/widget-generations", json=_request(), headers=_headers("final-1"))
        assert plain.status_code == 202
        # The run starts on the event loop after the 202 is sent; reading its events waits for it.
        _stream_events(client, plain.json()["run_id"])
        assert generator.calls == [True, False]
        rejected = client.post(
            "/v1/widget-generations?partial_ui=tokens", json=_request(), headers=_headers("bad-1")
        )
        assert rejected.status_code == 422


def test_sync_create_waits_for_the_result_and_answers_200() -> None:
    with _client() as client:
        response = client.post(
            "/v1/widget-generations", json=_request(), headers=_sync_headers("sync-1")
        )
        assert response.status_code == 200
        body = response.json()
        assert body["status"] == "completed"
        assert body["artifact"]["request_id"] == "request.cloud.1"
        assert body["event_url"].endswith("/events")

        # The same Idempotency-Key answers the finished run again, in any delivery mode.
        again = client.post(
            "/v1/widget-generations", json=_request(), headers=_headers("sync-1")
        )
        assert again.status_code == 202
        assert again.json()["run_id"] == body["run_id"]
        assert again.json()["status"] == "completed"


def test_partial_ui_needs_a_stream_and_prefer_wait_is_validated() -> None:
    with _client() as client:
        rejected = client.post(
            "/v1/widget-generations?partial_ui=true",
            json=_request(),
            headers=_sync_headers("sync-partial"),
        )
        assert rejected.status_code == 400
        assert "partial_ui" in rejected.json()["error"]["message"]

        bad_wait = client.post(
            "/v1/widget-generations",
            json=_request(),
            headers=_sync_headers("bad-wait", Prefer="wait=soon"),
        )
        assert bad_wait.status_code == 400


class _SlowGenerator:
    """Takes longer than the caller is willing to wait."""

    async def generate(
        self,
        request: GenerateRequest,
        *,
        run_id: str | None = None,
        cancellation: CancellationSignal | None = None,
        stream_sections: bool = False,
    ) -> AsyncIterator[GenerationEvent]:
        import asyncio

        assert run_id is not None
        yield _fake_event(request, run_id, 0, "started", "accepted")
        for _ in range(20):
            if cancellation is not None and cancellation.cancelled:
                yield _fake_event(request, run_id, 1, "cancelled", "cancelled")
                return
            await asyncio.sleep(0.1)
        yield _fake_event(
            request, run_id, 1, "completed", "completed", _fake_artifact(request, run_id)
        )


def test_sync_create_falls_back_to_202_when_the_wait_limit_passes() -> None:
    with _client_with(_SlowGenerator()) as client:
        response = client.post(
            "/v1/widget-generations",
            json=_request(),
            headers=_sync_headers("slow-1", Prefer="wait=0.3"),
        )
        assert response.status_code == 202
        body = response.json()
        assert body["status"] in {"accepted", "running"}
        assert body["artifact"] is None

        immediate = client.post(
            "/v1/widget-generations",
            json=_request(request_id="request.cloud.2"),
            headers=_sync_headers("slow-2", Prefer="wait=0"),
        )
        assert immediate.status_code == 202

        for run_id in (body["run_id"], immediate.json()["run_id"]):
            cancelled = client.post(
                f"/v1/widget-generations/{run_id}/cancel",
                headers={"Authorization": f"Bearer {TOKEN}"},
            )
            assert cancelled.status_code == 200
            _stream_events(client, run_id)


def test_create_with_accept_event_stream_streams_events_on_the_same_response() -> None:
    generator = _SectionAwareGenerator()
    with _client_with(generator) as client:
        status_code, content_type, events = _read_sse(
            client,
            "POST",
            "/v1/widget-generations?partial_ui=true",
            headers=_sync_headers("sse-1", Accept="text/event-stream"),
            json_body=_request(),
        )
        assert status_code == 200
        assert content_type.startswith("text/event-stream")
        assert [event["event"] for event in events] == [
            "started",
            "progress",
            "surface",
            "completed",
        ]
        assert events[1]["stage"] == "streaming"
        assert events[1]["artifact"]["artifact_id"].endswith(".partial")
        assert [event["sequence"] for event in events] == [0, 1, 2, 3]
        assert generator.calls == [True]
        assert_event_payloads(client, "widget", "post", events)

        # Prefer: respond-async wins over Accept when both are present.
        both = client.post(
            "/v1/widget-generations",
            json=_request(request_id="request.cloud.3"),
            headers=_sync_headers("sse-2", Accept="text/event-stream", Prefer="respond-async"),
        )
        assert both.status_code == 202
        assert both.headers["content-type"].startswith("application/json")


def test_prefer_parameters_do_not_change_the_preference() -> None:
    """RFC 7240 lets each preference carry its own parameters after a semicolon.

    They are not part of the preference name or value, so `respond-async; foo=bar` must
    still be asynchronous and `wait=1; foo=bar` must still parse as one second.
    """
    from littlepress_api.runs.routes import _delivery_mode, _prefer_tokens

    assert _prefer_tokens("respond-async; foo=bar") == {"respond-async": None}
    assert _delivery_mode(None, _prefer_tokens("respond-async; foo=bar")) == "async"
    assert _prefer_tokens('wait=1; foo="bar"') == {"wait": "1"}
    assert _prefer_tokens("respond-async, wait=5") == {"respond-async": None, "wait": "5"}
    assert _prefer_tokens(None) == {}

    with _client_with(_SlowGenerator()) as client:
        accepted = client.post(
            "/v1/widget-generations",
            json=_request(),
            headers=_sync_headers("prefer-params", Prefer="wait=1; foo=bar"),
        )
        assert accepted.status_code == 202
        run_id = accepted.json()["run_id"]
        client.post(
            f"/v1/widget-generations/{run_id}/cancel",
            headers={"Authorization": f"Bearer {TOKEN}"},
        )
        _stream_events(client, run_id)


def test_accept_negotiation_honours_media_types_and_quality() -> None:
    """`Accept` decides streaming by media type, not by substring."""
    from littlepress_api.runs.routes import _delivery_mode

    def mode(accept: str | None) -> str:
        return _delivery_mode(accept, {})

    # Explicitly asking for the stream.
    assert mode("text/event-stream") == "events"
    assert mode("text/event-stream, application/json;q=0.5") == "events"
    assert mode("text/*") == "events"
    # Explicitly refusing it, which a substring check would get backwards.
    assert mode("application/json, text/event-stream;q=0") == "sync"
    assert mode("application/json") == "sync"
    # A default wildcard is not a request for the stream.
    assert mode("*/*") == "sync"
    assert mode(None) == "sync"
    # Higher-weighted JSON wins.
    assert mode("application/json;q=1.0, text/event-stream;q=0.2") == "sync"

    with _client() as client:
        refused = client.post(
            "/v1/widget-generations",
            json=_request(),
            headers=_sync_headers(
                "accept-q0", Accept="application/json, text/event-stream;q=0"
            ),
        )
        assert refused.status_code == 200
        assert refused.headers["content-type"].startswith("application/json")
        assert refused.json()["status"] == "completed"


def test_shutdown_drains_detached_generations_to_a_terminal_event() -> None:
    """A deploy must not leave an asynchronous run hanging forever.

    The run outlives the request that created it, so the lifespan has to wait for it.
    After shutdown the run must carry a terminal event, otherwise a consumer replaying
    `event_url` would wait on a status that never arrives.
    """
    generator = _SlowGenerator()
    settings = Settings(
        token=TOKEN,
        shutdown_grace_seconds=2.0,
    )
    app = create_app(settings, generator=generator)
    with TestClient(app) as client:
        accepted = client.post(
            "/v1/widget-generations", json=_request(), headers=_headers("shutdown-1")
        )
        assert accepted.status_code == 202
        run_id = accepted.json()["run_id"]
        assert app.state.generations.in_flight == 1
    # Leaving the context runs the lifespan shutdown.
    assert app.state.generations.in_flight == 0
    record = app.state.generations.store.find(run_id)
    assert record is not None
    assert record.status in {"cancelled", "completed"}
    assert record.events[-1].event in {"cancelled", "completed"}


@pytest.mark.parametrize("terminal", ["failed", "cancelled"])
def test_service_refusal_leaves_a_started_task_alone(terminal: str) -> None:
    class _PausedGenerator:
        def __init__(self) -> None:
            self.entered = asyncio.Event()
            self.release = asyncio.Event()

        async def generate(
            self, request: GenerateRequest, *, run_id: str | None = None,
            cancellation: CancellationSignal | None = None, stream_sections: bool = False,
        ) -> AsyncIterator[GenerationEvent]:
            self.entered.set()
            await self.release.wait()
            if terminal == "cancelled":
                raise asyncio.CancelledError
            raise RuntimeError("generation failed before its first event")
            yield  # pragma: no cover

    async def scenario() -> None:
        store = GenerationStore()
        generator = _PausedGenerator()
        service = GenerationService(store, generator)
        principal = Principal("tenant.start", "project.start", "test", frozenset())
        record, _ = await service.submit(
            GenerateRequest.model_validate(_request()), principal, "started"
        )
        assert await service.start(record.run_id)
        await generator.entered.wait()
        assert record.status == "accepted", "no event has been emitted yet"
        await service.discard_unstarted(record.run_id, message="late refusal")
        assert store.repository.find_run(record.run_id) is not None
        generator.release.set()
        await service.shutdown(grace_seconds=1)
        assert record.status == terminal
        assert store.repository.find_run(record.run_id) is not None

    asyncio.run(scenario())


@pytest.mark.parametrize(
    "outcome", ["same_run", "draining", "client_cancel", "client_cancel_twice"]
)
def test_task_start_waits_for_service_refusal_cleanup(outcome: str) -> None:
    class _PausedDiscardRepository(InMemoryGenerationRepository):
        def __init__(self) -> None:
            super().__init__()
            self.discard_started = threading.Event()
            self.release_discard = threading.Event()

        def discard_run(self, run_id: str) -> bool:
            self.discard_started.set()
            assert self.release_discard.wait(timeout=3)
            return super().discard_run(run_id)

    async def scenario() -> None:
        repository = _PausedDiscardRepository()
        store = GenerationStore(repository=repository)
        service = GenerationService(store, FakeGenerator())
        principal = Principal("tenant.refused", "project.refused", "test", frozenset())
        record, _ = await service.submit(
            GenerateRequest.model_validate(_request()), principal, "refused"
        )
        draining = asyncio.Event()
        target = record
        if outcome != "same_run":
            target, _ = await service.submit(
                GenerateRequest.model_validate(_request()), principal, "other-refused"
            )
        cleanup = asyncio.create_task(service.discard_unstarted(
            record.run_id, message="service refused"
        ))
        assert await asyncio.to_thread(repository.discard_started.wait, 1)
        starter = asyncio.create_task(service.start(target.run_id, draining=draining))
        await asyncio.sleep(0)  # The start now waits behind cleanup's lifecycle lock.
        if outcome.startswith("client_cancel"):
            starter.cancel()
            if outcome == "client_cancel_twice":
                await asyncio.sleep(0)  # Its cancellation handler now shields cleanup.
                starter.cancel()
                assert not starter.done(), "cleanup must finish before cancellation propagates"
        else:
            draining.set()
        repository.release_discard.set()
        await cleanup
        if outcome.startswith("client_cancel"):
            with pytest.raises(asyncio.CancelledError):
                await starter
        else:
            assert not await starter
        assert record.status == "cancelled"
        assert target.status == "cancelled"
        assert service.in_flight == 0
        assert repository.find_run(target.run_id) is None
        await service.discard_unstarted(target.run_id, message="duplicate cleanup")
        assert repository.find_run(target.run_id) is None

    asyncio.run(scenario())


def test_unsupported_contract_version_is_refused() -> None:
    body = _request()
    body["contract_version"] = "9.9"
    with _client() as client:
        refused = client.post("/v1/widget-generations", json=body, headers=_headers("unsupported-contract"))
        assert refused.status_code == 422
        assert refused.json()["error"]["details"][0]["path"] == "/contract_version"
        accepted = client.post("/v1/widget-generations", json=_request(), headers=_headers("current"))
        assert accepted.status_code == 202


def test_complete_input_over_1_mib_is_refused_before_quota() -> None:
    body = _request()
    body["data"] = {"unused": "x" * (1024 * 1024)}
    with _client() as client:
        refused = client.post("/v1/widget-generations", json=body, headers=_headers("too-big"))
        assert refused.status_code == 422
        detail = refused.json()["error"]["details"][0]
        assert (detail["code"], detail["path"]) == ("invalid_value", "")
        assert "1 MiB" in detail["message"]
        assert "xxxx" not in refused.text
        accepted = client.post("/v1/widget-generations", json=_request(), headers=_headers("fits"))
        assert accepted.status_code == 202


def test_large_unused_raw_input_and_deep_source_are_accepted() -> None:
    body = _documented_request()
    body["data"]["unused"] = "UNUSED-PRIVATE-LEAF" * 6000
    body["data"]["deep"] = json.loads("[" * 40 + "]" * 40)
    body["render_target"]["catalog"]["id"]
    with _client() as client:
        accepted = client.post(
            "/v1/widget-generations?engine=offline", json=body, headers=_sync_headers("big-input")
        )
        assert accepted.status_code == 200, accepted.text
        assert accepted.json()["status"] == "completed", accepted.text
        assert "UNUSED-PRIVATE-LEAF" not in accepted.text


def test_whole_request_over_200_container_levels_is_refused() -> None:
    body = _documented_request()
    body["data"]["deep"] = json.loads("[" * 200 + "]" * 200)
    body["render_target"]["catalog"]["id"]
    with _client() as client:
        response = client.post("/v1/widget-generations", json=body, headers=_headers("deep"))
        assert response.status_code == 422
        assert response.json()["error"]["details"][0]["code"] == "data_too_deep"
        assert stored_runs(client) == 0


def test_text_that_is_not_unicode_is_refused_not_a_server_error() -> None:
    body = _documented_request()
    body["data"]["note"] = "HALF-AN-EMOJI"
    raw = json.dumps(body).replace("HALF-AN-EMOJI", "\\ud800")
    body["render_target"]["catalog"]["id"]
    with _client() as client:
        response = client.post(
            "/v1/widget-generations",
            content=raw,
            headers={**_headers("surrogate"), "Content-Type": "application/json"},
        )
    assert response.status_code == 422
    detail = response.json()["error"]["details"][0]
    assert (detail["code"], detail["path"]) == ("invalid_value", "/data/note")


@pytest.mark.parametrize(
    ("edit", "path", "words"),
    [
        (lambda b: b.update(question="Show the ticket\x00"), "/question", "This text"),
        (lambda b: b["data"].update(note="a\x00b"), "/data/note", "This text"),
        (
            lambda b: b["data"].update(rows=[{"a/b": ["fine", "second\x00"]}]),
            "/data/rows/0/a~1b/1",
            "This text",
        ),
        (lambda b: b["data"].update({"key\x00": 1}), "/data", "A key in this object"),
        (lambda b: b.update(instructions="a\x00b"), "/instructions", "This text"),
    ],
)
def test_a_nul_character_is_refused_before_any_run(edit: Any, path: str, words: str) -> None:
    body = _documented_request()
    edit(body)
    body["render_target"]["catalog"]["id"]
    with _client() as client:
        response = client.post("/v1/widget-generations", json=body, headers=_headers("nul"))
        used = stored_runs(client)
    assert response.status_code == 422
    detail = response.json()["error"]["details"][0]
    assert (detail["code"], detail["path"]) == ("invalid_value", path)
    assert detail["message"].startswith(words) and "NUL" in detail["message"]
    assert "\x00" not in detail["path"] + detail["message"]
    assert used == 0


def test_failed_partial_run_has_no_complete_artifact_to_query_or_refresh() -> None:
    class PartialThenFailed:
        async def generate(
            self,
            request: GenerateRequest,
            *,
            run_id: str | None = None,
            cancellation: CancellationSignal | None = None,
            stream_sections: bool = False,
        ) -> AsyncIterator[GenerationEvent]:
            assert run_id is not None and stream_sections
            yield _fake_event(request, run_id, 0, "started", "accepted")
            yield _fake_event(
                request,
                run_id,
                1,
                "progress",
                "streaming",
                _fake_artifact(request, run_id, partial=True),
            )
            yield GenerationEvent.model_validate(
                {
                    "contract_version": "1.0",
                    "request_id": request.request_id,
                    "run_id": run_id,
                    "sequence": 2,
                    "event": "failed",
                    "stage": "validation",
                    "error": {
                        "code": "validation",
                        "message": "Final projection was refused.",
                        "retryable": False,
                    },
                }
            )

    with _client_with(PartialThenFailed()) as client:
        created = client.post(
            "/v1/widget-generations?partial_ui=true",
            json=_request(),
            headers=_headers("partial-failed"),
        )
        assert created.status_code == 202
        run_id = created.json()["run_id"]
        stream = client.get(
            f"/v1/widget-generations/{run_id}/events", headers={"Authorization": f"Bearer {TOKEN}"}
        )
        assert ".partial" in stream.text and "event: failed" in stream.text
        queried = client.get(
            f"/v1/widget-generations/{run_id}", headers={"Authorization": f"Bearer {TOKEN}"}
        ).json()
        assert queried["status"] == "failed"
        assert queried["artifact"] is None
        update = client.post(
            f"/v1/widget-generations/{run_id}/data-updates",
            json={"data": {"title": "Fresh"}},
            headers={"Authorization": f"Bearer {TOKEN}"},
        )
        assert update.status_code == 404


def test_an_accepted_run_keeps_its_generator_when_the_endpoint_changes() -> None:
    class Tagged(FakeGenerator):
        def __init__(self) -> None:
            self.calls = 0

        def generate(self, *args: Any, **kwargs: Any) -> AsyncIterator[GenerationEvent]:
            self.calls += 1
            return super().generate(*args, **kwargs)

    async def scenario() -> None:
        old = Tagged()
        service = GenerationService(
            GenerationStore(),
            old,
            live_model_ids={"widget": "model-a"},
            widget_generators={"model-a": old},
        )
        principal = Principal("tenant.alpha", "project.demo", "test", frozenset({CATALOG_ID}))
        record, created = await service.submit(
            GenerateRequest.model_validate(_request()), principal, "pinned-generator"
        )
        assert created

        # The endpoint now serves a different model; model-a is gone.
        new = Tagged()
        service.use_live_generators(
            {"model-b": new}, {}, live_model_ids={"widget": "model-b", "report": None}
        )
        assert service.generator is new
        assert service.widget_generators == {"model-b": new}

        service._events(record)
        assert (old.calls, new.calls) == (1, 0)

    asyncio.run(scenario())


def test_a_run_that_cannot_start_drops_its_pinned_generator() -> None:
    app = create_app(Settings(token=TOKEN), generator=FakeGenerator())
    with TestClient(app):
        generations = app.state.generations
        # Accepted here, then gone from the store before `start` ran (discarded elsewhere).
        generations._resolved["run.vanished"] = FakeGenerator()

        started = asyncio.run(generations.start("run.vanished"))

        assert started is False
        assert generations._resolved == {}
