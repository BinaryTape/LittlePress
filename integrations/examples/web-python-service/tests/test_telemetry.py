from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json
from typing import Any

from app import SAMPLES_DIR
from telemetry import CLEAR_AT_C, EVENTS_SHOWN, WARNING_AT_C, SimulatedLine, open_live_source


def clock() -> Any:
    now = datetime(2026, 12, 20, 8, 0, tzinfo=UTC)

    def tick() -> datetime:
        nonlocal now
        now += timedelta(seconds=2)
        return now

    return tick


def sample_data() -> dict[str, Any]:
    raw = json.loads((SAMPLES_DIR / "monitor.json").read_text(encoding="utf-8"))
    return dict(raw["data"])


def test_readings_keep_the_generated_shape_and_types() -> None:
    base = sample_data()
    data = SimulatedLine(clock=clock()).next_data(base)

    assert data.keys() == base.keys()
    assert data["title"] == base["title"] and data["device_id"] == base["device_id"]
    for key in ("status", "status_tone", "summary"):
        assert type(data[key]) is type(base[key])
    assert [row.keys() for row in data["metrics"]] == [row.keys() for row in base["metrics"]]
    assert [row["label"] for row in data["metrics"]] == [row["label"] for row in base["metrics"]]
    assert all(isinstance(row["value"], str) for row in data["metrics"])
    assert all(set(item) == {"id", "title", "meta"} for item in data["items"])
    assert data["summary"] == "Last reading at 08:00:04 UTC."


def test_values_keep_one_width_so_the_renderer_keeps_one_size() -> None:
    # The Web renderer shrinks metric values longer than five characters.
    line, base = SimulatedLine(clock=clock()), sample_data()
    for _ in range(80):
        assert all(len(row["value"]) <= 5 for row in line.next_data(base)["metrics"])


def test_the_same_seed_repeats_the_same_readings() -> None:
    first, second = SimulatedLine(clock=clock()), SimulatedLine(clock=clock())
    base = sample_data()
    assert [first.next_data(base) for _ in range(20)] == [second.next_data(base) for _ in range(20)]


def test_a_hot_line_warns_once_and_clears_below_the_lower_threshold() -> None:
    line = SimulatedLine(clock=clock())
    base = sample_data()
    readings = [line.next_data(base) for _ in range(80)]

    statuses = [data["status"] for data in readings]
    assert "Warning" in statuses and "Running" in statuses
    for data in readings:
        temperature = float(data["metrics"][0]["value"])
        if data["status"] == "Running":
            assert data["status_tone"] == "positive"
            assert temperature <= WARNING_AT_C
        else:
            assert data["status_tone"] == "warning"
            assert temperature >= CLEAR_AT_C
    final = readings[-1]["items"]
    assert len(final) == EVENTS_SHOWN
    assert len({item["id"] for item in final}) == EVENTS_SHOWN
    assert final[0]["meta"] > final[-1]["meta"]  # newest first


def test_only_the_known_line_has_a_source() -> None:
    assert open_live_source("line-2") is not None
    assert open_live_source("line-9") is None
