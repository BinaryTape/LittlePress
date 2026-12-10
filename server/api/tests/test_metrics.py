"""Optional Prometheus `/metrics`: registry, exposition format, gating and privacy."""

from __future__ import annotations

import asyncio
import re
import threading
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from littlepress_api.core.config import Settings
from littlepress_api.main import create_app
from littlepress_api.platform.metrics import (
    ANSWER_DIAGNOSTIC_CODES, ERROR_CODES, MAX_SERIES, OTHER, Registry, ServerMetrics, clamp,
)
from littlepress_api.runs.service import GenerationService
from littlepress_api.runs.store import GenerationStore, Principal

from littlepress_generation.answer.typeset import MATH_REASONS
from littlepress_contracts.contracts import GenerateRequest, GenerationEvent

from test_widget_generations import CATALOG_ID, FakeGenerator, _request

TOKEN = "lp_test_metrics_token_00001"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
SECRET_TEXT = "ultra-secret-customer-question"

#: The answer compiler's diagnostic reasons live in the Rust core, which exports no list of
#: codes, so the test reads them from `diagnostic_reason`'s match arms.
_CORE_REASONS = (
    Path(__file__).resolve().parents[3] / "generation/answer-core/crates/core/src/mdx/state.rs"
)


def _core_diagnostic_codes() -> frozenset[str]:
    source = _CORE_REASONS.read_text(encoding="utf-8")
    body = source.split("pub fn diagnostic_reason(", 1)[1].split("\n}\n", 1)[0]
    return frozenset(re.findall(r'^\s*"([a-z_]+)" =>', body, re.MULTILINE))


def _client(*, enabled: bool = True) -> TestClient:
    return TestClient(create_app(Settings(token=TOKEN, metrics_enabled=enabled), generator=FakeGenerator()))


def test_counter_and_histogram_render_the_text_exposition_format() -> None:
    registry = Registry()
    counter = registry.counter("t_total", "Help.", ("a",))
    histogram = registry.histogram("t_seconds", "Help.", ("a",), buckets=(1, 5))
    counter.inc("x")
    counter.inc("x", amount=2)
    histogram.observe("x", value=0.5)
    histogram.observe("x", value=3)
    histogram.observe("x", value=9)
    text = registry.render()
    assert "# TYPE t_total counter" in text and 't_total{a="x"} 3' in text
    assert 't_seconds_bucket{a="x",le="1"} 1' in text
    assert 't_seconds_bucket{a="x",le="5"} 2' in text  # cumulative
    assert 't_seconds_bucket{a="x",le="+Inf"} 3' in text
    assert 't_seconds_count{a="x"} 3' in text and 't_seconds_sum{a="x"} 12.5' in text
    assert text.endswith("\n")


def test_label_values_are_escaped() -> None:
    registry = Registry()
    registry.counter("e_total", "Help.", ("a",)).inc('q"\\\n')
    assert 'e_total{a="q\\"\\\\\\n"} 1' in registry.render()


def test_clamp_maps_unknown_values_to_other() -> None:
    assert clamp("a", {"a"}) == "a"
    assert clamp("zzz", {"a"}) == OTHER and clamp(None, {"a"}) == OTHER


def test_series_are_capped_and_the_drop_is_counted() -> None:
    registry = Registry()
    counter = registry.counter("c_total", "Help.", ("a",))
    for index in range(MAX_SERIES + 5):
        counter.inc(str(index))
    text = registry.render()
    assert text.count("c_total{") == MAX_SERIES
    assert "littlepress_metrics_dropped_series_total 5" in text


def test_the_registry_is_thread_safe() -> None:
    registry = Registry()
    counter = registry.counter("t_total", "Help.")
    def work() -> None:
        for _ in range(500):
            counter.inc()

    threads = [threading.Thread(target=work) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert "t_total 4000" in registry.render()


def test_disabled_by_default_the_route_does_not_exist() -> None:
    assert Settings(token=TOKEN).metrics_enabled is False
    with _client(enabled=False) as client:
        assert client.get("/metrics", headers=AUTH).status_code == 404


def test_enabled_route_needs_the_token() -> None:
    with _client() as client:
        assert client.get("/metrics").status_code == 401
        assert client.get("/metrics", headers={"Authorization": "Bearer wrong-wrong-wrong-1"}).status_code == 401
        ok = client.get("/metrics", headers=AUTH)
    assert ok.status_code == 200 and ok.headers["cache-control"] == "no-store"
    assert ok.headers["content-type"].startswith("text/plain; version=0.0.4")


def test_a_run_and_a_compile_produce_series_and_no_user_text() -> None:
    with _client() as client:
        run = client.post(
            "/v1/widget-generations", json=_request(intent=SECRET_TEXT), headers={**AUTH, "Idempotency-Key": "m-1"}
        )
        assert run.status_code == 200, run.text
        answer = {
            "contract_version": "1.0", "request_id": "req_m", "surface_id": "ans_m", "revision": 1,
            "answer": f"<bogus-tag>{SECRET_TEXT}</bogus-tag>", "done": True, "locale": "en",
            "format": "lp-mdx",
        }
        assert client.post("/v1/answers/compile", json=answer, headers=AUTH).status_code == 200
        text = client.get("/metrics", headers=AUTH).text
    assert 'littlepress_generation_runs_total{product="widget",model="other",outcome="completed"} 1' in text
    assert 'littlepress_generation_first_output_seconds_count{product="widget",model="other"} 1' in text
    assert 'littlepress_generation_duration_seconds_count{product="widget",model="other",outcome="completed"} 1' in text
    assert 'littlepress_answer_compiles_total{format="lp-mdx"} 1' in text
    assert 'littlepress_answer_diagnostics_total{code="unknown_tag"} 1' in text
    assert SECRET_TEXT not in text and "bogus-tag" not in text and "m-1" not in text


def _started(request: GenerateRequest, run_id: str, sequence: int = 0, event: Any = "started") -> GenerationEvent:
    return GenerationEvent(
        contract_version="1.0", event=event, request_id=request.request_id, run_id=run_id,
        sequence=sequence, stage="accepted",
    )


class _Scripted(FakeGenerator):
    """Yields `started`, then follows `mode`: `progress`, `raise`, `cancel` or `silent`."""

    def __init__(self, mode: str) -> None:
        self.mode = mode

    async def generate(self, request: Any, *, run_id: str | None = None, **_: Any) -> AsyncIterator[Any]:
        assert run_id is not None
        yield _started(request, run_id)
        if self.mode == "progress":
            yield _started(request, run_id, 1, "progress")
            async for event in FakeGenerator.generate(self, request, run_id=run_id):
                if event.event == "completed":
                    event = event.model_copy(update={"sequence": 2})
                    yield event
        elif self.mode == "raise":
            raise RuntimeError(SECRET_TEXT)
        elif self.mode == "cancel":
            raise asyncio.CancelledError


def _run_once(mode: str, models: tuple[str, ...] = ("model-a",)) -> tuple[ServerMetrics, str]:
    metrics = ServerMetrics(models)
    generator = _Scripted(mode)
    service = GenerationService(
        GenerationStore(), generator,
        live_model_ids={"widget": "model-a"}, widget_generators={"model-a": generator}, metrics=metrics,
    )
    principal = Principal("tenant.alpha", "project.demo", "test", frozenset({CATALOG_ID}))

    async def scenario() -> None:
        record, _ = await service.submit(GenerateRequest.model_validate(_request()), principal, f"k-{mode}")
        try:
            await service.run(record.run_id)
        except asyncio.CancelledError:
            pass

    asyncio.run(scenario())
    return metrics, metrics.registry.render()


def test_a_completed_run_carries_the_configured_model_and_first_output_latency() -> None:
    _, text = _run_once("progress")
    assert 'littlepress_generation_runs_total{product="widget",model="model-a",outcome="completed"} 1' in text
    assert 'littlepress_generation_first_output_seconds_count{product="widget",model="model-a"} 1' in text
    assert "first_event" not in text


def test_a_run_with_only_started_has_no_first_output() -> None:
    _, text = _run_once("silent")
    assert "littlepress_generation_first_output_seconds_count" not in text


def test_a_failed_terminal_event_is_counted_once_with_its_code() -> None:
    metrics = ServerMetrics(("model-a",))
    service = GenerationService(GenerationStore(), FakeGenerator(), metrics=metrics)
    record = type("R", (), {})()
    record.product, record.engine, record.selected_model_id = "widget", "live", "model-a"

    from datetime import UTC, datetime

    record.created_at = datetime.now(UTC)
    record.usage = type("U", (), {"model_calls": 3, "input_tokens": 10, "output_tokens": 5})()
    service._observe_run(record, "failed", "quota")
    text = metrics.registry.render()
    assert 'runs_total{product="widget",model="model-a",outcome="failed"} 1' in text
    assert 'errors_total{product="widget",code="quota"} 1' in text
    assert 'extra_model_calls_total{product="widget",model="model-a"} 2' in text


def test_a_run_that_raises_is_counted_as_failed_internal_once() -> None:
    _, text = _run_once("raise")
    assert 'runs_total{product="widget",model="model-a",outcome="failed"} 1' in text
    assert 'errors_total{product="widget",code="internal"} 1' in text
    assert SECRET_TEXT not in text


def test_a_cancelled_run_is_counted_as_cancelled_once() -> None:
    _, text = _run_once("cancel")
    assert 'runs_total{product="widget",model="model-a",outcome="cancelled"} 1' in text
    assert "errors_total{" not in text


def test_a_run_without_a_terminal_event_is_counted_as_failed_internal() -> None:
    _, text = _run_once("silent")
    assert 'runs_total{product="widget",model="model-a",outcome="failed"} 1' in text
    assert 'errors_total{product="widget",code="internal"} 1' in text


def test_a_model_bound_after_startup_is_labelled_by_name() -> None:
    metrics = ServerMetrics(("model-a",))
    service = GenerationService(GenerationStore(), FakeGenerator(), metrics=metrics)
    service.use_live_generators(
        {"model-b": FakeGenerator()}, {}, live_model_ids={"widget": "model-b", "report": None}
    )
    assert metrics.model_label("model-b") == "model-b"
    assert metrics.model_label("model-zzz") == OTHER


def test_diagnostic_and_error_code_sets_follow_generation_and_the_contract() -> None:
    # `ANSWER_DIAGNOSTIC_CODES` is hard-coded because generation exports no public list; this
    # fails when the Rust core's reasons or the typesetter's table and the set drift apart.
    core_codes = _core_diagnostic_codes()
    assert len(core_codes) == 35 and not core_codes & MATH_REASONS.keys()
    assert ANSWER_DIAGNOSTIC_CODES == frozenset({*core_codes, *MATH_REASONS})
    assert {"conflicting_path", "script_timeout", "math_invalid"} <= ANSWER_DIAGNOSTIC_CODES
    assert "internal" in ERROR_CODES and "cancelled" in ERROR_CODES
