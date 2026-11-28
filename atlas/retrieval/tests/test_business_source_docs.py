"""The `docs` rules in atlas/scripts/validate-business-sources.py, on real and broken records."""

from __future__ import annotations

from collections.abc import Callable
from copy import deepcopy
from functools import lru_cache
import importlib.util
import json
import re
import sys
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

ATLAS_ROOT = Path(__file__).resolve().parents[2]
CATALOG_ROOT = ATLAS_ROOT / "catalog"


@lru_cache(maxsize=1)
def _validator() -> ModuleType:
    path = ATLAS_ROOT / "scripts" / "validate-business-sources.py"
    spec = importlib.util.spec_from_file_location("validate_business_sources", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    # Dataclasses look their module up while the script is still executing.
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _record(relative: str) -> dict[str, Any]:
    payload = json.loads((CATALOG_ROOT / relative).read_text(encoding="utf-8"))
    assert isinstance(payload, dict)
    merged = _validator().merge_public_definition(payload)
    assert isinstance(merged, dict)
    return merged


def _comparison() -> dict[str, Any]:
    return _record("content-components/ComparisonTable_Default.json")


def _chip() -> dict[str, Any]:
    return _record("foundation-guidance/LPChip_Default.json")


@lru_cache(maxsize=1)
def _context() -> Any:
    records = [_comparison(), _chip(), _record("content-components/BenefitList_StepFlow.json")]
    return _validator().build_docs_context(records)


def _errors(record: dict[str, Any]) -> list[str]:
    errors = _validator().docs_errors(record, _context())
    assert isinstance(errors, list)
    return errors


def test_the_real_catalog_passes_and_counts_pages_still_to_write() -> None:
    result = _validator().validate_sources(CATALOG_ROOT)

    assert result["documented"] >= 2
    assert result["documented"] + result["docsPending"] == result["components"]


def test_the_completeness_rule_is_separate_and_names_every_missing_id() -> None:
    validator = _validator()
    validator.check_docs_complete([])
    with pytest.raises(ValueError, match=r"without docs \(2\): \['S14', 'M1'\]"):
        validator.check_docs_complete(["S14", "M1"])
    if validator.validate_sources(CATALOG_ROOT)["docsPending"]:
        with pytest.raises(ValueError, match="Components the Lab lists without docs"):
            validator.validate_sources(CATALOG_ROOT, require_docs=True)


def test_both_sample_pages_are_clean() -> None:
    assert _errors(_comparison()) == []
    assert _errors(_chip()) == []


def test_a_record_without_docs_has_nothing_to_check() -> None:
    record = _comparison()
    record.pop("docs")
    assert _errors(record) == []


def _with(mutate: Callable[[dict[str, Any]], object], record: dict[str, Any]) -> dict[str, Any]:
    changed = deepcopy(record)
    mutate(changed["docs"])
    return changed


@pytest.mark.parametrize(
    ("mutate", "message"),
    [
        (lambda docs: docs["props"].pop("kicker"), r"missing schema properties \['kicker'\]"),
        (
            lambda docs: docs["props"].update({"rows": {"zh": "行", "en": "Rows"}}),
            r"properties the schema does not have \['rows'\]",
        ),
        (
            lambda docs: docs["props"].update({"component": {"zh": "名", "en": "Name"}}),
            r"schema does not have \['component'\]",
        ),
        (
            lambda docs: docs["usage"]["components"][0].update({"component": "LPText_Default"}),
            r"components\[0\] must be ComparisonTable_Default",
        ),
        (
            lambda docs: docs["usage"]["components"][0].update({"heading": "Not a prop"}),
            r"Additional properties are not allowed \('heading' was unexpected\)",
        ),
        (
            lambda docs: docs["usage"]["components"][0].update({"fallback": {"strategy": "hide"}}),
            r"'fallback' was unexpected",
        ),
        (
            lambda docs: docs["usage"]["components"][0].pop("columns"),
            r"'columns' is a required property",
        ),
        (
            lambda docs: docs["usage"]["data"].pop("columns"),
            r"columns binds '/columns', which usage.data lacks",
        ),
        (
            lambda docs: docs["usage"]["data"]["columns"].extend(
                [{"label": label} for label in "CDEFGHIJK"]
            ),
            r"columns data: .* is too long",
        ),
        (
            lambda docs: docs["usage"]["data"]["items"][0]["cells"][0].pop("value"),
            r"items data/0/cells/0: 'value' is a required property",
        ),
        (
            lambda docs: docs["usage"]["components"].append(
                {"id": "loose", "component": "LPText_Default", "text": "Hi"}
            ),
            r"no other entry uses as a child \['loose'\]",
        ),
        (
            lambda docs: docs["usage"]["components"].append(
                {"id": "compare", "component": "LPDivider_Default"}
            ),
            r"duplicate ids \['compare'\]",
        ),
        (
            lambda docs: docs["usage"]["components"].append(
                {"id": "ghost", "component": "NotAComponent_Default"}
            ),
            r"unknown component NotAComponent_Default",
        ),
    ],
)
def test_atlas_component_docs_reject(
    mutate: Callable[[dict[str, Any]], object], message: str
) -> None:
    errors = _errors(_with(mutate, _comparison()))

    assert any(re.search(message, error) for error in errors), errors


@pytest.mark.parametrize(
    ("mutate", "message"),
    [
        (lambda docs: docs["props"].pop("leadingIcon"), r"missing schema properties"),
        (
            # A chip tone is a listed value or a binding, so a wrong word fails both branches.
            lambda docs: docs["usage"]["components"][0].update({"tone": "loud"}),
            r"tone: 'loud' is not valid under any of the given schemas",
        ),
        (
            lambda docs: docs["usage"]["components"][0].update({"leadingIcon": "rocket"}),
            r"leadingIcon: 'rocket' is not one of",
        ),
        (
            lambda docs: docs["props"]["tone"].update({"default": "loud"}),
            r"docs.props.tone.default: 'loud' is not valid under any of the given schemas",
        ),
        (
            lambda docs: docs["usage"]["components"][0].update({"label": {"path": "/missing"}}),
            r"label binds '/missing'",
        ),
    ],
)
def test_foundation_component_docs_follow_the_foundation_schema(
    mutate: Callable[[dict[str, Any]], object], message: str
) -> None:
    errors = _errors(_with(mutate, _chip()))

    assert any(re.search(message, error) for error in errors), errors


def test_children_must_name_usage_entries_and_bind_into_data() -> None:
    record = _chip()
    record["docs"]["usage"]["components"].insert(
        0,
        {
            "id": "card",
            "component": "LPCard_Default",
            "tone": "default",
            "padding": "standard",
            "children": ["status", "missing"],
        },
    )
    record["name"] = "LPCard"

    errors = _errors(record)

    assert any("children names 'missing'" in error for error in errors), errors
    # The chip is now a child of the card, so it is no longer an orphan.
    assert not any("no other entry uses" in error for error in errors), errors


def test_default_must_agree_with_a_default_the_schema_already_declares() -> None:
    record = _record("content-components/BenefitList_StepFlow.json")
    contract = record["contract"]["properties"]
    assert contract["intent"]["default"] == "ink"
    record["docs"] = {
        "usage": {
            "components": [
                {"id": "steps", "component": "BenefitList_StepFlow", "items": {"path": "/items"}}
            ],
            "data": {"items": [{"title": "Order"}, {"title": "Pay"}]},
        },
        "props": {name: {"zh": "说明", "en": "Text"} for name in contract},
        "limits": [],
    }
    assert _errors(record) == []

    # A valid value that is not the schema's own default would show readers a second answer.
    record["docs"]["props"]["intent"]["default"] = "accent"
    assert _errors(record) == [
        "S26: docs.props.intent.default 'accent' contradicts the schema default 'ink'"
    ]


def _en_errors(record: dict[str, Any]) -> list[str]:
    errors = _validator().en_sibling_errors(record)
    assert isinstance(errors, list)
    return errors


def test_the_real_catalog_has_every_english_sibling_field() -> None:
    validator = _validator()
    root = CATALOG_ROOT
    manifest = json.loads((root / "sources.json").read_text(encoding="utf-8"))
    problems: list[str] = []
    for owner_file in manifest["manifests"]:
        owner = json.loads((root / owner_file).read_text(encoding="utf-8"))
        owner_root = (root / owner_file).parent
        for relative in owner["components"]:
            record = json.loads((owner_root / relative).read_text(encoding="utf-8"))
            problems.extend(validator.en_sibling_errors(record))
    assert problems == []


def test_a_chinese_description_needs_its_english_sibling() -> None:
    record = _chip()
    assert record["descEn"]
    del record["descEn"]

    assert _en_errors(record) == ["M7: desc has no descEn"]


def test_example_title_and_note_need_their_english_siblings() -> None:
    record = _comparison()
    example = record["examples"][0]
    assert example["titleEn"]
    assert example["noteEn"]

    del example["titleEn"]
    del example["noteEn"]

    errors = _en_errors(record)
    assert "S19: examples[0]: title has no titleEn" in errors
    assert "S19: examples[0]: note has no noteEn" in errors


def test_a_record_with_no_chinese_fields_needs_no_english_siblings() -> None:
    assert _en_errors({"id": "X1"}) == []
