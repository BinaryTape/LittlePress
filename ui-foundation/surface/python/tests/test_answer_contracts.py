"""The two whole-answer contracts: the compile request and the update an app applies."""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError

from littlepress_foundation.contracts import (
    AnswerAction,
    AnswerCompileRequest,
    SurfaceArtifact,
    SurfaceUpdate,
    contract_schema,
)


def _update(**changes: Any) -> dict[str, Any]:
    update: dict[str, Any] = {
        "contract_version": "1.0",
        "surface_id": "ans_1",
        "base_revision": 3,
        "revision": 4,
        "messages": [
            {"version": "v1.0", "updateComponents": {"surfaceId": "ans_1", "components": [
                {"id": "b1", "component": "LPRichText_Default", "role": "body", "content": [{"text": "第一步"}]}]}},
            {"version": "v1.0", "updateDataModel": {"surfaceId": "ans_1", "path": "/runtimeState/answerState",
                                                    "value": "done"}},
        ],
    }
    update.update(changes)
    return update


def test_a_compile_request_carries_the_answer_so_far_and_its_revision() -> None:
    request = AnswerCompileRequest.model_validate({
        "contract_version": "1.0", "request_id": "req_1", "surface_id": "ans_1", "revision": 0,
        "answer": "", "done": False, "locale": "zh-Hans",
    })
    assert request.answer == "" and request.widget is None
    with pytest.raises(ValidationError):
        AnswerCompileRequest.model_validate({**request.model_dump(), "extra": 1})
    with pytest.raises(ValidationError):
        # 70,000 Chinese characters are 210,000 UTF-8 bytes: over the 200 KiB answer budget.
        AnswerCompileRequest.model_validate({**request.model_dump(), "answer": "字" * 70_000})
    assert AnswerCompileRequest.model_validate({**request.model_dump(), "answer": "a" * 204_800}).answer


def test_an_update_moves_one_surface_forward_with_only_update_messages() -> None:
    assert SurfaceUpdate.model_validate(_update()).revision == 4
    for bad in (
        _update(revision=3),
        _update(messages=[{"version": "v1.0", "createSurface": {"surfaceId": "ans_1", "catalogId": "x"}}]),
        _update(messages=[{"version": "v1.0", "updateDataModel": {"surfaceId": "other", "path": "/a", "value": 1}}]),
    ):
        with pytest.raises(ValidationError):
            SurfaceUpdate.model_validate(bad)


def test_a_revision_beyond_what_every_sdk_reads_exactly_is_refused() -> None:
    # 2**53 - 1 is the largest integer JavaScript holds exactly; past it two revisions can read
    # as the same number, so an update could land on the wrong base.
    assert SurfaceUpdate.model_validate(_update(base_revision=2**53 - 2, revision=2**53 - 1)).revision == 2**53 - 1
    for bad in (_update(base_revision=1, revision=2**53), _update(base_revision=2**53, revision=2**53 + 1)):
        with pytest.raises(ValidationError):
            SurfaceUpdate.model_validate(bad)
    with pytest.raises(ValidationError):
        AnswerCompileRequest.model_validate({
            "contract_version": "1.0", "request_id": "req_1", "surface_id": "ans_1", "revision": 2**53,
            "answer": "", "done": False, "locale": "zh-Hans",
        })


def _request(**changes: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "contract_version": "1.0", "request_id": "req_1", "surface_id": "ans_1", "revision": 0,
        "answer": "", "done": False, "locale": "en-US",
    }
    body.update(changes)
    return body


_ACTION: dict[str, Any] = {
    "name": "confirm_order", "risk": "low", "loading_behavior": "component", "invokes_model": False,
    "payload_schema": {"type": "object", "additionalProperties": False, "required": ["id"],
                       "properties": {"id": {"type": "string"}}},
}


def test_an_answer_is_markdown_unless_the_request_says_lp_mdx() -> None:
    request = AnswerCompileRequest.model_validate(_request())
    assert request.format == "markdown" and request.actions is None and request.data is None
    lpmdx = AnswerCompileRequest.model_validate(_request(format="lp-mdx", actions=[_ACTION], data={"rows": [1]}))
    assert lpmdx.format == "lp-mdx" and lpmdx.actions is not None and lpmdx.actions[0].name == "confirm_order"
    with pytest.raises(ValidationError):
        AnswerCompileRequest.model_validate(_request(format="mdx"))


@pytest.mark.parametrize("change", [
    {"actions": [_ACTION, _ACTION]},
    {"actions": [{**_ACTION, "payload_schema": {"type": "object", "properties": {}}}]},
    {"actions": [{**_ACTION, "payload_schema": {"type": "string"}}]},
    {"actions": [{**_ACTION, "name": "Confirm Order"}]},
    {"actions": [{key: value for key, value in _ACTION.items() if key != "risk"}]},
    {"actions": [{**_ACTION, "payload_schema": {**_ACTION["payload_schema"], "$ref": "https://example.com/s"}}]},
    {"data": [1, 2]},
    {"data": {"value": float("nan")}},
])
def test_answer_actions_and_data_are_checked_like_a_widgets(change: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        AnswerCompileRequest.model_validate(_request(format="lp-mdx", **change))


def test_answer_actions_need_no_bindings_because_the_tag_writes_the_payload() -> None:
    # A Widget's HostAction needs a binding for every required field; an answer's does not.
    action = AnswerAction.model_validate(_ACTION)
    assert action.payload_schema["required"] == ["id"]


def test_an_artifact_may_carry_diagnostics_for_the_host() -> None:
    schema = contract_schema("SurfaceArtifact")
    definitions = schema["$defs"]
    assert "diagnostics" in definitions["SurfaceArtifact"]["properties"]
    assert "diagnostics" not in definitions["SurfaceArtifact"].get("required", [])
    assert "format" not in definitions["AnswerCompileRequest"].get("required", [])


def test_an_artifact_without_diagnostics_serializes_as_before() -> None:
    import json
    from pathlib import Path

    fixture = json.loads((Path(__file__).resolve().parents[2] / "contracts/fixtures/valid/surface-artifact.json").read_text())
    artifact = SurfaceArtifact.model_validate(fixture)
    assert "diagnostics" not in artifact.model_dump(mode="json")
    noted = SurfaceArtifact.model_validate({**fixture, "diagnostics": [
        {"code": "unknown_tag", "path": "/answer", "message": "line 1, column 1: <x> is not an LP-MDX tag"}]})
    assert noted.model_dump(mode="json")["diagnostics"][0]["code"] == "unknown_tag"


def _script(program: bytes = b";globalThis.__lpMount(App);", **changes: Any) -> dict[str, Any]:
    import base64
    import hashlib

    script: dict[str, Any] = {
        "asset_key": "answer-script-0123.js", "media_type": "text/javascript", "size_bytes": len(program),
        "sha256": hashlib.sha256(program).hexdigest(), "content_base64": base64.b64encode(program).decode()}
    script.update(changes)
    return script


def test_an_artifact_may_carry_the_programs_of_its_script_blocks() -> None:
    import json
    from pathlib import Path

    fixture = json.loads((Path(__file__).resolve().parents[2] / "contracts/fixtures/valid/surface-artifact.json").read_text())
    assert "scripts" not in SurfaceArtifact.model_validate(fixture).model_dump(mode="json")
    carried = SurfaceArtifact.model_validate({**fixture, "scripts": [_script()]}).model_dump(mode="json")
    assert carried["scripts"] == [_script()]
    schema = contract_schema("SurfaceArtifact")["$defs"]
    assert "scripts" not in schema["SurfaceArtifact"].get("required", [])
    assert schema["ScriptAsset"]["properties"]["size_bytes"]["maximum"] == 1024 * 1024


@pytest.mark.parametrize("change", [
    {"size_bytes": 3},
    {"sha256": "0" * 64},
    {"content_base64": "not base64!"},
    {"media_type": "text/html"},
    {"asset_key": "../escape.js"},
])
def test_a_script_must_be_exactly_the_bytes_its_size_and_hash_describe(change: dict[str, Any]) -> None:
    import json
    from pathlib import Path

    fixture = json.loads((Path(__file__).resolve().parents[2] / "contracts/fixtures/valid/surface-artifact.json").read_text())
    with pytest.raises(ValidationError):
        SurfaceArtifact.model_validate({**fixture, "scripts": [_script(**change)]})
    with pytest.raises(ValidationError):
        SurfaceArtifact.model_validate({**fixture, "scripts": [_script(), _script()]})


def test_exports_are_unique_json_pointers_below_data() -> None:
    request = AnswerCompileRequest.model_validate(_request(exports=["/data/points", "/data/a~1b/0"]))
    assert request.exports == ["/data/points", "/data/a~1b/0"]
    assert AnswerCompileRequest.model_validate(_request()).exports is None
    for bad in (["/data/"], ["/data"], ["/rows"], ["/data//a"], ["/data/a~2"], ["/data/a", "/data/a"],
                [f"/data/k{index}" for index in range(17)], ["/data/" + "a" * 600]):
        with pytest.raises(ValidationError):
            AnswerCompileRequest.model_validate(_request(exports=bad))
    schema = contract_schema("AnswerCompileRequest")
    assert "exports" in str(schema)
