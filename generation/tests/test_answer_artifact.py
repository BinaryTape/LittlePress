"""The Host-facing answer compile: a request in, a standard SurfaceArtifact out."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from littlepress_foundation.contracts import AnswerCompileRequest, SurfaceArtifact
from littlepress_generation import AnswerRequestRejected, compile_answer_artifact

ROOT = Path(__file__).resolve().parents[2]


def _request(**changes: Any) -> AnswerCompileRequest:
    body: dict[str, Any] = {
        "contract_version": "1.0", "request_id": "req_7", "surface_id": "ans_7", "revision": 3,
        "answer": "Based on your terms, loan **$800", "done": False, "locale": "en",
    }
    body.update(changes)
    return AnswerCompileRequest.model_validate(body)


def _create(artifact: dict[str, Any]) -> dict[str, Any]:
    return dict(artifact["messages"][0]["createSurface"])


def test_a_partial_answer_is_a_streaming_snapshot_with_correlation_ids_only() -> None:
    artifact = compile_answer_artifact(_request())
    SurfaceArtifact.model_validate(artifact)
    assert artifact["surface_id"] == "ans_7" and artifact["revision"] == 3
    assert artifact["run_id"].startswith("compile.") and artifact["artifact_id"].startswith("answer.")
    assert len(artifact["run_id"]) == len("compile.") + 32
    create = _create(artifact)
    assert create["dataModel"]["runtimeState"]["answerState"] == "streaming"
    block = next(c for c in create["components"] if c["id"] == "b1")
    assert block["streaming"] is True and block["content"] == [{"text": "Based on your terms, loan $800"}]


def test_a_finished_answer_takes_the_widget_and_says_done() -> None:
    fixture = json.loads((ROOT / "ui-foundation/surface/contracts/fixtures/renderer/action-payload.json").read_text())
    widget = fixture["bundle"]
    base = json.loads((ROOT / "ui-foundation/surface/contracts/catalog/base-catalog.json").read_text())
    wire = {c["name"]: c["wire_name"] for c in base["components"]}
    for component in widget["messages"][0]["createSurface"]["components"]:
        component["component"] = wire.get(component["component"], component["component"])
    streaming = compile_answer_artifact(_request(answer="Start with these three options.", widget=widget))
    assert not any(c["id"].startswith("w.") for c in _create(streaming)["components"])
    done = compile_answer_artifact(_request(answer="Start with these three options.", done=True, revision=4, widget=widget))
    create = _create(done)
    assert create["dataModel"]["runtimeState"]["answerState"] == "done"
    assert any(c["id"].startswith("w.") for c in create["components"])


def test_a_widget_that_fails_the_catalog_is_the_callers_error() -> None:
    fixture = json.loads((ROOT / "ui-foundation/surface/contracts/fixtures/renderer/action-payload.json").read_text())
    widget = fixture["bundle"]
    base = json.loads((ROOT / "ui-foundation/surface/contracts/catalog/base-catalog.json").read_text())
    wire = {c["name"]: c["wire_name"] for c in base["components"]}
    components = widget["messages"][0]["createSurface"]["components"]
    for component in components:
        component["component"] = wire.get(component["component"], component["component"])
    button = next(c for c in components if c["component"] == "LPButton_Default")
    del button["label"]  # Required by the catalog; the envelope check does not see it.
    with pytest.raises(AnswerRequestRejected) as refused:
        compile_answer_artifact(_request(answer="Start with these three options.", done=True, revision=4, widget=widget))
    assert refused.value.code == "invalid_widget"
    # The place and the rule, from the component's own branch of the catalog.
    assert refused.value.path.startswith("/widget/messages/0/createSurface/components/")
    assert "missing required 'label'" in str(refused.value)
    # While the answer streams the Widget is not used, so it is not checked either.
    assert compile_answer_artifact(_request(answer="Start with these three options.", widget=widget))
