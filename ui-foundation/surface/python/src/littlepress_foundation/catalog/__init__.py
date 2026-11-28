"""Public base and LittlePress A2UI catalog data."""

from __future__ import annotations

from copy import deepcopy
from functools import lru_cache
from importlib.resources import files
import json
from typing import Any

from littlepress_foundation.contracts import CatalogManifest

from .a2ui_catalog import (
    A2UI_CATALOG_ALIAS_URI,
    A2UI_SPEC_BASE,
    COMMON_TYPES_URI,
    LAYOUT_CONTAINER_ROLE,
    LITTLEPRESS_CATALOG_ID,
    LITTLEPRESS_CATALOG_VERSION,
    catalog_component_names,
    catalog_component_role,
    catalog_core_icon_names,
    catalog_data_shapes,
    catalog_icon_manifest_hash,
    catalog_icon_names,
    catalog_icon_version,
    catalog_schema,
    catalog_uax31_violations,
    component_archetypes,
    icon_runtime_manifest,
    scrollable_component_names,
    semantic_component_names,
    style_pack_choices,
    style_tokens_export,
)

BASE_CATALOG_ID = "https://littlepress.ai/catalogs/base"
BASE_CATALOG_VERSION = "0.1"
LOCAL_CALCULATION_CAPABILITY = "local-calculation-v1"


@lru_cache(maxsize=1)
def _loaded_base_catalog() -> CatalogManifest:
    resource = files(__package__).joinpath("base-catalog.json")
    payload = json.loads(resource.read_text(encoding="utf-8"))
    return CatalogManifest.model_validate(payload)


def base_catalog_manifest() -> CatalogManifest:
    """Return an isolated copy of the packaged public base catalog."""

    return _loaded_base_catalog().model_copy(deep=True)


@lru_cache(maxsize=1)
def _loaded_calculation_functions_spec() -> dict[str, Any]:
    resource = files(__package__).joinpath("calculation-functions.json")
    payload = json.loads(resource.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError("Calculation function catalog must contain one JSON object.")
    expected_top = {
        "contract_version",
        "catalog",
        "capability",
        "limits",
        "rounding",
        "functions",
        "currencies",
        "literal_arguments",
    }
    if set(payload) != expected_top or payload.get("contract_version") != "1.0":
        raise ValueError("Calculation function catalog has an unsupported contract shape.")
    if payload.get("capability") != LOCAL_CALCULATION_CAPABILITY:
        raise ValueError("Calculation function catalog capability is inconsistent.")
    if payload.get("limits") != {
        "max_nodes": 64,
        "max_depth": 8,
        "max_calls_per_evaluation": 1024,
        "max_safe_integer": 9007199254740991,
    }:
        raise ValueError("Calculation function catalog limits are inconsistent.")
    functions = payload.get("functions")
    if not isinstance(functions, list) or len(functions) != 7:
        raise ValueError("Calculation function catalog must define exactly seven functions.")
    names = [entry.get("name") for entry in functions if isinstance(entry, dict)]
    if names != [
        "parseInteger",
        "add",
        "subtract",
        "multiply",
        "divide",
        "roundMinor",
        "formatMoney",
    ]:
        raise ValueError("Calculation function catalog names or order are inconsistent.")
    for entry in functions:
        if (
            not isinstance(entry, dict)
            or set(entry) != {"name", "arguments", "return_type"}
            or not isinstance(entry["arguments"], dict)
            or not entry["arguments"]
            or not all(
                isinstance(name, str) and kind in {"integer-source", "rational", "currency"}
                for name, kind in entry["arguments"].items()
            )
            or entry["return_type"] not in {"integer", "rational", "string"}
        ):
            raise ValueError("Calculation function catalog contains an invalid function.")
    literals = payload.get("literal_arguments")
    arguments_by_function = {entry["name"]: entry["arguments"] for entry in functions}
    if not isinstance(literals, dict) or any(
        name not in arguments_by_function
        or not isinstance(arguments, dict)
        or any(
            argument not in arguments_by_function[name]
            or not isinstance(values, list)
            or not values
            or any(type(value) is not int or abs(value) > 9007199254740991 for value in values)
            for argument, values in arguments.items()
        )
        for name, arguments in literals.items()
    ):
        raise ValueError("Calculation literal arguments are inconsistent.")
    if payload.get("rounding") != "nearest-half-away-from-zero" or payload.get("currencies") != {
        "CNY": {"minor_digits": 2}
    }:
        raise ValueError("Calculation rounding or currency semantics are inconsistent.")
    return payload


def calculation_functions_spec() -> dict[str, Any]:
    """Return an isolated copy of the canonical fixed-function calculation catalog."""

    return deepcopy(_loaded_calculation_functions_spec())


__all__ = [
    "A2UI_CATALOG_ALIAS_URI",
    "A2UI_SPEC_BASE",
    "BASE_CATALOG_ID",
    "BASE_CATALOG_VERSION",
    "COMMON_TYPES_URI",
    "LAYOUT_CONTAINER_ROLE",
    "LITTLEPRESS_CATALOG_ID",
    "LITTLEPRESS_CATALOG_VERSION",
    "LOCAL_CALCULATION_CAPABILITY",
    "base_catalog_manifest",
    "calculation_functions_spec",
    "catalog_component_names",
    "catalog_component_role",
    "catalog_core_icon_names",
    "catalog_data_shapes",
    "catalog_icon_manifest_hash",
    "catalog_icon_names",
    "catalog_icon_version",
    "catalog_schema",
    "catalog_uax31_violations",
    "component_archetypes",
    "icon_runtime_manifest",
    "scrollable_component_names",
    "semantic_component_names",
    "style_pack_choices",
    "style_tokens_export",
]
