from __future__ import annotations

from collections.abc import Callable
from copy import deepcopy
from importlib.resources import files
import json
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator
import pytest

from littlepress_foundation.contracts.aegis_runtime import (
    PROGRAM_RUNTIME_LIMITS,
    AegisRuntimeError,
    build_aegis_runtime_schemas,
    parse_aegis_action_outcome,
    parse_aegis_envelope,
    parse_aegis_frame,
    parse_aegis_input,
    parse_aegis_runtime_manifest,
    parse_aegis_state,
)
from littlepress_foundation.contracts.aegis import build_aegis_schema

ROOT = Path(__file__).resolve().parents[2]
CASES = json.loads((ROOT / "contracts/fixtures/aegis-runtime-conformance.json").read_text())
PARSERS = {
    "manifest": parse_aegis_runtime_manifest,
    "envelope": parse_aegis_envelope,
    "frame": parse_aegis_frame,
    "state": parse_aegis_state,
    "input": parse_aegis_input,
    "action_outcome": parse_aegis_action_outcome,
}


def test_runtime_limits_match_r1_host_budget() -> None:
    assert PROGRAM_RUNTIME_LIMITS == {
        "manifest_bytes": 65536,
        "runtime_bytes": 5242880,
        "message_bytes": 32768,
        "container_depth": 32,
        "frame_primitives": 500,
        "frame_targets": 100,
        "coordinate": 65536,
        "canvas_pixels": 4000000,
        "heap_bytes": 8388608,
        "stack_bytes": 262144,
        "initialization_ms": 500,
        "evaluation_ms": 60,
        "promise_jobs": 256,
        "messages_per_turn": 32,
        "worker_timeout_ms": 700,
        "first_frame_ms": 10000,
        "action_pending": 32,
        "invocation_records": 256,
    }


def test_schemas_are_generated_packaged_and_valid() -> None:
    schemas = build_aegis_runtime_schemas()
    assert schemas == json.loads((ROOT / "contracts/schema/aegis-runtime.json").read_text())
    assert schemas == json.loads(
        files("littlepress_foundation.contracts.spec.aegis")
        .joinpath("aegis-runtime.json")
        .read_text()
    )
    for schema in schemas.values():
        Draft202012Validator.check_schema(schema)
    frame = schemas["frame"]
    fallback_pattern = build_aegis_schema()["$defs"]["AegisFallback"]["properties"]["text"][
        "pattern"
    ]
    assert frame["properties"]["summary"]["pattern"] == fallback_pattern
    assert frame["$defs"]["Target"]["properties"]["label"]["pattern"] == fallback_pattern


@pytest.mark.parametrize("name", PARSERS)
def test_public_parsers_accept_bounded_wire_values(name: str) -> None:
    payload = deepcopy(CASES[name])
    parsed = PARSERS[name](payload)
    assert parsed.model_dump(exclude_unset=True) == payload
    assert PARSERS[name](json.dumps(payload)).model_dump(exclude_unset=True) == payload
    assert Draft202012Validator(build_aegis_runtime_schemas()[name]).is_valid(payload)


@pytest.mark.parametrize("case", CASES["frame_text_cases"], ids=lambda case: case["name"])
def test_frame_text_has_readable_summary_and_target_names(case: dict[str, Any]) -> None:
    frame = deepcopy(CASES["frame"])
    for change in case["changes"]:
        parent = frame
        for part in change["path"][:-1]:
            parent = parent[part]
        parent[change["path"][-1]] = change["value"]
    assert (
        Draft202012Validator(build_aegis_runtime_schemas()["frame"]).is_valid(frame)
        is case["valid"]
    )
    if case["valid"]:
        assert parse_aegis_frame(frame).model_dump(exclude_unset=True) == frame
    else:
        with pytest.raises(AegisRuntimeError):
            parse_aegis_frame(frame)


def test_envelope_kind_payload_pairs_and_outcomes() -> None:
    base = deepcopy(CASES["envelope"])
    payloads = {
        "ready": {},
        "pause": {},
        "resume": {},
        "dispose": {},
        "set_output": {"name": "selectedDeviceId", "value": "device-1", "expected_revision": 3},
        "invoke": {"name": "device.open", "args": {"id": "device-1"}, "invocation_id": "invoke-1"},
        "client_effect": {"name": "openUrl", "url": "https://example.com"},
        "first_frame": {"state_revision": 3},
        "failed": {"code": "engine_failed"},
        "result": {"ok": False, "error": {"code": "denied"}},
    }
    for kind, payload in payloads.items():
        message = {**base, "kind": kind, "payload": payload}
        assert parse_aegis_envelope(message).payload == payload
        assert Draft202012Validator(build_aegis_runtime_schemas()["envelope"]).is_valid(message)
    for outcome in (
        {"status": "cancelled"},
        {"status": "rejected", "code": "denied"},
        {"status": "failed", "code": "handler_failed"},
        {"status": "unknown", "code": "timeout"},
    ):
        assert parse_aegis_action_outcome(outcome).model_dump() == outcome


@pytest.mark.parametrize(
    "name,change",
    [
        ("manifest", lambda v: v["assets"]["bootstrap_html"].update(asset_key="wrong.html")),
        ("manifest", lambda v: v["assets"]["worker_script"].update(size_bytes=5_242_881)),
        ("manifest", lambda v: v["assets"]["worker_script"].update(sha256="A" * 64)),
        ("envelope", lambda v: v.update(execution_epoch=0)),
        ("envelope", lambda v: v.update(kind="ready", payload={"secret": "PRIVATE-VALUE"})),
        ("envelope", lambda v: v.update(kind="invoke", payload={"name": "device.open"})),
        ("frame", lambda v: v["primitives"][0].update(color="javascript:alert(1)")),
        ("frame", lambda v: v["targets"].append(deepcopy(v["targets"][0]))),
        ("frame", lambda v: v["targets"][0].update(width=0)),
        ("state", lambda v: v.update(revision=True)),
        ("input", lambda v: v.update(dx=float("nan"))),
        ("action_outcome", lambda v: v.update(status="failed", code="PRIVATE-VALUE\n")),
    ],
)
def test_rejects_invalid_messages_without_input_leak(
    name: str, change: Callable[[dict[str, Any]], None]
) -> None:
    value = deepcopy(CASES[name])
    change(value)
    with pytest.raises(AegisRuntimeError) as caught:
        PARSERS[name](value)
    error = caught.value
    assert error.code.startswith("invalid_")
    assert "PRIVATE-VALUE" not in str(error)
    assert set(error.__dict__) == {"code", "path", "rule"}
    assert error.__context__ is None


def test_rejects_cycles_depth_and_executable_object_values() -> None:
    for value in (float("inf"), object(), lambda: "secret"):
        state = deepcopy(CASES["state"])
        state["inputs"]["devices"] = value
        with pytest.raises(AegisRuntimeError):
            parse_aegis_state(state)
    state = deepcopy(CASES["state"])
    state["inputs"]["devices"] = state
    with pytest.raises(AegisRuntimeError):
        parse_aegis_state(state)
    state = deepcopy(CASES["state"])
    child = state["inputs"]
    for _ in range(33):
        child["nested"] = {}
        child = child["nested"]
    with pytest.raises(AegisRuntimeError):
        parse_aegis_state(state)


def test_animation_and_elapsed_time_are_optional_bounded_wire_fields() -> None:
    frame = deepcopy(CASES["frame"])
    assert parse_aegis_frame(frame).animate is None
    assert parse_aegis_frame({**frame, "animate": True}).animate is True
    for value in ["true", 1]:
        with pytest.raises(AegisRuntimeError):
            parse_aegis_frame({**frame, "animate": value})
    input_payload = deepcopy(CASES["input"])
    assert parse_aegis_input(input_payload).elapsed_ms == 0
    assert parse_aegis_input({**input_payload, "type": "tick", "elapsed_ms": 250}).elapsed_ms == 250
    for elapsed in [-1, 251, float("nan"), float("inf"), "16"]:
        with pytest.raises(AegisRuntimeError):
            parse_aegis_input({**input_payload, "type": "tick", "elapsed_ms": elapsed})
