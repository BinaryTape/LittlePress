"""Schema export and runtime validation for Foundation wire contracts."""

from __future__ import annotations

from copy import deepcopy
from functools import lru_cache
from importlib.resources import files
import json
from typing import Any, cast

from jsonschema import Draft202012Validator
from pydantic import BaseModel, ValidationError

from .authoring import AuthoringDocument
from .actions import ActionOutcome
from .generation import GENERATION_CONTRACT_MODELS
from .surface import SurfaceIR


SCHEMA_ID = "https://littlepress.ai/schemas/foundation-contracts-v0.1.json"


def build_contract_schema_bundle() -> dict[str, Any]:
    definitions: dict[str, Any] = {}
    for model in CONTRACT_MODELS:
        schema = model.model_json_schema(ref_template="#/$defs/{model}")
        nested = schema.pop("$defs", {})
        for name, definition in nested.items():
            existing = definitions.get(name)
            if existing is not None and existing != definition:
                raise ValueError(f"Conflicting JSON Schema definition for {name}.")
            definitions[name] = definition
        definitions[model.__name__] = schema
    _remove_non_json_schema_keywords(definitions)
    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": SCHEMA_ID,
        "title": "LittlePress UI Foundation contracts v0.1",
        "$defs": dict(sorted(definitions.items())),
    }


def _remove_non_json_schema_keywords(value: Any) -> None:
    if isinstance(value, dict):
        value.pop("discriminator", None)
        for child in value.values():
            _remove_non_json_schema_keywords(child)
    elif isinstance(value, list):
        for child in value:
            _remove_non_json_schema_keywords(child)


@lru_cache(maxsize=1)
def _schema_bundle() -> dict[str, Any]:
    payload = json.loads(
        files("littlepress_foundation.contracts.spec.foundation")
        .joinpath("foundation-contracts.json")
        .read_text(encoding="utf-8")
    )
    if not isinstance(payload, dict):
        raise ValueError("Foundation contract schema must be a JSON object.")
    return cast(dict[str, Any], payload)


def load_contract_schema_bundle() -> dict[str, Any]:
    return deepcopy(_schema_bundle())


def contract_schema(name: str) -> dict[str, Any]:
    bundle = load_contract_schema_bundle()
    definitions = bundle.get("$defs")
    if not isinstance(definitions, dict) or name not in definitions:
        raise KeyError(f"Unknown Foundation contract {name!r}.")
    return {
        "$schema": bundle["$schema"],
        "$id": f"{SCHEMA_ID}#{name}",
        "$ref": f"#/$defs/{name}",
        "$defs": definitions,
    }


def validate_contract(name: str, payload: Any) -> list[str]:
    validator = Draft202012Validator(contract_schema(name))
    errors = sorted(validator.iter_errors(payload), key=lambda error: list(error.absolute_path))
    messages: list[str] = []
    for error in errors:
        path = "/".join(str(part) for part in error.absolute_path) or "<root>"
        messages.append(f"{path}: {error.message}")
    if messages:
        return messages
    try:
        parse_contract(name, payload)
    except ValidationError as exc:
        for error in exc.errors(include_url=False):
            path = "/".join(str(part) for part in error["loc"]) or "<root>"
            messages.append(f"{path}: {error['msg']}")
    return messages


def parse_contract(name: str, payload: Any) -> BaseModel:
    model = next((entry for entry in CONTRACT_MODELS if entry.__name__ == name), None)
    if model is None:
        raise KeyError(f"Unknown Foundation contract {name!r}.")
    return model.model_validate(payload)


CONTRACT_MODELS: tuple[type[BaseModel], ...] = (
    *GENERATION_CONTRACT_MODELS,
    AuthoringDocument,
    SurfaceIR,
    ActionOutcome,
)


__all__ = [
    "SCHEMA_ID",
    "build_contract_schema_bundle",
    "contract_schema",
    "load_contract_schema_bundle",
    "parse_contract",
    "validate_contract",
]
