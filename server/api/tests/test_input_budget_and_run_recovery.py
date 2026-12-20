"""Input budgets, the in-memory run cache and run recovery within one process."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import UTC, datetime
import gc
from hashlib import sha256
import json
import tracemalloc
import threading
import time
from typing import Any, cast
from uuid import uuid4
import weakref

from fastapi import FastAPI
from fastapi.testclient import TestClient
import httpx
import pytest
from starlette.requests import ClientDisconnect

from littlepress_api.api import input_budget
from littlepress_api.api.auth import STUDIO_PRINCIPAL
from littlepress_api.runs.repository import InMemoryGenerationRepository, RunSnapshot
from littlepress_api.runs.store import GenerationStore, Principal
from littlepress_api.main import create_app
from littlepress_contracts.contracts import GenerateRequest, GenerationEvent
from littlepress_generation import ReportGenerationRequest

from test_widget_input_alignment import _headers, _request, _settings
from test_widget_generations import _fake_artifact, _refresh_for_record


def _stored_runs(client: TestClient) -> int:
    """How many runs the app's in-memory repository holds: a refusal must create none."""
    return len(cast(FastAPI, client.app).state.generation_repository)


def test_long_key_wide_array_walk_uses_bounded_memory() -> None:
    payload = {"k" * 4096: [0] * 2048}
    assert len(json.dumps(payload).encode()) < 16_000
    gc.collect()
    tracemalloc.start()
    try:
        input_budget._check_json(payload)
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    assert peak < 256_000, f"Input walk allocated {peak} bytes for a 10 KB request."


def test_authentication_precedes_body_read_and_validation(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = 0
    original = input_budget._check_json

    def counted(value: Any) -> None:
        nonlocal calls
        calls += 1
        original(value)

    monkeypatch.setattr(input_budget, "_check_json", counted)
    with TestClient(create_app(_settings(_request()))) as client:
        for content in (b"{not json", b"x" * (1024 * 1024 + 1)):
            response = client.post("/v1/widget-generations", content=content)
            assert response.status_code == 401
        invalid = client.post(
            "/v1/widget-generations", json={"data": None}, headers=_headers("invalid")
        )
        assert invalid.status_code == 422
        assert calls == 1
        assert _stored_runs(client) == 0


def test_decoder_recursion_is_reported_as_depth_refusal() -> None:
    raw = b'{"data":' + b"[" * 10_000 + b"0" + b"]" * 10_000 + b"}"
    with TestClient(create_app(_settings(_request()))) as client:
        response = client.post(
            "/v1/widget-generations",
            content=raw,
            headers={**_headers("deep-decoder"), "Content-Type": "application/json"},
        )
    assert response.status_code == 422
    assert response.json()["error"]["details"][0]["code"] == "data_too_deep"


def test_interrupted_upload_is_an_expected_nonretryable_refusal() -> None:
    async def scenario() -> None:
        async def chunks() -> AsyncIterator[bytes]:
            yield b'{"data":'
            raise ClientDisconnect

        app = create_app(_settings(_request()))
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=cast(Any, app)), base_url="http://test"
        ) as client:
            response = await client.post(
                "/v1/widget-generations", content=chunks(), headers=_headers("lost-upload")
            )
            assert response.status_code == 400
            assert response.json()["error"]["retryable"] is False
            assert response.json()["error"]["details"][0]["code"] == "invalid_body"

    asyncio.run(scenario())


def _old_snapshot() -> RunSnapshot:
    now = datetime.now(UTC)
    return RunSnapshot(
        run_id=f"run.old.{uuid4().hex}",
        tenant_id=STUDIO_PRINCIPAL.tenant_id,
        project_id=STUDIO_PRINCIPAL.project_id,
        environment=STUDIO_PRINCIPAL.environment,
        idempotency_key=f"old.{uuid4().hex}",
        request_hash="old-hash",
        partial_ui=False,
        engine="offline",
        status="completed",
        created_at=now,
        updated_at=now,
        request={
            "contract_version": "1.0",
            "request_id": "request.old",
            "intent": "Old widget",
            "input": {
                "kind": "prepared_data",
                "data": {"title": "Old"},
                "data_schema": {"type": "object"},
            },
        },
    )


def test_unreadable_widget_row_returns_404_and_reused_key_returns_409() -> None:
    repository = InMemoryGenerationRepository()
    row = _old_snapshot()
    repository.save_run(row)
    with TestClient(create_app(_settings(_request()), repository=repository)) as client:
        for path in (
            f"/v1/widget-generations/{row.run_id}",
            f"/v1/widget-generations/{row.run_id}/events",
        ):
            response = client.get(path, headers=_headers())
            assert response.status_code == 404
            assert response.json()["error"]["retryable"] is False
        refreshed = client.post(
            f"/v1/widget-generations/{row.run_id}/data-updates",
            json={"data": []},
            headers=_headers(),
        )
        assert refreshed.status_code == 404
        reused = client.post(
            "/v1/widget-generations?engine=offline",
            json=_request(),
            headers=_headers(row.idempotency_key),
        )
        assert reused.status_code == 409
        assert reused.json()["error"]["retryable"] is False
        assert _stored_runs(client) == 1, "only the old row; the refusal created no run"


def test_legacy_report_fingerprint_is_a_safe_conflict_without_conversion() -> None:
    repository = InMemoryGenerationRepository()
    body = {
        "contract_version": "1.0",
        "request_id": "request.report-old",
        "question": "What changed?",
        "locale": "en",
        "data": {"value": 1},
    }
    request = ReportGenerationRequest.model_validate(body)
    row = _old_snapshot()
    row.product = "report"
    row.request = request.model_dump(mode="json")
    row.request_hash = sha256(
        json.dumps(row.request, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    repository.save_run(row)
    with TestClient(create_app(_settings(_request()), repository=repository)) as client:
        replay = client.post(
            "/v1/report-generations?engine=offline",
            json=body,
            headers=_headers(row.idempotency_key),
        )
        assert replay.status_code == 409, replay.text
        assert replay.json()["error"]["retryable"] is False
        assert client.get(f"/v1/report-generations/{row.run_id}", headers=_headers()).status_code == 200
        changed = client.post(
            "/v1/report-generations?engine=offline&partial_ui=true",
            json=body,
            headers={**_headers(row.idempotency_key), "Prefer": "respond-async"},
        )
        assert changed.status_code == 409


@pytest.fixture
def repository_under_test() -> InMemoryGenerationRepository:
    """The run store these restore and replay paths read back from."""
    return InMemoryGenerationRepository()


def test_the_store_keeps_a_finished_record_strongly_until_it_is_evicted() -> None:
    async def scenario() -> None:
        store = GenerationStore()
        principal = Principal("tenant.memory", "project.memory", "test", frozenset())
        body = GenerateRequest.model_validate(_request())
        record, _ = await store.create_or_get(
            run_id="run.memory.cache", principal=principal, idempotency_key="cache", request=body
        )
        await store.append_event(
            record.run_id,
            GenerationEvent.model_validate(
                {
                    "contract_version": "1.0",
                    "event": "completed",
                    "request_id": body.request_id,
                    "run_id": record.run_id,
                    "sequence": 0,
                    "stage": "completed",
                    "artifact": _fake_artifact(body, record.run_id).model_dump(mode="json"),
                }
            ),
        )
        reference = weakref.ref(record)
        del record
        gc.collect()
        assert reference() is not None
        assert store.find("run.memory.cache") is reference()

    asyncio.run(scenario())


def test_wire_and_parsed_compact_budget_have_distinct_clear_refusals() -> None:
    body = _request()
    body["data"] = "PLACEHOLDER"
    raw = json.dumps(body).replace('"PLACEHOLDER"', "[" + ",".join(["1e15"] * 80_000) + "]")
    assert len(raw.encode()) < 1024 * 1024
    with TestClient(create_app(_settings(body))) as client:
        response = client.post(
            "/v1/widget-generations",
            content=raw,
            headers={**_headers("parsed-budget"), "Content-Type": "application/json"},
        )
        assert response.status_code == 422
        detail = response.json()["error"]["details"][0]
        assert detail["code"] == "input_size"
        assert "parsed" in detail["message"] and "compact" in detail["message"]
        assert _stored_runs(client) == 0


def test_idempotent_replay_reuses_a_terminal_record_held_by_refresh(repository_under_test: InMemoryGenerationRepository) -> None:
    async def scenario() -> None:
        store = GenerationStore(repository=repository_under_test)
        principal = Principal("tenant.replay", uuid4().hex, "test", frozenset())
        body = deepcopy(_request())
        body["data"] = {"title": "Ready"}
        request = GenerateRequest.model_validate(body)
        record, _ = await store.create_or_get(run_id=f"run.{uuid4().hex}", principal=principal, idempotency_key="one", request=request, engine="offline")
        await store.append_event(record.run_id, GenerationEvent.model_validate({"contract_version": "1.0", "event": "completed", "request_id": request.request_id, "run_id": record.run_id, "sequence": 0, "stage": "completed", "artifact": _fake_artifact(request, record.run_id).model_dump(mode="json")}))
        replay, created = await store.create_or_get(run_id="ignored", principal=principal, idempotency_key="one", request=request, engine="offline")
        assert not created and replay is record
        del replay
        gc.collect()
        assert await store.commit_data_update(record.run_id, expected=0, update=_refresh_for_record(record)) == 1
        assert record.data_updates == 1
        assert await store.commit_data_update(record.run_id, expected=1, update=_refresh_for_record(record)) == 2
    asyncio.run(scenario())


def test_a_data_update_refreshes_the_artifact_and_leaves_earlier_artifacts_unchanged(
    repository_under_test: InMemoryGenerationRepository,
) -> None:
    async def scenario() -> None:
        store = GenerationStore(repository=repository_under_test)
        principal = Principal("tenant.refresh-copy", uuid4().hex, "test", frozenset())
        body = deepcopy(_request())
        body["data"] = {"title": "Ready"}
        request = GenerateRequest.model_validate(body)
        record, _ = await store.create_or_get(run_id=f"run.{uuid4().hex}", principal=principal, idempotency_key="copy", request=request, engine="offline")
        await store.append_event(record.run_id, GenerationEvent.model_validate({"contract_version": "1.0", "event": "completed", "request_id": request.request_id, "run_id": record.run_id, "sequence": 0, "stage": "completed", "artifact": _fake_artifact(request, record.run_id).model_dump(mode="json")}))
        original = record.artifact
        assert original is not None
        artifact_before = json.dumps(original.model_dump(mode="json"), sort_keys=True)
        events_before = json.dumps([event.model_dump(mode="json") for event in record.events], sort_keys=True)

        assert await store.commit_data_update(record.run_id, expected=0, update=_refresh_for_record(record)) == 1

        refreshed = record.artifact
        assert refreshed is not None and refreshed is not original
        assert refreshed.revision == original.revision + 1
        creates = [message["createSurface"] for message in refreshed.messages if "createSurface" in message]
        assert creates and all(create["dataModel"]["data"] == {"title": "Refreshed"} for create in creates)
        assert json.dumps(original.model_dump(mode="json"), sort_keys=True) == artifact_before
        assert json.dumps([event.model_dump(mode="json") for event in record.events], sort_keys=True) == events_before
    asyncio.run(scenario())


def test_surface_data_refresh_copies_only_the_path_to_the_data() -> None:
    from littlepress_api.runs.store import _with_surface_data

    components = [{"id": "root", "component": "LPText_Default", "text": "Ready"}]
    messages: list[dict[str, Any]] = [
        {"version": "1.0", "createSurface": {"surfaceId": "s", "components": components, "dataModel": {"data": {"title": "Old"}, "kept": 1}}},
        {"version": "1.0", "createSurface": {"surfaceId": "t"}},
        {"version": "1.0", "updateComponents": {"surfaceId": "s", "components": components}},
    ]
    snapshot = deepcopy(messages)

    refreshed = _with_surface_data(messages, {"title": "New"})

    assert messages == snapshot
    assert refreshed[0]["createSurface"]["dataModel"] == {"data": {"title": "New"}, "kept": 1}
    assert refreshed[0]["createSurface"]["components"] is components
    assert refreshed[1]["createSurface"]["dataModel"] == {"data": {"title": "New"}}
    assert refreshed[2] is messages[2]


@pytest.mark.parametrize("number", [1e16, 2.5e20, -0.0, 1.5, 12])
def test_report_replay_compares_the_submitted_persistent_fingerprint(number: float, repository_under_test: InMemoryGenerationRepository) -> None:
    settings = _settings(_request())
    body = {"contract_version": "1.0", "request_id": f"request.{uuid4().hex}", "question": "Show the value", "locale": "en", "data": {"value": number}}
    with TestClient(create_app(settings, repository=repository_under_test)) as client:
        first = client.post("/v1/report-generations?engine=offline", json=body, headers=_headers("same"))
        assert first.status_code == 200
        gc.collect()
        replay = client.post("/v1/report-generations?engine=offline", json=body, headers=_headers("same"))
        assert replay.status_code == 200, replay.text
        assert replay.json()["run_id"] == first.json()["run_id"]
        changed = {**body, "data": {"value": number + 1}}
        if changed["data"] != body["data"]:
            assert client.post("/v1/report-generations?engine=offline", json=changed, headers=_headers("same")).status_code == 409


@pytest.mark.parametrize("product", ["widget", "report"])
def test_delayed_async_subscription_recovers_the_complete_terminal_result(product: str, repository_under_test: InMemoryGenerationRepository) -> None:
    settings = _settings(_request())
    body = _request() if product == "widget" else {"contract_version": "1.0", "request_id": f"request.{uuid4().hex}", "question": "Show the value", "locale": "en", "data": {"value": 1}}
    with TestClient(create_app(settings, repository=repository_under_test)) as client:
        accepted = client.post(f"/v1/{product}-generations?engine=offline", json=body, headers={**_headers("async"), "Prefer": "respond-async"})
        assert accepted.status_code == 202
        payload = accepted.json()
        # Wait by time, not by a number of polls: on a busy runner the offline run can take longer
        # than 100 back-to-back polls (about half a second), and the run is still `running` then.
        deadline = time.monotonic() + 30
        final = client.get(payload["status_url"], headers=_headers())
        while final.json()["status"] != "completed" and time.monotonic() < deadline:
            time.sleep(0.01)
            final = client.get(payload["status_url"], headers=_headers())
        assert final.json()["status"] == "completed"
        assert client.portal is not None
        client.portal.call(asyncio.sleep, 0.01)
        gc.collect()
        events = client.get(payload["event_url"], headers=_headers())
        frames = [json.loads(line[6:]) for line in events.text.splitlines() if line.startswith("data: ")]
        # The run's events stay in memory, so a late subscriber replays all of them.
        assert [frame["event"] for frame in frames][0] == "started"
        assert frames[-1]["event"] == "completed"
        assert [frame["sequence"] for frame in frames] == list(range(len(frames)))
        field = "artifact" if product == "widget" else "report"
        assert frames[-1][field] is not None
        assert frames[-1][field] == final.json()[field]
        assert frames[-1]["run_id"] == payload["run_id"]


def test_http_refreshes_and_idempotent_replays_share_all_revisions(repository_under_test: InMemoryGenerationRepository) -> None:
    settings = _settings(_request())
    body = _request()
    with TestClient(create_app(settings, repository=repository_under_test), raise_server_exceptions=False) as client:
        initial = client.post("/v1/widget-generations?engine=offline", json=body, headers=_headers("same"))
        assert initial.status_code == 200
        run = initial.json()["run_id"]
        before = initial.json()["artifact"]["revision"]
        def call(index: int) -> tuple[str, int, int | None]:
            if index % 2:
                response = client.post("/v1/widget-generations?engine=offline", json=body, headers=_headers("same"))
                return "replay", response.status_code, None
            response = client.post(f"/v1/widget-generations/{run}/data-updates", json={"data": body["data"]}, headers=_headers())
            return "refresh", response.status_code, response.json().get("revision")
        with ThreadPoolExecutor(max_workers=20) as executor:
            results = list(executor.map(call, range(40)))
        assert all(status == 200 for _, status, _ in results), results
        assert sorted(revision for kind, _, revision in results if kind == "refresh" and revision is not None) == list(range(before + 1, before + 21))
        final = client.get(f"/v1/widget-generations/{run}", headers=_headers()).json()
        assert final["artifact"]["revision"] == before + 20

@pytest.mark.parametrize("phase", ["before", "after"])
def test_uncertain_refresh_reconciles_preexisting_holders_before_the_next_cas(
    phase: str, repository_under_test: InMemoryGenerationRepository, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def scenario() -> None:
        store = GenerationStore(repository=repository_under_test)
        principal = Principal("tenant.uncertain", uuid4().hex, "test", frozenset())
        body = deepcopy(_request())
        body["data"] = {"title": "Initial"}
        request = GenerateRequest.model_validate(body)
        record, _ = await store.create_or_get(
            run_id=f"run.{uuid4().hex}",
            principal=principal,
            idempotency_key="one",
            request=request,
            engine="offline",
        )
        record.projection_plan = {"private": "the frozen plan"}
        await store.append_event(
            record.run_id,
            GenerationEvent.model_validate(
                {
                    "contract_version": "1.0",
                    "event": "completed",
                    "request_id": request.request_id,
                    "run_id": record.run_id,
                    "sequence": 0,
                    "stage": "completed",
                    "artifact": _fake_artifact(request, record.run_id).model_dump(mode="json"),
                }
            ),
        )
        old_events = list(record.events)
        entered, release = threading.Event(), threading.Event()
        save = repository_under_test.save_run
        armed = True

        def uncertain(snapshot: Any) -> None:
            nonlocal armed
            if armed and snapshot.data_updates == 1:
                armed = False
                if phase == "after":
                    save(snapshot)  # Actual PG transaction commits before confirmation fails.
                entered.set()
                assert release.wait(5)
                raise OSError("Write confirmation lost")
            save(snapshot)

        monkeypatch.setattr(repository_under_test, "save_run", uncertain)
        first = _refresh_for_record(record)
        first.messages[0]["updateDataModel"]["value"] = {"title": "First"}
        stale = _refresh_for_record(record)
        stale.messages[0]["updateDataModel"]["value"] = {"title": "Second"}
        writer = asyncio.create_task(
            store.commit_data_update(record.run_id, expected=0, update=first)
        )
        assert await asyncio.to_thread(entered.wait, 3)
        second_holder = await store.get(record.run_id, principal)
        assert second_holder is record and second_holder.data_updates == 0
        queued = asyncio.create_task(
            store.commit_data_update(record.run_id, expected=0, update=stale)
        )
        release.set()
        with pytest.raises(OSError, match="confirmation"):
            await writer
        committed = await queued
        if phase == "after":
            assert committed is None and second_holder.data_updates == 1
            next_update = _refresh_for_record(second_holder)
            next_update.messages[0]["updateDataModel"]["value"] = {"title": "Second"}
            assert (
                await store.commit_data_update(record.run_id, expected=1, update=next_update) == 2
            )
        else:
            assert committed == 1
        assert await store.get(record.run_id, principal) is record
        assert not record.persistence_uncertain
        assert record.events == old_events  # Never rewrite historical SSE artifacts.
        saved = repository_under_test.find_run(record.run_id)
        assert saved is not None and saved.artifact is not None
        assert saved.data_updates == (2 if phase == "after" else 1)
        assert saved.artifact["messages"][0]["createSurface"]["dataModel"]["data"] == {
            "title": "Second"
        }
        assert record.projection_plan == {"private": "the frozen plan"}

    asyncio.run(scenario())


def test_uncertain_refresh_keeps_its_marker_when_durable_recovery_also_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        repository = InMemoryGenerationRepository()
        store = GenerationStore(repository=repository)
        principal = Principal("tenant.recovery", uuid4().hex, "test", frozenset())
        request = GenerateRequest.model_validate(_request())
        record, _ = await store.create_or_get(
            run_id=f"run.{uuid4().hex}", principal=principal, idempotency_key="one", request=request
        )
        record.artifact = _fake_artifact(request, record.run_id)
        store._cache_record(record)
        save = repository.save_run

        def uncertain(snapshot: Any) -> None:
            save(snapshot)
            raise OSError("Confirmation lost")

        monkeypatch.setattr(repository, "save_run", uncertain)
        with pytest.raises(OSError):
            await store.commit_data_update(
                record.run_id, expected=0, update=_refresh_for_record(record)
            )
        find = repository.find_run

        def unavailable(run_id: str) -> Any:
            raise OSError("Recovery unavailable")

        monkeypatch.setattr(repository, "find_run", unavailable)
        with pytest.raises(OSError, match="Recovery"):
            await store.get(record.run_id, principal)
        assert record.persistence_uncertain and record.data_updates == 0
        with pytest.raises(OSError, match="Recovery"):
            await store.commit_data_update(
                record.run_id, expected=0, update=_refresh_for_record(record)
            )
        assert record.persistence_uncertain
        monkeypatch.setattr(repository, "find_run", find)
        recovered = await store.get(record.run_id, principal)
        assert recovered is record and record.data_updates == 1 and not record.persistence_uncertain

    asyncio.run(scenario())


@pytest.mark.parametrize("phase", ["before", "after"])
def test_http_recovers_an_uncertain_refresh_without_reusing_a_committed_revision(
    phase: str, repository_under_test: InMemoryGenerationRepository, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = _settings(_request())
    body = _request()
    body.update(question="Show title", answer=None, data={"title": "Initial"})
    app = create_app(settings, repository=repository_under_test)
    with TestClient(app, raise_server_exceptions=False) as client:
        initial = client.post(
            "/v1/widget-generations?engine=offline", json=body, headers=_headers("one")
        ).json()
        run = initial["run_id"]
        principal = STUDIO_PRINCIPAL
        assert client.portal is not None
        store = cast(GenerationStore, app.state.generations.store)
        holder = client.portal.call(lambda: store.get(run, principal))
        assert holder is not None
        save = repository_under_test.save_run
        armed = True

        def uncertain(snapshot: Any) -> None:
            nonlocal armed
            if armed and snapshot.data_updates == 1:
                armed = False
                if phase == "after":
                    save(snapshot)
                raise OSError("Confirmation lost")
            save(snapshot)

        monkeypatch.setattr(repository_under_test, "save_run", uncertain)
        failed = client.post(
            f"/v1/widget-generations/{run}/data-updates",
            json={"data": {"title": "First"}},
            headers=_headers(),
        )
        assert failed.status_code == 500
        latest = client.get(f"/v1/widget-generations/{run}", headers=_headers()).json()
        assert latest["artifact"]["revision"] == (1 if phase == "after" else 0)
        recovered = client.post(
            f"/v1/widget-generations/{run}/data-updates",
            json={"data": {"title": "Second"}},
            headers=_headers(),
        )
        assert recovered.status_code == 200
        assert recovered.json()["revision"] == (2 if phase == "after" else 1)
        assert holder.data_updates == recovered.json()["revision"]
        assert not holder.persistence_uncertain
