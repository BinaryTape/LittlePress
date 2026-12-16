from __future__ import annotations

from dataclasses import asdict
import json
from pathlib import Path
from typing import Any, get_args

import pytest
from pydantic import ValidationError

from littlepress_contracts.contracts import (
    CONTRACT_VERSION,
    CatalogManifest,
    SurfaceArtifact,
    GenerateRequest,
    ActionEvent,
    GenerationEvent,
    HostAction,
    PayloadValidationIssue,
    SurfaceIR,
    UnusablePayloadSchema,
    parse_contract,
    pinned_protocol_descriptor,
    validate_contract,
    validate_action_event,
    validate_payload_instance,
)
from littlepress_contracts.contracts.a2ui import protocol_descriptor
from littlepress_contracts.contracts.schema import (
    build_contract_schema_bundle,
    load_contract_schema_bundle,
)


FOUNDATION_ROOT = Path(__file__).resolve().parents[2]
FIXTURE_ROOT = FOUNDATION_ROOT / "contracts/fixtures"
REQUIRED_CONTRACTS = {
    "GenerateRequest",
    "SurfaceArtifact",
    "GenerationEvent",
    "GenerationError",
    "ActionEvent",
    "CatalogManifest",
    "AuthoringDocument",
    "SurfaceIR",
}


def _load(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def test_canonical_and_packaged_schema_match_models() -> None:
    canonical = _load(FOUNDATION_ROOT / "contracts/schema/foundation-contracts.json")

    assert canonical == build_contract_schema_bundle()
    assert canonical == load_contract_schema_bundle()


@pytest.mark.parametrize(
    "model",
    [GenerateRequest, SurfaceArtifact, GenerationEvent, ActionEvent, CatalogManifest, SurfaceIR],
)
def test_every_contract_version_literal_is_the_contract_version_constant(model: Any) -> None:
    assert get_args(model.model_fields["contract_version"].annotation) == (CONTRACT_VERSION,)
    assert model.model_json_schema()["properties"]["contract_version"]["const"] == CONTRACT_VERSION


def test_contract_version_rejects_unsupported_values() -> None:
    assert CONTRACT_VERSION == "1.0"
    request = _load(FIXTURE_ROOT / "valid/generate-request-prepared-data.json")
    GenerateRequest.model_validate(request)
    with pytest.raises(ValidationError):
        GenerateRequest.model_validate({**request, "contract_version": "9.9"})


def test_generate_request_accepts_a_model_id_whose_model_name_contains_slashes() -> None:
    request = _load(FIXTURE_ROOT / "valid/generate-request-prepared-data.json")
    parsed = GenerateRequest.model_validate(
        {**request, "model": "gemini/publishers/acme/models/gemini-3.8-flash"}
    )

    assert parsed.model == "gemini/publishers/acme/models/gemini-3.8-flash"


def test_fixture_manifest_keeps_positive_and_negative_cases_for_each_contract() -> None:
    cases = _load(FIXTURE_ROOT / "manifest.json")["cases"]
    positive = {case["contract"] for case in cases if case["valid"]}
    negative = {case["contract"] for case in cases if not case["valid"]}

    assert positive == REQUIRED_CONTRACTS
    assert negative == REQUIRED_CONTRACTS


def test_typed_protocol_descriptor_matches_the_vendored_pin() -> None:
    assert asdict(pinned_protocol_descriptor()) == protocol_descriptor()


@pytest.mark.parametrize(
    ("contract", "relative_path", "valid"),
    [
        (case["contract"], case["file"], case["valid"])
        for case in _load(FIXTURE_ROOT / "manifest.json")["cases"]
    ],
)
def test_shared_contract_conformance(contract: str, relative_path: str, valid: bool) -> None:
    payload = _load(FIXTURE_ROOT / relative_path)
    contract_valid = not validate_contract(contract, payload)
    model_valid = True
    try:
        parse_contract(contract, payload)
    except ValidationError:
        model_valid = False

    assert contract_valid is valid
    assert model_valid is valid






def test_a_surface_holds_as_many_components_as_its_content_needs() -> None:
    """No upper bound on components: a long report is one surface (2026-10-10)."""
    ir = _load(FIXTURE_ROOT / "valid/surface-ir.json")
    template = ir["components"][-1]
    ir["components"] = [
        *ir["components"],
        *({**template, "id": f"extra-{index}"} for index in range(300)),
    ]
    assert len(SurfaceIR.model_validate(ir).components) > 256


def test_generation_event_requires_matching_artifact_correlation() -> None:
    artifact = SurfaceArtifact.model_validate(
        _load(FIXTURE_ROOT / "valid/surface-artifact.json")
    )

    with pytest.raises(ValidationError, match="correlation ids"):
        GenerationEvent(
            contract_version="1.0",
            event="completed",
            request_id="different_request",
            run_id="run_restaurant_001",
            sequence=2,
            stage="complete",
            artifact=artifact,
        )


def test_public_request_does_not_accept_playground_tuning_fields() -> None:
    payload = _load(FIXTURE_ROOT / "valid/generate-request-tool-result.json")
    payload["benchmark_id"] = "restaurant-booking"

    with pytest.raises(ValidationError, match="Extra inputs are not permitted"):
        GenerateRequest.model_validate(payload)


def test_host_revalidates_action_payload_before_execution() -> None:
    request = GenerateRequest.model_validate(
        _load(FIXTURE_ROOT / "valid/generate-request-tool-result.json")
    )
    action = request.actions.allowed[0]
    event = ActionEvent.model_validate(_load(FIXTURE_ROOT / "valid/action-event.json"))
    validate_action_event(action, event)

    invalid = event.model_copy(update={"payload": {"item_id": 1945}})
    with pytest.raises(ValueError, match="action event payload"):
        validate_action_event(action, invalid)


def test_exported_schema_locks_requests_and_opens_responses() -> None:
    definitions = build_contract_schema_bundle()["$defs"]
    response_side = {
        "SurfaceArtifact",
        "ArtifactSource",
        "AuthoringFormat",
        "GenerationEvent",
        "GenerationError",
        "GenerationErrorDetail",
    }

    for name in response_side:
        assert "additionalProperties" not in definitions[name], f"{name} locks clients out"
    for name in ("GenerateRequest", "ActionEvent", "HostAction"):
        assert definitions[name]["additionalProperties"] is False, f"{name} must stay strict"


def test_action_schema_failure_never_repeats_the_value() -> None:
    from littlepress_contracts.contracts.generation import _validate_instance

    schema = {
        "type": "object",
        "properties": {"amount": {"type": "number"}},
        "required": ["amount"],
    }
    with pytest.raises(ValueError) as caught:
        _validate_instance(schema, {"amount": "SECRET-SALES-FIGURE"}, label="action payload")
    assert "SECRET" not in str(caught.value)
    assert "expected number" in str(caught.value)


def test_public_payload_validation_returns_safe_structured_issues() -> None:
    schema = {
        "type": "object",
        "properties": {
            "a/b~c": {"type": "string"},
            "choice": {"enum": ["allowed"]},
        },
        "required": ["a/b~c"],
        "additionalProperties": False,
    }
    escaped = validate_payload_instance(schema, {"a/b~c": 3, "choice": "allowed"})
    assert escaped == PayloadValidationIssue(
        path="/a~1b~0c", rule="type", safe_message="expected string"
    )

    required = validate_payload_instance(schema, {"choice": "allowed"})
    assert required is not None
    assert (required.path, required.rule) == ("", "required")
    assert "a/b~c" in required.safe_message

    enum = validate_payload_instance(schema, {"a/b~c": "ok", "choice": "ZZQX-secret"})
    assert enum is not None and enum.rule == "enum"
    assert enum.safe_message == "not one of the allowed values"
    assert "ZZQX" not in enum.safe_message


@pytest.mark.parametrize(
    "file,location,code",
    [
        ("question-too-long.json", ("question",), "string_too_long"),
        ("instructions-too-long.json", ("instructions",), "string_too_long"),
        ("missing-material.json", (), "missing_material"),
        ("missing-question.json", ("question",), "missing_question"),
        ("unknown-request-field.json", ("unexpected",), "extra_forbidden"),
        ("undeclared-required-action.json", ("actions",), "value_error"),
    ],
)
def test_request_counterexamples_fail_the_current_intended_rule(
    file: str, location: tuple[str, ...], code: str
) -> None:
    with pytest.raises(ValidationError) as caught:
        GenerateRequest.model_validate(_load(FIXTURE_ROOT / "invalid" / file))
    first = caught.value.errors(include_input=False)[0]
    assert first["loc"] == location and first["type"] == code


_ONLY_LOCAL = "may only use local references such as #/$defs/Name; $id and $anchor are not supported"
_UNRESOLVABLE_REFS = {
    "missing-ref": ({"$ref": "#/$defs/missing"}, 'reference "#/$defs/missing" cannot be resolved'),
    "missing-ref-in-any-of": (
        {"anyOf": [{"type": "string"}, {"$ref": "#/$defs/missing"}]},
        'reference "#/$defs/missing" cannot be resolved',
    ),
    "remote-ref": ({"$ref": "https://schemas.example.invalid/slot.json"}, _ONLY_LOCAL),
    "metaschema-ref": ({"$ref": "https://json-schema.org/draft/2020-12/schema"}, _ONLY_LOCAL),
    "dynamic-ref": ({"$dynamicRef": "#slot"}, _ONLY_LOCAL),
}


@pytest.fixture
def no_network(monkeypatch: pytest.MonkeyPatch) -> None:
    """Schema references are never fetched; any attempt fails the test."""
    import urllib.request

    def refuse(*_: Any, **__: Any) -> None:
        raise AssertionError("a payload schema reference was fetched")

    monkeypatch.setattr(urllib.request, "urlopen", refuse)


def test_public_payload_validation_keeps_schema_failures_offline_and_typed(
    no_network: None,
) -> None:
    schema = {
        "type": "object",
        "properties": {"value": {"$ref": "https://schemas.example.invalid/value.json"}},
    }
    with pytest.raises(UnusablePayloadSchema) as caught:
        validate_payload_instance(schema, {"value": "x"})
    assert caught.value.reason == "schema"
    assert "may only use local" in str(caught.value)


def test_public_payload_validation_turns_evaluator_recursion_into_a_typed_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from littlepress_contracts.contracts import generation

    schema = {
        "$defs": {"loop": {"allOf": [{"$ref": "#/$defs/loop"}]}},
        "$ref": "#/$defs/loop",
    }
    monkeypatch.setattr(generation, "_payload_schema_problem", lambda value: None)
    with pytest.raises(UnusablePayloadSchema) as caught:
        validate_payload_instance(schema, {})
    assert caught.value.reason == "recursion"
    assert "recursed too deeply" in str(caught.value)


@pytest.mark.parametrize("case", sorted(_UNRESOLVABLE_REFS))
def test_payload_schema_references_resolve_inside_the_schema_or_the_request_is_refused(
    case: str, no_network: None
) -> None:
    item_id, wording = _UNRESOLVABLE_REFS[case]
    payload = _load(FIXTURE_ROOT / "valid/generate-request-tool-result.json")
    payload["actions"]["allowed"][0]["payload_schema"]["properties"]["item_id"] = item_id
    with pytest.raises(ValidationError) as caught:
        GenerateRequest.model_validate(payload)
    errors = caught.value.errors(include_url=False)
    assert errors[0]["loc"] == ("actions", "allowed", 0)
    assert wording in errors[0]["msg"]
    local = _load(FIXTURE_ROOT / "valid/generate-request-local-schema-refs.json")
    action = GenerateRequest.model_validate(local).actions.allowed[0]
    event = ActionEvent.model_validate(
        _load(FIXTURE_ROOT / "valid/action-event.json") | {"payload": {"item_id": "slot_1945"}}
    )
    validate_action_event(action, event)
    with pytest.raises(ValueError, match="action event payload"):
        validate_action_event(action, event.model_copy(update={"payload": {"item_id": "x"}}))




_PAYLOAD_SCHEMA_FIXTURE = _load(FIXTURE_ROOT / "payload-schema-references.json")
_SCHEMA_CASES = _PAYLOAD_SCHEMA_FIXTURE["cases"]


@pytest.mark.parametrize("case", _SCHEMA_CASES, ids=[case["label"] for case in _SCHEMA_CASES])
def test_payload_schema_reference_rules_match_the_shared_cases(case: Any, no_network: None) -> None:
    """The same cases and words as the TypeScript contract test; an accepted schema evaluates."""
    payload = _load(FIXTURE_ROOT / "valid/generate-request-tool-result.json")
    action = payload["actions"]["allowed"][0]
    action["payload_schema"] = case["payload_schema"]
    if case["problem"] is not None:
        with pytest.raises(ValidationError) as caught:
            GenerateRequest.model_validate(payload)
        message = caught.value.errors(include_url=False)[0]["msg"]
        prefix = (
            f"Value error, action {action['name']!r} "
            if case["problem"].startswith("payload_schema ")
            else f"Value error, action {action['name']!r} payload_schema "
        )
        assert message == prefix + case["problem"]
        return
    registered = GenerateRequest.model_validate(payload).actions.allowed[0]
    event = ActionEvent.model_validate(_load(FIXTURE_ROOT / "valid/action-event.json"))
    for expected in case.get("payloads", []):
        try:
            validate_action_event(registered, event.model_copy(update={"payload": expected["payload"]}))
            valid = True
        except ValueError as refused:
            assert "cannot be checked" not in str(refused)
            valid = False
        assert valid is expected["valid"], expected["payload"]
    tree: Any = "leaf"
    for _ in range(6):
        tree = {"next": tree, "x1": tree, "child": tree} if case["label"].endswith("properties") else [tree]
    for value in ({"item_id": "slot"}, {"item_id": "slot", "tree": tree}):
        try:
            validate_action_event(registered, event.model_copy(update={"payload": value}))
        except ValueError as refused:
            assert "cannot be checked" not in str(refused)


def _generated_schema(shape: str, entries: int) -> dict[str, Any]:
    names = [f"field_{index}" for index in range(entries)]
    if shape == "boolean_properties":
        return {
            "type": "object",
            "properties": {name: True for name in names},
            "required": [],
            "additionalProperties": False,
        }
    if shape == "boolean_definitions":
        return {
            "type": "object",
            "properties": {},
            "required": [],
            "additionalProperties": False,
            "$defs": {name: True for name in names},
        }
    if shape == "repeated_reference":
        return {
            "type": "object",
            "properties": {name: {"$ref": "#/extra"} for name in names},
            "required": [],
            "additionalProperties": False,
            "extra": {"type": "string"},
        }
    if shape == "referenced_extension_properties":
        return {
            "type": "object",
            "properties": {"item_id": {"$ref": "#/extra"}},
            "required": [],
            "additionalProperties": False,
            "extra": {"type": "object", "properties": {name: True for name in names}},
        }
    raise AssertionError(f"unknown generated schema shape: {shape}")


@pytest.mark.parametrize(
    "case",
    _PAYLOAD_SCHEMA_FIXTURE["generated_limits"]["cases"],
    ids=[case["label"] for case in _PAYLOAD_SCHEMA_FIXTURE["generated_limits"]["cases"]],
)
def test_payload_schema_node_limit_matches_the_shared_generated_cases(case: Any) -> None:
    expected_problem = _PAYLOAD_SCHEMA_FIXTURE["generated_limits"]["problem"]
    for key, accepted in (("accepted_entries", True), ("refused_entries", False)):
        payload = _with_payload_schema(_generated_schema(case["shape"], case[key]))
        payload["actions"]["allowed"][0]["payload_bindings"] = {}
        if accepted:
            GenerateRequest.model_validate(payload)
        else:
            with pytest.raises(ValidationError) as caught:
                GenerateRequest.model_validate(payload)
            assert expected_problem in caught.value.errors(include_url=False)[0]["msg"]


def test_payload_schema_node_limit_does_not_count_ordinary_business_data() -> None:
    entries = _PAYLOAD_SCHEMA_FIXTURE["generated_limits"]["ordinary_business_object_entries"]
    schema = {
        "type": "object",
        "properties": {
            "item_id": {
                "type": "object",
                "default": {
                    f"field_{index}": {"$schema": "http://json-schema.org/draft-07/schema#"}
                    for index in range(entries)
                },
            }
        },
        "required": ["item_id"],
        "additionalProperties": False,
    }
    GenerateRequest.model_validate(_with_payload_schema(schema))


def test_payload_schema_validation_also_protects_a_hand_built_action() -> None:
    """Stored or hand-built actions cannot bypass schema validity, dialect or node limits."""
    event = ActionEvent.model_validate(_load(FIXTURE_ROOT / "valid/action-event.json"))
    schemas = [
        *(
            case["payload_schema"]
            for case in _SCHEMA_CASES
            if (case["problem"] or "").startswith("is not valid JSON Schema")
        ),
        _generated_schema("boolean_properties", 2_000),
        {
            "$schema": "http://json-schema.org/draft-07/schema#",
            "type": "object",
            "properties": {"item_id": {"type": "string"}},
            "required": ["item_id"],
            "additionalProperties": False,
        },
    ]
    for schema in schemas:
        action = HostAction.model_construct(name=event.action_name, payload_schema=schema)
        with pytest.raises(ValueError, match="registered action payload_schema is invalid"):
            validate_action_event(action, event)


@pytest.mark.parametrize(
    "case",
    _PAYLOAD_SCHEMA_FIXTURE["binding_cases"],
    ids=[case["label"] for case in _PAYLOAD_SCHEMA_FIXTURE["binding_cases"]],
)
def test_action_binding_problem_matches_the_shared_sorted_cases(case: Any) -> None:
    payload = _with_payload_schema(case["payload_schema"])
    payload["actions"]["allowed"][0]["payload_bindings"] = case["payload_bindings"]
    with pytest.raises(ValidationError) as caught:
        GenerateRequest.model_validate(payload)
    assert caught.value.errors(include_url=False)[0]["msg"] == f"Value error, {case['problem']}"



def _with_payload_schema(schema: dict[str, Any]) -> Any:
    payload = _load(FIXTURE_ROOT / "valid/generate-request-tool-result.json")
    payload["actions"]["allowed"][0]["payload_schema"] = schema
    return payload


@pytest.mark.parametrize(
    "keyword,value",
    [("$id", "https://partner.example/slot.json"), ("$anchor", "slot")],
)
def test_a_payload_schema_that_names_a_part_by_id_or_anchor_is_refused(
    keyword: str, value: str
) -> None:
    """Only `#/...` pointers are supported, so an unused `$id` or `$anchor` is refused too."""
    schema = {
        "type": "object",
        "properties": {"item_id": {"$ref": "#/$defs/slot"}},
        "required": ["item_id"],
        "additionalProperties": False,
        "$defs": {"slot": {keyword: value, "type": "string"}},
    }
    with pytest.raises(ValidationError) as caught:
        GenerateRequest.model_validate(_with_payload_schema(schema))
    message = caught.value.errors(include_url=False)[0]["msg"]
    assert message == f"Value error, action 'reservation.slot.select' payload_schema {_ONLY_LOCAL}"


def test_a_pydantic_model_schema_with_nested_models_is_accepted_and_evaluated() -> None:
    """What `model_json_schema()` writes (`#/$defs/...` between models) is what Hosts send."""
    from pydantic import BaseModel, ConfigDict

    class Window(BaseModel):
        model_config = ConfigDict(extra="forbid")
        start: str
        end: str

    class Filters(BaseModel):
        model_config = ConfigDict(extra="forbid")
        region: str
        window: Window | None = None

    class SlotSelect(BaseModel):
        model_config = ConfigDict(extra="forbid")
        item_id: str
        filters: Filters | None = None

    schema = SlotSelect.model_json_schema()
    assert set(schema["$defs"]) == {"Filters", "Window"}
    action = GenerateRequest.model_validate(_with_payload_schema(schema)).actions.allowed[0]
    event = ActionEvent.model_validate(_load(FIXTURE_ROOT / "valid/action-event.json"))
    def payload(window: dict[str, str]) -> dict[str, Any]:
        return {"item_id": "slot", "filters": {"region": "eu", "window": window}}

    validate_action_event(action, event.model_copy(update={"payload": payload({"start": "9", "end": "10"})}))
    with pytest.raises(ValueError, match="does not match its schema at filters:"):
        validate_action_event(action, event.model_copy(update={"payload": payload({"start": "9"})}))




def test_an_unexpected_error_while_checking_a_payload_schema_is_a_refusal_not_a_crash(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Request validation answers 422 for a schema it cannot check, never 500."""
    from littlepress_contracts.contracts import generation

    def broken(schema: Any) -> str | None:
        raise AttributeError("an unforeseen schema shape")

    monkeypatch.setattr(generation, "_find_payload_schema_problem", broken)
    with pytest.raises(ValidationError) as caught:
        GenerateRequest.model_validate(_load(FIXTURE_ROOT / "valid/generate-request-tool-result.json"))
    message = caught.value.errors(include_url=False)[0]["msg"]
    assert message == "Value error, action 'reservation.slot.select' payload_schema could not be checked"


def test_an_unexpected_meta_schema_error_is_not_reported_as_invalid_schema(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from littlepress_contracts.contracts import generation

    def broken(*args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("unexpected checker failure")

    from jsonschema import Draft202012Validator

    monkeypatch.setattr(Draft202012Validator, "iter_errors", broken)
    assert generation._payload_schema_problem({"type": "object"}) == "could not be checked"


def test_answer_compile_request_sources_and_entities_shared_fixture() -> None:
    fixture = _load(FIXTURE_ROOT / "answer-sources-entities.json")
    base = fixture["base_request"]
    for case in fixture["cases"]:
        payload = {**base, **case["patch"]}
        issues = validate_contract("AnswerCompileRequest", payload)
        model_ok = True
        try:
            parse_contract("AnswerCompileRequest", payload)
        except ValidationError:
            model_ok = False
        assert (not issues) is case["valid"], f"validate_contract failed for {case['name']}: {issues}"
        assert model_ok is case["valid"], f"model_validate failed for {case['name']}"
    # Count limits (64 max)
    too_many_sources = [
        {"id": f"s{i}", "title": f"Title {i}", "url": f"https://example.com/{i}", "site": "Example"}
        for i in range(65)
    ]
    assert validate_contract("AnswerCompileRequest", {**base, "sources": too_many_sources})
    too_many_entities = [
        {"id": f"e{i}", "name": f"Entity {i}", "category": "Place"}
        for i in range(65)
    ]
    assert validate_contract("AnswerCompileRequest", {**base, "entities": too_many_entities})


def _host_component_request() -> dict[str, Any]:
    request: dict[str, Any] = _load(FIXTURE_ROOT / "valid/generate-request-host-component.json")
    return request


def test_render_target_without_host_components_serializes_as_before() -> None:
    request = GenerateRequest.model_validate(
        _load(FIXTURE_ROOT / "valid/generate-request-prepared-data.json")
    )

    assert "host_components" not in request.model_dump(mode="json")["render_target"]


def test_host_component_declaration_round_trips() -> None:
    request = GenerateRequest.model_validate(_host_component_request())
    declared = request.render_target.host_components

    assert declared is not None
    assert [component.name for component in declared] == ["host:acme.sku-group-buy"]
    assert request.model_dump(mode="json")["render_target"]["host_components"][0]["actions"] == [
        "group_buy.join"
    ]


@pytest.mark.parametrize(
    ("change", "message"),
    [
        (lambda r: r["render_target"]["host_components"][0].update(version=1), "Extra inputs"),
        (lambda r: r["render_target"]["host_components"][0].update(name="lp.text"), "pattern"),
        (
            lambda r: r["render_target"]["host_components"].append(
                r["render_target"]["host_components"][0]
            ),
            "names must be unique",
        ),
        (lambda r: r["actions"].update(allowed=[]), "actions must be allowed"),
        (
            lambda r: r["render_target"]["host_components"][0]["props_schema"].pop(
                "additionalProperties"
            ),
            "additionalProperties",
        ),
        (
            lambda r: r["render_target"]["host_components"][0]["props_schema"]["properties"][
                "title"
            ].update(pattern="^(a+)+$"),
            "unsupported keywords: pattern",
        ),
        (
            lambda r: r["render_target"]["host_components"][0]["props_schema"]["properties"][
                "title"
            ].update({"$ref": "#"}),
            "unsupported keywords",
        ),
        (lambda r: r["render_target"]["host_components"][0].update(summary="   "), "visible text"),
        (lambda r: r["render_target"]["host_components"][0].update(fallback_text=""), "fallback_text"),
        (lambda r: r["render_target"]["host_components"][0].update(fallback_text="   "), "visible text"),
        (lambda r: r["render_target"]["host_components"][0].update(guidance="x" * 1201), "guidance"),
        (
            lambda r: r["render_target"]["host_components"][0]["props_schema"]["properties"].update(
                {f"p{i}": {"type": "string"} for i in range(12)}
            ),
            "at most 12 props",
        ),
        (
            lambda r: r["render_target"]["host_components"][0]["props_schema"]["properties"].update(
                {"unit-price": {"type": "number"}}
            ),
            "must match",
        ),
        (
            lambda r: r["render_target"]["host_components"][0]["props_schema"]["properties"].update(
                {"action": {"type": "string"}}
            ),
            "is reserved",
        ),
        (
            lambda r: r["render_target"]["host_components"][0]["props_schema"]["properties"].update(
                {"xmlns": {"type": "string"}}
            ),
            "is reserved",
        ),
        (
            lambda r: r["render_target"]["host_components"][0]["props_schema"]["properties"].update(
                {"fallback": {"type": "string"}}
            ),
            "is reserved",
        ),
        (
            lambda r: r["actions"]["allowed"][0]["payload_bindings"].update(
                sku_id={"source": "item", "path": "/id"}
            ),
            "cannot read a list item: group_buy.join",
        ),
    ],
)
def test_host_component_declarations_are_bounded_and_closed(change: Any, message: str) -> None:
    request = _host_component_request()
    change(request)

    with pytest.raises(ValidationError, match=message):
        GenerateRequest.model_validate(request)


@pytest.mark.parametrize(
    ("change", "message"),
    [
        (lambda r: r["actions"].update(allowed=[]), "actions must be allowed"),
        (
            lambda r: r["actions"]["allowed"][0]["payload_bindings"].update(
                sku_id={"source": "item", "path": "/id"}
            ),
            "cannot read a list item",
        ),
    ],
)
def test_host_component_action_errors_report_the_actions_field_path(
    change: Any, message: str
) -> None:
    request = _host_component_request()
    change(request)

    with pytest.raises(ValidationError) as caught:
        GenerateRequest.model_validate(request)

    errors = caught.value.errors()
    assert errors[0]["loc"] == ("render_target", "host_components", 0, "actions")
    assert message in errors[0]["msg"]


def _title_schema(request: dict[str, Any]) -> dict[str, Any]:
    schema: dict[str, Any] = request["render_target"]["host_components"][0]["props_schema"]
    return schema


@pytest.mark.parametrize(
    ("change", "message"),
    [
        (lambda s: s["properties"]["title"].update(type=["string"]), "needs one of the types"),
        (lambda s: s.update(required=[["title"]]), "required must list declared property"),
        (lambda s: s["properties"].update(price={"type": "number", "minimum": "x"}), "minimum must be a number"),
        (lambda s: s["properties"]["title"].update(enum=5), "enum must be a non-empty array"),
        (lambda s: s["properties"]["title"].update(maxLength=-1), "maxLength must be a non-negative"),
    ],
)
def test_a_malformed_props_schema_is_a_validation_error_not_a_crash(
    change: Any, message: str
) -> None:
    request = _host_component_request()
    change(_title_schema(request))

    with pytest.raises(ValidationError, match=message):
        GenerateRequest.model_validate(request)
    assert validate_contract("GenerateRequest", request)


def _closed(properties: dict[str, Any], **extra: Any) -> dict[str, Any]:
    return {"type": "object", "additionalProperties": False, "properties": properties, **extra}


@pytest.mark.parametrize(
    ("schema", "message"),
    [
        (
            _closed({"a": {"type": "string", "additionalProperties": {"$ref": "http://127.0.0.1:9/x.json"}}}),
            "only belong on object nodes",
        ),
        (
            _closed({"a": {"type": "string", "additionalProperties": {"anyOf": [{"format": "uri"}]}}}),
            "only belong on object nodes",
        ),
        (
            _closed(
                {
                    "a": {
                        "type": "array",
                        "items": {"type": "string"},
                        "properties": {"k": {"type": "string", "pattern": "^(a+)+$"}},
                    }
                }
            ),
            "only belong on object nodes",
        ),
        (
            _closed({"a": {"type": "string"}}, items={"$ref": "http://127.0.0.1:9/y.json"}),
            "only belong on array nodes",
        ),
        (
            _closed({"a": _closed({"path": {"type": "string"}})}),
            "reserved property names",
        ),
        (
            _closed({"a": _closed({"call": {"type": "string"}})}),
            "reserved property names",
        ),
    ],
)
def test_props_schema_keywords_must_sit_on_their_own_node_type(
    schema: dict[str, Any], message: str
) -> None:
    request = _host_component_request()
    request["render_target"]["host_components"][0]["props_schema"] = schema

    with pytest.raises(ValidationError, match=message):
        GenerateRequest.model_validate(request)


def test_simple_meta_schema_fast_path_agrees_with_draft_2020_12_and_cache_respects_mutation() -> (
    None
):
    """The simple-schema fast path never accepts an invalid schema, and mutations are not stale."""
    from littlepress_contracts.contracts import generation

    meta = generation._meta_schema_validator()
    candidates: list[Any] = [
        {"type": "object", "properties": {}, "additionalProperties": False},
        {
            "type": "object",
            "properties": {
                "name": {"type": "string", "minLength": 1, "maxLength": 80},
                "count": {"type": "integer", "minimum": 0, "maximum": 100, "multipleOf": 1},
                "tags": {"type": "array", "items": {"type": "string"}, "uniqueItems": True},
                "kind": {"type": ["string", "null"], "enum": ["a", "b", None]},
            },
            "required": ["name"],
            "additionalProperties": False,
        },
        # Invalid schemas that must NEVER pass `_is_simple_valid_meta_schema`.
        {"type": "bogus"},
        {"type": ["string", "string"]},
        {"type": []},
        {"type": "string", "minLength": -1},
        {"type": "string", "minLength": True},
        {"type": "number", "multipleOf": 0},
        {"type": "number", "multipleOf": -2},
        {"type": "number", "minimum": float("nan")},
        {"type": "object", "required": ["a", "a"]},
        {"type": "object", "required": ("a",)},
        {"type": "object", "properties": {1: {"type": "string"}}},
        {"type": "object", "additionalProperties": "no"},
        {"type": "array", "uniqueItems": 1},
    ]

    for schema in candidates:
        if generation._is_simple_valid_meta_schema(schema):
            assert meta.is_valid(schema), f"fast path accepted invalid schema: {schema!r}"

    # Mutating a previously validated dict in place must not reuse the cached OK verdict.
    mutable: dict[str, Any] = {
        "type": "object",
        "properties": {"id": {"type": "string"}},
        "additionalProperties": False,
    }
    assert generation._payload_schema_problem(mutable) is None
    mutable["properties"]["id"]["minLength"] = -5
    assert generation._payload_schema_problem(mutable) is not None


def test_cached_payload_validator_preserves_schema_key_error_order() -> None:
    """Caching must not sort schema keys and change which simultaneous rule failure is first."""
    from littlepress_contracts.contracts.generation import validate_payload_instance

    required_first = {
        "type": "object",
        "properties": {"b": {"type": "string"}},
        "required": ["b"],
        "additionalProperties": False,
    }
    additional_first = {
        "type": "object",
        "properties": {"b": {"type": "string"}},
        "additionalProperties": False,
        "required": ["b"],
    }

    issue_req = validate_payload_instance(required_first, {"q": 1})
    issue_add = validate_payload_instance(additional_first, {"q": 1})
    assert issue_req is not None and issue_req.rule == "required"
    assert issue_add is not None and issue_add.rule == "additionalProperties"
