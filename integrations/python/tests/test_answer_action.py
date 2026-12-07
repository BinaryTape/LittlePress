import json
from pathlib import Path
from typing import Any

import pytest

from littlepress_contracts.contracts import AnswerAction, SurfaceArtifact
from littlepress_integrations import HostActionError, check_answer_action

# Shared with the TypeScript SDK's tests, so both check every case the same way.
FIXTURE: dict[str, Any] = json.loads(
    (
        Path(__file__).resolve().parents[2] / "typescript/test/fixtures/answer-action-check.json"
    ).read_text(encoding="utf-8")
)
CASES: list[dict[str, Any]] = FIXTURE["cases"]


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_shared_cases(case: dict[str, Any]) -> None:
    answer = None
    if case["answer"]:
        answer = {
            **FIXTURE["answer"],
            "messages": [*FIXTURE["answer"]["messages"], *case.get("append_messages", [])],
        }
    if case["error"] is None:
        action = check_answer_action(
            FIXTURE["actions"], case["action_name"], case["payload"], answer=answer
        )
        assert action.name == case["action_name"]
        return
    with pytest.raises(HostActionError) as caught:
        check_answer_action(FIXTURE["actions"], case["action_name"], case["payload"], answer=answer)
    message = str(caught.value)
    assert case["error"] in message
    if "secret" in case:
        assert case["secret"] not in message
        assert case["secret"] not in repr(caught.value.__cause__)


def test_models_and_plain_json_are_checked_alike() -> None:
    models = [AnswerAction.model_validate(action) for action in FIXTURE["actions"]]
    answer = SurfaceArtifact.model_validate(FIXTURE["answer"])
    payload = {"venue": "harbour", "guests": 3}

    from_models = check_answer_action(models, "book_table", payload, answer=answer)
    from_json = check_answer_action(
        FIXTURE["actions"], "book_table", payload, answer=FIXTURE["answer"]
    )

    assert from_models == from_json == models[2]


def test_schema_failures_name_the_field_and_rule() -> None:
    with pytest.raises(HostActionError) as caught:
        check_answer_action(FIXTURE["actions"], "book_table", {"venue": "harbour", "guests": 4711})
    assert str(caught.value) == (
        "Action book_table payload does not match its schema at /guests: "
        "does not meet the schema's 'maximum' rule"
    )


def test_an_answer_update_that_replaces_a_button_removes_its_action() -> None:
    answer = json.loads(json.dumps(FIXTURE["answer"]))
    button = next(
        component
        for component in answer["messages"][0]["createSurface"]["components"]
        if component["id"] == "b2"
    )
    answer["messages"].append(
        {
            "version": "v1.0",
            "updateComponents": {
                "surfaceId": answer["surface_id"],
                "components": [{key: value for key, value in button.items() if key != "tapAction"}],
            },
        }
    )

    with pytest.raises(HostActionError, match="not offered by this answer"):
        check_answer_action(FIXTURE["actions"], "confirm_order", {"id": "A"}, answer=answer)


def test_actions_are_checked_as_the_compile_request_checks_them() -> None:
    action = FIXTURE["actions"][0]
    with pytest.raises(HostActionError, match="invalid at /actions\\."):
        check_answer_action([action, action], "confirm_order", {"id": "A"})
    open_schema = {**action, "payload_schema": {"type": "object"}}
    with pytest.raises(HostActionError, match="invalid at /actions/0"):
        check_answer_action([open_schema], "confirm_order", {"id": "A"})
    with pytest.raises(HostActionError, match="must be a list"):
        check_answer_action(action, "confirm_order", {"id": "A"})  # type: ignore[arg-type]


def test_an_answer_that_is_not_an_artifact_is_refused() -> None:
    with pytest.raises(HostActionError, match="not a valid SurfaceArtifact"):
        check_answer_action(
            FIXTURE["actions"], "confirm_order", {"id": "A"}, answer={"messages": []}
        )
