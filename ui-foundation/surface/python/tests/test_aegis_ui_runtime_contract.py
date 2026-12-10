from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator
import pytest

from littlepress_contracts.contracts.aegis_runtime import (
    PROGRAM_RUNTIME_LIMITS,
    AegisRuntimeError,
    build_aegis_runtime_schemas,
    parse_aegis_runtime_manifest,
)
from littlepress_contracts.contracts.aegis_ui_runtime import (
    AEGIS_UI_HOST_LIMITS,
    build_aegis_ui_runtime_schemas,
    parse_aegis_ui_environment,
    parse_aegis_ui_envelope,
    parse_aegis_ui_runtime_manifest,
)

ROOT = Path(__file__).resolve().parents[2]
RUNTIMES = ROOT.parent / "aegis/spec/runtime"
REGISTERED = RUNTIMES / "aegis-quickjs-ui/2.0.0/manifest.json"
IDENTITY = {
    "bridge_version": 1,
    "instance_id": "instance-1",
    "session_id": "session-1",
    "execution_epoch": 1,
    "request_id": "request-1",
}


def _manifest() -> dict[str, Any]:
    value: dict[str, Any] = json.loads(REGISTERED.read_text())
    return value


def _envelope(kind: str, payload: Any) -> dict[str, Any]:
    return {**IDENTITY, "kind": kind, "payload": payload}


def test_registered_manifest_is_valid_and_schema_copies_match() -> None:
    manifest = parse_aegis_ui_runtime_manifest(_manifest())
    assert (manifest.runtime_id, manifest.runtime_version) == ("aegis-quickjs-ui", "2.0.0")
    assert manifest.image_limits is None
    schemas = build_aegis_ui_runtime_schemas()
    assert json.loads((ROOT / "contracts/schema/aegis-ui-runtime.json").read_text()) == schemas
    Draft202012Validator(schemas["manifest"]).validate(_manifest())
    registered_210 = RUNTIMES / "aegis-quickjs-ui/2.1.0/manifest.json"
    raw_210 = json.loads(registered_210.read_text())
    manifest_210 = parse_aegis_ui_runtime_manifest(raw_210)
    assert (manifest_210.runtime_id, manifest_210.runtime_version) == ("aegis-quickjs-ui", "2.1.0")
    assert manifest_210.image_limits is not None
    assert "image/svg+xml" not in manifest_210.image_limits.media_types
    Draft202012Validator(schemas["manifest"]).validate(raw_210)
    # 2.2.0 and 2.3.0 keep the 2.1.0 image contract.
    for version in ("2.2.0", "2.3.0"):
        raw = {**deepcopy(raw_210), "runtime_version": version}
        manifest = parse_aegis_ui_runtime_manifest(raw)
        assert manifest.runtime_version == version
        assert manifest.image_limits == manifest_210.image_limits
        Draft202012Validator(schemas["manifest"]).validate(raw)


def test_scene_runtime_keeps_the_image_contract() -> None:
    for version in ("2.2.0", "2.3.0"):
        missing_limits = {**json.loads((RUNTIMES / "aegis-quickjs-ui/2.1.0/manifest.json").read_text()), "runtime_version": version}
        del missing_limits["image_limits"]
        with pytest.raises(AegisRuntimeError):
            parse_aegis_ui_runtime_manifest(missing_limits)


def test_image_limits_are_version_gated_and_raster_only() -> None:
    raw_210 = json.loads((RUNTIMES / "aegis-quickjs-ui/2.1.0/manifest.json").read_text())
    with_limits_on_200 = {**_manifest(), "image_limits": deepcopy(raw_210["image_limits"])}
    missing_limits_on_210 = deepcopy(raw_210)
    del missing_limits_on_210["image_limits"]
    svg_media = deepcopy(raw_210)
    svg_media["image_limits"]["media_types"] = ["image/png", "image/svg+xml"]
    total_below_max = deepcopy(raw_210)
    total_below_max["image_limits"]["total_bytes"] = total_below_max["image_limits"]["max_bytes"] - 1
    pixels_over_side = deepcopy(raw_210)
    pixels_over_side["image_limits"]["max_side"] = 100
    pixels_over_side["image_limits"]["max_pixels"] = 20_000
    dup_media = deepcopy(raw_210)
    dup_media["image_limits"]["media_types"] = ["image/png", "image/png"]
    for rejected in (with_limits_on_200, missing_limits_on_210, svg_media, total_below_max, pixels_over_side, dup_media):
        with pytest.raises(AegisRuntimeError):
            parse_aegis_ui_runtime_manifest(rejected)


def test_the_two_runtimes_do_not_accept_each_others_manifest() -> None:
    with pytest.raises(AegisRuntimeError):
        parse_aegis_runtime_manifest(_manifest())
    first = json.loads((RUNTIMES / "aegis-quickjs-2d/1.0.0/manifest.json").read_text())
    with pytest.raises(AegisRuntimeError):
        parse_aegis_ui_runtime_manifest(first)
    # Adding the second runtime leaves the first runtime's exported schema as it was.
    assert json.loads((ROOT / "contracts/schema/aegis-runtime.json").read_text()) == (
        build_aegis_runtime_schemas()
    )


def test_modules_are_listed_once_and_cannot_replace_a_fixed_file() -> None:
    module = {
        "asset_key": "scene3d.js",
        "media_type": "text/javascript",
        "size_bytes": 10,
        "sha256": "a" * 64,
    }
    accepted = _manifest()
    accepted["modules"] = [module]
    assert parse_aegis_ui_runtime_manifest(accepted).modules[0].asset_key == "scene3d.js"
    for changed in (
        [module, deepcopy(module)],
        [{**module, "asset_key": "worker.js"}],
        [{**module, "asset_key": "manifest.json"}],
        [{**module, "asset_key": "scene3d.wasm"}],
        [{**module, "media_type": "text/html"}],
        [{**module, "size_bytes": AEGIS_UI_HOST_LIMITS["runtime_bytes"]}],
    ):
        rejected = _manifest()
        rejected["modules"] = changed
        with pytest.raises(AegisRuntimeError):
            parse_aegis_ui_runtime_manifest(rejected)
    missing = _manifest()
    del missing["modules"]
    with pytest.raises(AegisRuntimeError):
        parse_aegis_ui_runtime_manifest(missing)


def test_report_and_content_size_are_bounded() -> None:
    schema = Draft202012Validator(build_aegis_ui_runtime_schemas()["envelope"])
    for accepted in (
        _envelope("report", {"name": "won", "data": {"score": 3}}),
        _envelope("report", {"name": "quiz.done", "data": None}),
        _envelope("content_size", {"width": 390, "height": 640}),
        _envelope("first_frame", {"state_revision": 0}),
    ):
        assert parse_aegis_ui_envelope(accepted).kind == accepted["kind"]
        schema.validate(accepted)
    for rejected in (
        _envelope("report", {"name": "has space", "data": 1}),
        _envelope("report", {"name": "won"}),
        _envelope("report", {"name": "won", "data": 1, "extra": 1}),
        _envelope("content_size", {"width": 390, "height": 100001}),
        _envelope("content_size", {"width": -1, "height": 10}),
        _envelope("frame", {}),
        _envelope("report", {"name": "big", "data": "x" * AEGIS_UI_HOST_LIMITS["message_bytes"]}),
    ):
        with pytest.raises(AegisRuntimeError):
            parse_aegis_ui_envelope(rejected)


def test_report_data_is_limited_in_utf8_bytes() -> None:
    limit = AEGIS_UI_HOST_LIMITS["report_bytes"]
    # The two quotes of the JSON string count, as they do in the other Hosts.
    assert parse_aegis_ui_envelope(_envelope("report", {"name": "ok", "data": "x" * (limit - 2)}))
    for data in ("x" * (limit - 1), "界" * (limit // 3 + 1), {"rows": ["界" * 100] * 7}):
        assert len(str(data)) < limit
        with pytest.raises(AegisRuntimeError):
            parse_aegis_ui_envelope(_envelope("report", {"name": "big", "data": data}))


APPEARANCE: dict[str, Any] = {
    "color": {
        "bg": "#ffffff", "surface": "#f5f6f8", "border": "#d9dde3", "text": "#17212b",
        "muted": "#5b6877", "accent": "#1f5fd0", "accentText": "#ffffff", "positive": "#17723b",
        "danger": "#b42318", "warning": "#9a5b00", "track": "#e3e6eb80",
    },
    "text": {"body": 17, "title": 22.5, "heading": 18, "caption": 14},
    "boldText": False,
    "minTouchTarget": 48,
    "controlHeight": 40,
    "radius": {"control": 8, "card": 12, "pill": 999},
    "space": {"gap": 12, "cardPadding": 14, "cardGap": 10},
}
ENVIRONMENT: dict[str, Any] = {"theme": "light", "locale": "zh-CN", "reducedMotion": False}


def _changed(path: str, value: Any) -> dict[str, Any]:
    environment = deepcopy({**ENVIRONMENT, "appearance": APPEARANCE})
    *parents, last = path.split(".")
    target = environment
    for part in parents:
        target = target[part]
    if value is _DELETE:
        del target[last]
    else:
        target[last] = value
    return environment


_DELETE = object()


def test_environment_appearance_is_optional_and_checked() -> None:
    schemas = build_aegis_ui_runtime_schemas()
    schema = Draft202012Validator(schemas["environment"])
    envelope_schema = Draft202012Validator(schemas["envelope"])
    with_appearance = {**ENVIRONMENT, "appearance": APPEARANCE}
    for accepted in (ENVIRONMENT, with_appearance):
        parsed = parse_aegis_ui_environment(accepted)
        assert parsed.model_dump(exclude_none=True) == accepted
        schema.validate(accepted)
        message = _envelope("environment", accepted)
        # Without appearance the payload stays without it, not with a null.
        assert parse_aegis_ui_envelope(message).payload == accepted
        envelope_schema.validate(message)
    for rejected in (
        {**ENVIRONMENT, "appearance": None},
        {**ENVIRONMENT, "theme": "sepia"},
        {**ENVIRONMENT, "extra": 1},
        _changed("appearance.color.bg", "white"),
        _changed("appearance.color.bg", "#fff"),
        _changed("appearance.color.text", "#17212b8"),
        _changed("appearance.color.track", _DELETE),
        _changed("appearance.color.shadow", "#000000"),
        _changed("appearance.text.body", 4),
        _changed("appearance.text.caption", _DELETE),
        _changed("appearance.text.body", "17px"),
        _changed("appearance.boldText", 1),
        _changed("appearance.minTouchTarget", 200),
        _changed("appearance.radius.pill", -1),
        _changed("appearance.space.gap", 65),
    ):
        with pytest.raises(AegisRuntimeError):
            parse_aegis_ui_environment(rejected)
        with pytest.raises(AegisRuntimeError):
            parse_aegis_ui_envelope(_envelope("environment", rejected))
        assert not envelope_schema.is_valid(_envelope("environment", rejected))


# The shared Host conformance set: the Web, Android and iOS Hosts read the same file.
HOST_CASES: dict[str, Any] = json.loads(
    (ROOT / "contracts/fixtures/aegis-ui-host-conformance.json").read_text(encoding="utf-8")
)


def _apply(base: dict[str, Any], changes: list[dict[str, Any]]) -> dict[str, Any]:
    value = deepcopy(base)
    for change in changes:
        *parents, last = change["path"]
        target: Any = value
        for part in parents:
            target = target[part]
        if change.get("remove"):
            del target[last]
        else:
            target[last] = deepcopy(change["value"])
    return value


def test_shared_host_limits_are_the_contract_limits() -> None:
    limits = HOST_CASES["limits"]
    for name, value in limits.items():
        if name in AEGIS_UI_HOST_LIMITS:
            assert AEGIS_UI_HOST_LIMITS[name] == value, name
    assert limits["asset_bytes"] == PROGRAM_RUNTIME_LIMITS["runtime_bytes"]


@pytest.mark.parametrize("case", HOST_CASES["manifest_cases"], ids=lambda case: case["name"])
def test_shared_manifest_cases(case: dict[str, Any]) -> None:
    manifest = _apply(HOST_CASES["manifest"], case["changes"])
    schema = Draft202012Validator(build_aegis_ui_runtime_schemas()["manifest"])
    if case["valid"]:
        parse_aegis_ui_runtime_manifest(manifest)
    else:
        with pytest.raises(AegisRuntimeError):
            parse_aegis_ui_runtime_manifest(manifest)
    # The Schema alone cannot count bytes across files or compare module keys.
    if case["valid"]:
        schema.validate(manifest)


@pytest.mark.parametrize("case", HOST_CASES["envelope_cases"], ids=lambda case: case["name"])
def test_shared_envelope_cases(case: dict[str, Any]) -> None:
    message = {**HOST_CASES["envelope_identity"], "kind": case["kind"], "payload": case["payload"]}
    if "data_bytes" in case:
        text = json.dumps(case["payload"]["data"], ensure_ascii=False, separators=(",", ":"))
        assert len(text.encode("utf-8")) == case["data_bytes"]
    if case["valid"]:
        parse_aegis_ui_envelope(message)
    else:
        with pytest.raises(AegisRuntimeError):
            parse_aegis_ui_envelope(message)
