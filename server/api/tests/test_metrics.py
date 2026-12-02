"""Optional Prometheus `/metrics`: registry, exposition format, gating and privacy."""

from __future__ import annotations

import threading

from fastapi.testclient import TestClient

from littlepress_api.core.config import Settings
from littlepress_api.main import create_app
from littlepress_api.platform.metrics import MAX_SERIES, OTHER, Registry, clamp

from test_widget_generations import FakeGenerator, _request

TOKEN = "lp_test_metrics_token_00001"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
SECRET_TEXT = "ultra-secret-customer-question"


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
    assert 'littlepress_generation_first_event_seconds_count{product="widget",model="other"} 1' in text
    assert 'littlepress_generation_duration_seconds_count{product="widget",model="other",outcome="completed"} 1' in text
    assert 'littlepress_answer_compiles_total{format="lp-mdx"} 1' in text
    assert 'littlepress_answer_downgrades_total{code="unknown_tag"} 1' in text
    assert SECRET_TEXT not in text and "bogus-tag" not in text and "m-1" not in text
