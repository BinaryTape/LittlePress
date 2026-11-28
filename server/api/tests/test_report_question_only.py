"""A Report request with only a question: the partner API refuses it, the Playground opts in.

The partner contract says `missing_material` (partner API v1, section 5.5), and that stays
exactly as it is for a request without the Playground's header, and on a deployment with no live
model. Our Playground sends `X-LittlePress-Material-Fallback: model`; then the model answers the
question from its own knowledge first and the report is written from that answer. Both calls
are the run's, so its usage counts both. The run then keeps the request the report was
really written from (the question with the model's answer), so a replay and an
older release read a request with material; the Idempotency-Key still compares what the
client sent. A run that ends before that answer keeps the question alone. The model is a local fake of Chat Completions on 127.0.0.1: nothing here spends
money.
"""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from littlepress_api import main
from littlepress_api.report.routes import MATERIAL_FALLBACK_HEADER
from littlepress_api.runs.repository import InMemoryGenerationRepository
from littlepress_generation import InferenceSettings, ReportGenerationRequest
from test_live_model_wiring import TOKEN, FakeChatCompletions, _settings, _start, chat  # noqa: F401

QUESTION = {
    "contract_version": "1.0",
    "request_id": "report.question.1",
    "question": "Search today's US headlines and write a briefing",
    "locale": "en",
}
KNOWLEDGE = json.dumps(
    {"material": "answer", "answer": "The model cannot see live news, so it cannot verify today's US headlines."},
    ensure_ascii=False,
)
# A report a model could write from that answer: it passes every check.
REPORT = """<ui-surface title="Today's US headlines cannot be verified">
<ui-column gap="sm">
<ui-title id="answer" value="Answer" role="title" />
<ui-text value="The model cannot see live news, so it cannot verify today's US headlines." />
</ui-column>
</ui-surface>"""
GENERATE = "/v1/chat/completions"


def _reply(text: str, prompt_tokens: int, output_tokens: int) -> tuple[int, dict[str, Any], dict[str, str]]:
    return (
        200,
        {
            "choices": [{"message": {"content": text}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": prompt_tokens, "completion_tokens": output_tokens},
        },
        {},
    )


def _headers(key: str, **extra: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {TOKEN}", "Idempotency-Key": key, **extra}


def _app(
    fake: FakeChatCompletions,
    tmp_path: Path,
    *,
    live_model: bool = True,
    repository: InMemoryGenerationRepository | None = None,
) -> Any:
    inference = fake.inference() if live_model else InferenceSettings.model_construct()
    return main.create_app(_settings(), inference=inference, repository=repository)


def _ask(client: TestClient, key: str, **headers: str) -> Any:
    return client.post(
        "/v1/report-generations", json=QUESTION, headers=_headers(key, **{MATERIAL_FALLBACK_HEADER: "model"}, **headers)
    )


def test_without_a_live_model_the_header_changes_nothing(
    chat: list[FakeChatCompletions], tmp_path: Path,  # noqa: F811
) -> None:
    fake = _start(chat)  # no replies scripted: any model call would fail the test's server
    repository = InMemoryGenerationRepository()
    with TestClient(_app(fake, tmp_path, live_model=False, repository=repository)) as client:
        plain = client.post("/v1/report-generations", json=QUESTION, headers=_headers("q-1"))
        flagged = client.post(
            "/v1/report-generations",
            json=QUESTION,
            headers=_headers("q-2", **{MATERIAL_FALLBACK_HEADER: "model"}),
        )

    for response in (plain, flagged):
        assert response.status_code == 422, response.text
        error = response.json()["error"]
        assert error["code"] == "validation"
        assert [(detail["code"], detail["path"]) for detail in error["details"]] == [("missing_material", "")]
        assert "a question alone is not enough" in error["details"][0]["message"]
    assert plain.json() == flagged.json(), "the caller sees exactly the same refusal"
    assert len(repository) == 0 and fake.paths == []


def test_the_fallback_needs_the_header_and_the_live_engine(
    chat: list[FakeChatCompletions], tmp_path: Path,  # noqa: F811
) -> None:
    fake = _start(chat)
    with TestClient(_app(fake, tmp_path)) as client:
        without_header = client.post("/v1/report-generations", json=QUESTION, headers=_headers("q-3"))
        offline = client.post(
            "/v1/report-generations?engine=offline",
            json=QUESTION,
            headers=_headers("q-4", **{MATERIAL_FALLBACK_HEADER: "model"}),
        )

    for response in (without_header, offline):
        assert response.status_code == 422, response.text
        assert [detail["code"] for detail in response.json()["error"]["details"]] == ["missing_material"]
    assert fake.paths == []


def test_the_playground_path_answers_from_model_knowledge_and_counts_both_calls(
    chat: list[FakeChatCompletions], tmp_path: Path,  # noqa: F811
) -> None:
    fake = _start(chat, _reply(KNOWLEDGE, 200, 60), _reply(REPORT, 1_500, 300))
    with TestClient(_app(fake, tmp_path)) as client:
        response = client.post(
            "/v1/report-generations",
            json=QUESTION,
            headers=_headers("q-5", **{MATERIAL_FALLBACK_HEADER: "model"}),
        )
        stored = client.get(f"/v1/report-generations/{response.json()['run_id']}", headers=_headers("x"))

    assert response.status_code == 200, response.text
    result = response.json()
    assert result["status"] == "completed", result
    assert fake.paths == [GENERATE, GENERATE], "the knowledge call, then the report"
    report = result["report"]
    assert report["question"] == QUESTION["question"]
    assert report["sources"] == [{"id": "model-knowledge", "label": "Model knowledge", "mock": False}]
    for usage in (result["usage"], stored.json()["usage"]):
        assert (usage["provider"], usage["model"], usage["model_calls"]) == ("chat_completions", "report-accurate", 2)
        assert (usage["input_tokens"], usage["output_tokens"]) == (1_700, 360)


def test_the_run_keeps_the_request_the_report_was_written_from_and_a_retry_returns_it(
    chat: list[FakeChatCompletions], tmp_path: Path,  # noqa: F811
) -> None:
    fake = _start(chat, _reply(KNOWLEDGE, 200, 60), _reply(REPORT, 1_500, 300))
    repository = InMemoryGenerationRepository()
    with TestClient(_app(fake, tmp_path, repository=repository)) as client:
        made = _ask(client, "q-7").json()
        retried = _ask(client, "q-7").json()
    # A new process reads the run back from storage, as after a restart or a rollback.
    with TestClient(_app(fake, tmp_path, repository=repository)) as client:
        restarted = _ask(client, "q-7").json()
        read = client.get(f"/v1/report-generations/{made['run_id']}", headers=_headers("x")).json()

    assert made["status"] == "completed", made
    stored = repository.find_run(made["run_id"])
    assert stored is not None
    assert stored.request["answer"] == json.loads(KNOWLEDGE)["answer"]
    assert stored.request["sources"] == [{"id": "model-knowledge", "label": "Model knowledge", "mock": False}]
    assert {key: stored.request[key] for key in QUESTION} == QUESTION and "model" not in stored.request
    # It passes the plain ReportRequest rules, which an older release applies when it reads it.
    assert ReportGenerationRequest.model_validate(stored.request).report_request().answer
    # The same question with the same key returns this run; the model is not asked again.
    for again in (retried, restarted, read):
        assert (again["run_id"], again["status"]) == (made["run_id"], "completed")
        assert again["report"] == made["report"]
    assert fake.paths == [GENERATE, GENERATE]


def _question_only_left(repository: InMemoryGenerationRepository, run_id: str) -> None:
    """A run that ended before the model's answer keeps the question alone, which the plain
    ReportRequest rules refuse."""
    stored = repository.find_run(run_id)
    assert stored is not None and stored.request["answer"] is None and stored.request["data"] is None
    with pytest.raises(ValidationError, match="missing_material"):
        ReportGenerationRequest.model_validate(stored.request).report_request()


def test_an_unusable_knowledge_answer_fails_the_run_and_charges_only_that_call(
    chat: list[FakeChatCompletions], tmp_path: Path,  # noqa: F811
) -> None:
    fake = _start(chat, _reply("The headlines are probably about the economy.", 200, 60))
    repository = InMemoryGenerationRepository()
    with TestClient(_app(fake, tmp_path, repository=repository)) as client:
        response = _ask(client, "q-6")

    result = response.json()
    assert result["status"] == "failed", result
    assert (result["error"]["code"], result["error"]["retryable"]) == ("validation", False)
    assert fake.paths == [GENERATE], "no report was asked for"
    usage = result["usage"]
    assert (usage["model_calls"], usage["input_tokens"], usage["output_tokens"]) == (1, 200, 60)
    _question_only_left(repository, result["run_id"])


def test_a_run_cancelled_before_the_answer_arrives_keeps_the_question_alone(
    chat: list[FakeChatCompletions], tmp_path: Path,  # noqa: F811
) -> None:
    fake = _start(chat, _reply(KNOWLEDGE, 200, 60))
    fake.gate = threading.Event()
    repository = InMemoryGenerationRepository()
    with TestClient(_app(fake, tmp_path, repository=repository)) as client:
        accepted = _ask(client, "q-8", Prefer="respond-async").json()
        run_id = accepted["run_id"]
        deadline = time.monotonic() + 5
        while not fake.paths and time.monotonic() < deadline:
            time.sleep(0.01)
        assert fake.paths == [GENERATE], "the knowledge call is out"
        cancelled = client.post(f"/v1/report-generations/{run_id}/cancel", headers=_headers("x"))
        fake.gate.set()
        result: dict[str, Any] = {}
        while time.monotonic() < deadline + 5:
            result = client.get(f"/v1/report-generations/{run_id}", headers=_headers("x")).json()
            if result["status"] in {"completed", "failed", "cancelled"}:
                break
            time.sleep(0.02)

    assert cancelled.status_code == 200, cancelled.text
    assert result["status"] == "cancelled", result
    assert fake.paths == [GENERATE], "no report was asked for"
    assert result["usage"]["model_calls"] == 1, "the knowledge call was sent, so it is charged"
    _question_only_left(repository, run_id)
