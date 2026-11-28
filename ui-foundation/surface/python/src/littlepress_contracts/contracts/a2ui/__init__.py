"""Load and verify the exact A2UI protocol schema used by LittlePress.

The package owns protocol bytes and metadata only. The Foundation catalog extends
the protocol, but it is deliberately not part of this module.
"""

from __future__ import annotations

from copy import deepcopy
from functools import lru_cache
import hashlib
from importlib.resources import files
import json
from typing import Any


_A2UI_SCHEMA_FILENAMES = (
    "agent_capabilities.json",
    "agent_to_renderer.json",
    "agent_to_renderer_list.json",
    "agent_to_renderer_list_wrapper.json",
    "catalog_definition.json",
    "common_types.json",
    "renderer_capabilities.json",
    "renderer_data_model.json",
    "renderer_to_agent.json",
    "renderer_to_agent_list.json",
    "renderer_to_agent_list_wrapper.json",
)


def _resource_bytes(filename: str) -> bytes:
    return files(__package__).joinpath("v1_0", filename).read_bytes()


def _read_object(filename: str) -> dict[str, Any]:
    payload = json.loads(_resource_bytes(filename))
    if not isinstance(payload, dict):
        raise ValueError(f"A2UI resource {filename} must contain a JSON object.")
    return payload


@lru_cache(maxsize=1)
def _pin() -> dict[str, Any]:
    return _read_object("PIN.json")


@lru_cache(maxsize=None)
def _schema(filename: str) -> dict[str, Any]:
    return _read_object(filename)


def _pin_string(key: str) -> str:
    value = _pin().get(key)
    if not isinstance(value, str) or not value:
        raise ValueError(f"A2UI PIN.json must define a non-empty {key!r} string.")
    return value


A2UI_PROTOCOL_SEMVER = _pin_string("protocolVersion")
A2UI_PROTOCOL_VERSION = f"v{A2UI_PROTOCOL_SEMVER}"
A2UI_MEDIA_TYPE = _pin_string("mediaType")
A2UI_SCHEMA_COMMIT = _pin_string("commit")


def load_a2ui_schemas() -> dict[str, dict[str, Any]]:
    """Load a defensive copy of the complete schema suite keyed by filename."""

    return {filename: deepcopy(_schema(filename)) for filename in _A2UI_SCHEMA_FILENAMES}


def a2ui_schema_integrity_errors() -> list[str]:
    """Return checksum and pin-shape failures without using the network."""

    expected = _pin().get("files")
    if not isinstance(expected, dict):
        return ["PIN.json must contain a files checksum map."]
    errors: list[str] = []
    if set(expected) != set(_A2UI_SCHEMA_FILENAMES):
        errors.append("PIN.json file list does not match the pinned schema allowlist.")
    for filename in _A2UI_SCHEMA_FILENAMES:
        expected_hash = expected.get(filename)
        if not isinstance(expected_hash, str):
            errors.append(f"PIN.json is missing a checksum for A2UI schema: {filename}")
            continue
        try:
            content = _resource_bytes(filename)
        except FileNotFoundError:
            errors.append(f"Missing A2UI schema resource: {filename}")
            continue
        actual_hash = hashlib.sha256(content).hexdigest()
        if actual_hash != expected_hash:
            errors.append(f"Checksum mismatch for A2UI schema: {filename}")
    return errors


def protocol_descriptor() -> dict[str, str]:
    """Return the stable protocol metadata written into LittlePress artifacts."""

    return {
        "version": A2UI_PROTOCOL_VERSION,
        "schema": "agent_to_renderer",
        "schema_commit": A2UI_SCHEMA_COMMIT,
        "media_type": A2UI_MEDIA_TYPE,
    }


from .validation import (  # noqa: E402
    A2UIValidationIssue,
    validate_a2ui_catalog,
    validate_a2ui_envelope_messages,
)


__all__ = [
    "A2UI_MEDIA_TYPE",
    "A2UI_PROTOCOL_SEMVER",
    "A2UI_PROTOCOL_VERSION",
    "A2UI_SCHEMA_COMMIT",
    "A2UIValidationIssue",
    "a2ui_schema_integrity_errors",
    "load_a2ui_schemas",
    "protocol_descriptor",
    "validate_a2ui_catalog",
    "validate_a2ui_envelope_messages",
]
