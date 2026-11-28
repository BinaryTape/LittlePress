from __future__ import annotations

from copy import deepcopy
from typing import Any

import littlepress_foundation.contracts.a2ui as a2ui_contract
import littlepress_foundation.contracts.a2ui.validation as envelope
from pytest import MonkeyPatch

from littlepress_foundation.contracts.a2ui import (
    A2UI_MEDIA_TYPE,
    A2UI_PROTOCOL_SEMVER,
    A2UI_PROTOCOL_VERSION,
    A2UI_SCHEMA_COMMIT,
    a2ui_schema_integrity_errors,
    load_a2ui_schemas,
    protocol_descriptor,
)


def test_protocol_metadata_comes_from_the_pin() -> None:
    assert A2UI_PROTOCOL_SEMVER == "1.0"
    assert A2UI_PROTOCOL_VERSION == "v1.0"
    assert A2UI_MEDIA_TYPE == "application/a2ui+json"
    assert A2UI_SCHEMA_COMMIT == "05437cb7283a5f6e09eec4c4cd627d3f88072e48"
    assert protocol_descriptor() == {
        "version": A2UI_PROTOCOL_VERSION,
        "schema": "agent_to_renderer",
        "schema_commit": A2UI_SCHEMA_COMMIT,
        "media_type": A2UI_MEDIA_TYPE,
    }


def test_complete_schema_suite_is_loadable_and_matches_the_pin() -> None:
    schemas = load_a2ui_schemas()

    assert len(schemas) == 11
    assert schemas["agent_to_renderer.json"]["$id"].startswith(
        "https://a2ui.org/specification/v1_0/"
    )
    assert a2ui_schema_integrity_errors() == []


def test_loaded_objects_do_not_mutate_cached_contract_data() -> None:
    schema = load_a2ui_schemas()["agent_to_renderer.json"]
    schema["$id"] = "changed"

    assert load_a2ui_schemas()["agent_to_renderer.json"]["$id"] != "changed"


def test_integrity_reports_a_missing_schema_resource(monkeypatch: MonkeyPatch) -> None:
    original = a2ui_contract._resource_bytes

    def missing_one(filename: str) -> bytes:
        if filename == "common_types.json":
            raise FileNotFoundError(filename)
        return original(filename)

    monkeypatch.setattr(a2ui_contract, "_resource_bytes", missing_one)

    assert a2ui_schema_integrity_errors() == ["Missing A2UI schema resource: common_types.json"]


def test_integrity_reports_a_checksum_mismatch(monkeypatch: MonkeyPatch) -> None:
    original = a2ui_contract._resource_bytes

    def tamper_one(filename: str) -> bytes:
        if filename == "common_types.json":
            return b"tampered"
        return original(filename)

    monkeypatch.setattr(a2ui_contract, "_resource_bytes", tamper_one)

    assert a2ui_schema_integrity_errors() == [
        "Checksum mismatch for A2UI schema: common_types.json"
    ]


# --- The envelope check: the quick check first, the full one for anything it refuses ------

_SURFACE: list[dict[str, Any]] = [
    {
        "version": "v1.0",
        "createSurface": {
            "surfaceId": "surface.test",
            "catalogId": "littlepress.ai:test",
            "sendDataModel": True,
            "metadata": {"extensions": {"littlepress": {"surfaceType": "chat_widget"}}},
            "components": [
                {"id": "root", "component": "LPStack_Default", "children": ["text_01"], "gap": "md"},
                {"id": "text_01", "component": "LPText_Default", "text": {"path": "/data/title"}},
            ],
            "dataModel": {"data": {"title": "A title"}},
        },
    }
]


def _broken() -> list[list[dict[str, Any]]]:
    def changed(change: Any) -> list[dict[str, Any]]:
        messages = deepcopy(_SURFACE)
        change(messages[0])
        return messages

    def components(message: dict[str, Any]) -> list[Any]:
        items: list[Any] = message["createSurface"]["components"]
        return items

    return [
        changed(lambda m: components(m)[1].pop("id")),
        changed(lambda m: components(m)[1].pop("component")),
        changed(lambda m: components(m)[1].__setitem__("component", "Surface")),
        changed(lambda m: components(m)[1].__setitem__("component", 4)),
        changed(lambda m: components(m)[1].__setitem__("accessibility", {"live": "loud"})),
        changed(lambda m: components(m).append("not a component")),
        changed(lambda m: m["createSurface"].__setitem__("components", [])),
        changed(lambda m: m.__setitem__("version", "v0.9")),
        changed(lambda m: m.__setitem__("extra", True)),
    ]


def test_a_message_list_the_quick_check_passes_is_not_checked_again(
    monkeypatch: MonkeyPatch,
) -> None:
    """``Component``'s ``unevaluatedProperties`` walk cannot fail here and is left out."""
    assert envelope._quick_envelope_validator() is not None

    def full() -> Any:
        raise AssertionError("the full envelope check ran for messages the quick one passed")

    monkeypatch.setattr(envelope, "_envelope_validator", full)
    assert envelope.validate_a2ui_envelope_messages(_SURFACE) == []


def test_the_quick_envelope_check_passes_and_refuses_what_the_full_one_does() -> None:
    quick = envelope._quick_envelope_validator()
    full = envelope._envelope_validator()
    assert quick is not None
    for messages in [_SURFACE, *_broken()]:
        assert quick.is_valid(messages) == full.is_valid(messages)
        issues = sorted(
            envelope.A2UIValidationIssue(
                path="/messages/" + "/".join(str(part) for part in error.absolute_path)
                if error.absolute_path
                else "/messages",
                message=error.message,
            )
            for error in full.iter_errors(messages)
        )
        assert envelope.validate_a2ui_envelope_messages(messages) == issues
