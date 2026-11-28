from __future__ import annotations

from copy import deepcopy
from importlib.resources import files
import json
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator
from pydantic import ValidationError
import pytest

from littlepress_foundation.contracts import (
    AegisArtifact,
    AegisArtifactError,
    parse_aegis_artifact,
)
from littlepress_foundation.contracts.aegis import build_aegis_schema

ROOT = Path(__file__).resolve().parents[2]
CORPUS: dict[str, Any] = json.loads(
    (ROOT / "contracts/fixtures/aegis-conformance.json").read_text()
)


def test_aegis_schema_is_generated_and_packaged() -> None:
    schema = build_aegis_schema()
    assert schema == json.loads((ROOT / "contracts/schema/aegis-contracts.json").read_text())
    assert schema == json.loads(
        files("littlepress_foundation.contracts.spec.aegis")
        .joinpath("aegis-contracts.json")
        .read_text()
    )
    Draft202012Validator.check_schema(schema)


@pytest.mark.parametrize("case", CORPUS["cases"], ids=lambda case: case["name"])
def test_shared_aegis_conformance(case: dict[str, Any]) -> None:
    payload = deepcopy(CORPUS["artifact"])
    for change in case["changes"]:
        parent = payload
        for part in change["path"][:-1]:
            parent = parent[part]
        parent[change["path"][-1]] = change["value"]
    schema_valid = Draft202012Validator(build_aegis_schema()).is_valid(payload)
    try:
        assert isinstance(parse_aegis_artifact(payload), AegisArtifact)
        model_valid = True
    except AegisArtifactError:
        model_valid = False
    assert schema_valid is case["valid"]
    assert model_valid is case["valid"]


@pytest.mark.parametrize("boundary", ["bytes", "depth", "cycle", "nan", "unicode", "ports"])
def test_aegis_model_rejects_non_json_and_resource_overruns(boundary: str) -> None:
    payload = deepcopy(CORPUS["artifact"])
    if boundary == "bytes":
        payload["extra"] = "x" * 65536
    elif boundary == "depth":
        nested: dict[str, Any] = payload
        for _ in range(32):
            nested["extra"] = {}
            nested = nested["extra"]
    elif boundary == "cycle":
        payload["extra"] = payload
    elif boundary == "nan":
        payload["artifact_revision"] = float("nan")
    elif boundary == "unicode":
        payload["fallback"]["text"] = "\ud800"
    else:
        payload["inputs"] = {
            f"field{index}": {"type": "json", "nullable": True} for index in range(65)
        }
    with pytest.raises(ValidationError):
        AegisArtifact.model_validate(payload)


@pytest.mark.parametrize("parent", [(), ("inputs",), ("outputs",), ("source",), ("inputs", "selectedDeviceId")])
def test_invalid_keys_never_enter_public_error_locations(parent: tuple[str, ...]) -> None:
    payload = deepcopy(CORPUS["artifact"])
    target = payload
    for part in parent:
        target = target[part]
    target["CUSTOMER_SECRET_123/"] = {"type": "json", "nullable": False}
    with pytest.raises(ValidationError) as caught:
        AegisArtifact.model_validate(payload)
    issues = caught.value.errors(include_input=False, include_context=False)
    assert issues[0]["loc"] == parent
    assert "CUSTOMER_SECRET_123" not in str(caught.value)
    assert "CUSTOMER_SECRET_123" not in json.dumps(issues)
    assert len(issues[0]["msg"]) > 20


def test_known_port_fields_keep_their_path_and_rule() -> None:
    payload = deepcopy(CORPUS["artifact"])
    payload["inputs"]["selectedDeviceId"]["nullable"] = "PRIVATE-VALUE"
    with pytest.raises(ValidationError) as caught:
        AegisArtifact.model_validate(payload)
    assert "inputs.selectedDeviceId.nullable" in str(caught.value)
    assert "boolean" in str(caught.value)
    assert "PRIVATE-VALUE" not in str(caught.value)


def test_public_parser_never_returns_raw_structured_diagnostics() -> None:
    model = parse_aegis_artifact(deepcopy(CORPUS["artifact"]))
    model.source.sha256 = "PRIVATE-VALUE"
    with pytest.raises(AegisArtifactError):
        parse_aegis_artifact(model)
    for parent in [(), ("inputs",), ("outputs",), ("source",), ("inputs", "selectedDeviceId")]:
        payload = deepcopy(CORPUS["artifact"])
        target = payload
        for part in parent:
            target = target[part]
        target["CUSTOMER_SECRET_123/"] = "PRIVATE-VALUE"
        with pytest.raises(AegisArtifactError) as caught:
            parse_aegis_artifact(payload)
        error = caught.value
        assert error.code == "invalid_artifact"
        assert error.errors()[0]["path"] == "".join(f"/{part}" for part in parent)
        assert "CUSTOMER_SECRET_123" not in json.dumps(error.errors())
        assert "PRIVATE-VALUE" not in json.dumps(error.__dict__)
        assert error.__context__ is None
        assert error.__cause__ is None
        returned = error.errors()
        returned[0]["message"] = "changed by caller"
        assert error.errors()[0]["message"] != "changed by caller"


def test_model_error_text_does_not_echo_source_or_business_values() -> None:
    payload = deepcopy(CORPUS["artifact"])
    payload["source"]["sha256"] = "PRIVATE-VALUE-DO-NOT-LOG".ljust(64, "!")
    with pytest.raises(ValidationError) as caught:
        AegisArtifact.model_validate(payload)
    assert "PRIVATE-VALUE" not in str(caught.value)
    assert "source.sha256" in str(caught.value)
    assert "pattern" in str(caught.value)
