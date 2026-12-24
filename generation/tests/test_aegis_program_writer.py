"""The writer of Aegis programs: steps of the loop as processes, model calls, and setup problems.

What is asked and when a program is repaired is tested where the loop lives,
``generation/aegis-check/test/live-writer.test.mjs``.
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any
from collections.abc import Iterator

import pytest

from littlepress_generation import AegisProgramError, AegisProgramRequest, AegisProgramWriter, InferenceSettings
from littlepress_generation.aegis import program_writer
from littlepress_generation.answer.scripts import REPO_CHECK_DIR

SPEC = {"title": "Counter", "usage": ["Look."], "inputs": {"count": {"type": "number", "value": 2}}}


def answer(source: str) -> str:
    return f"```json\n{json.dumps(SPEC)}\n```\n```jsx\n{source}\n```"


class Model:
    """An OpenAI-compatible endpoint that gives the scripted replies in order."""

    def __init__(self) -> None:
        self.replies: list[tuple[int, Any]] = []
        self.requests: list[dict[str, Any]] = []
        model = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:  # noqa: N802
                model.requests.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
                status, body = model.replies.pop(0)
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *_: object) -> None:
                pass

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def says(self, text: str, finish: str = "stop") -> None:
        self.replies.append((200, {
            "choices": [{"message": {"content": text}, "finish_reason": finish}],
            "usage": {"prompt_tokens": 9, "completion_tokens": 40, "completion_tokens_details": {"reasoning_tokens": 15}},
        }))

    def settings(self, **more: Any) -> InferenceSettings:
        return InferenceSettings.model_construct(
            base_url=f"http://127.0.0.1:{self.server.server_port}", model="m", api_key=None, reasoning_effort=None, max_output_tokens=6000, **more)


@pytest.fixture
def model(monkeypatch: pytest.MonkeyPatch) -> Iterator[Model]:
    monkeypatch.setenv("NO_PROXY", "127.0.0.1")
    served = Model()
    yield served
    served.server.shutdown()
    served.server.server_close()


# Stands in for `node scripts/live-step.mjs`: asks twice, then hands over what the model wrote.
FAKE_STEP = """
import json, os, sys
asked = json.load(sys.stdin)
def line(**fields): print(json.dumps(fields), flush=True)
if "request" in asked:
    line(type="next", next={"kind": "model", "step": "write", "system": "S", "prompt": json.dumps(asked["request"]), "maxTokens": 32000, "state": {"n": 1}})
elif asked["state"]["n"] == 1:
    line(type="mark", step="model", answer=True)
    line(type="checking")
    line(type="mark", step="check", status="invalid")
    line(type="next", next={"kind": "model", "step": "fix", "system": "S", "prompt": "fix " + asked["answer"], "maxTokens": 32000, "state": {"n": 2}})
else:
    program = {"title": "T", "usage": [], "changes": [], "inputs": [], "hostMeta": {}, "spec": {}, "source": asked["answer"], "compiled": ",".join(sorted(os.environ)), "runtimeVersion": "2.0.0", "sceneScripts": True}
    line(type="next", next={"kind": "ready", "program": program})
"""


def fake_checker(directory: Path, step: str = FAKE_STEP, state: str = "fresh") -> Path:
    (directory / "scripts").mkdir(parents=True, exist_ok=True)
    (directory / "scripts/live-step.mjs").write_text(step, encoding="utf-8")
    (directory / "scripts/build-state.mjs").write_text(f"print('{json.dumps({'state': state})}')", encoding="utf-8")
    return directory


def writer(settings: InferenceSettings | None, directory: Path) -> AegisProgramWriter:
    return AegisProgramWriter(settings, check_dir=directory, node=sys.executable)


def refused(subject: AegisProgramWriter, request: str = "a counter") -> AegisProgramError:
    with pytest.raises(AegisProgramError) as caught:
        asyncio.run(subject.write(AegisProgramRequest(request)))
    return caught.value


def test_each_prompt_goes_to_the_model_and_its_answer_to_the_next_step(model: Model, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LITTLEPRESS_MODEL_API_KEY", "secret")
    model.says("first")
    model.says("second")
    told: list[tuple[str, int]] = []
    request = AegisProgramRequest("加税", base={"spec": {"a": 1}, "source": "s", "scene_scripts": True}, reasoning_effort="low", scene_scripts=False)
    program = asyncio.run(writer(model.settings(), fake_checker(tmp_path)).write(request, lambda step, _ms, tokens: told.append((step, tokens))))

    assert [item["messages"][1]["content"] for item in model.requests][1] == "fix first"
    sent = json.loads(model.requests[0]["messages"][1]["content"])
    assert (sent["policy"], sent["request"], sent["base"]) == ("service", "加税", {"spec": {"a": 1}, "source": "s", "sceneScripts": True})
    assert {(item["max_tokens"], item["reasoning_effort"]) for item in model.requests} == {(32000, "low")}
    assert told == [("write", 0), ("check", 40), ("fix", 40)]
    assert (program.source, program.scene_scripts, program.runtime) == ("second", True, None)
    first, check = program.timing
    assert (first["step"], first["model"], first["output_tokens"], first["reasoning_tokens"]) == ("model", "m", 40, 15)
    assert (check["step"], check["status"]) == ("check", "invalid")
    assert "LITTLEPRESS_MODEL_API_KEY" not in program.compiled  # the step's environment


def test_the_endpoints_own_effort_is_used_unless_the_person_chose(model: Model, tmp_path: Path) -> None:
    model.says("first")
    model.says("second")
    settings = model.settings().model_copy(update={"reasoning_effort": "high"})
    asyncio.run(writer(settings, fake_checker(tmp_path)).write(AegisProgramRequest("x")))
    assert {item["reasoning_effort"] for item in model.requests} == {"high"}


def test_a_failed_call_says_why_without_the_providers_words(model: Model, tmp_path: Path) -> None:
    subject = writer(model.settings(), fake_checker(tmp_path))
    model.replies.append((402, {"error": {"message": "no balance on account 42"}}))
    assert str(refused(subject)) == "m: the model service answered HTTP 402"
    for text in ("```jsx\ncut", ""):
        model.says(text, finish="length")
        assert str(refused(subject)) == "m: the answer was cut off at the limit of 32000 tokens"
    model.says("")
    assert str(refused(subject)) == "m: the model wrote no program"
    model.server.shutdown()
    model.server.server_close()
    assert str(refused(subject)).startswith("m: request failed: ")


def test_a_failure_keeps_what_was_done_until_then(model: Model, tmp_path: Path) -> None:
    model.says("first")
    model.replies.append((500, {}))
    assert [item["step"] for item in refused(writer(model.settings(), fake_checker(tmp_path))).timing] == ["model", "check"]


def test_without_an_endpoint_nothing_is_started(tmp_path: Path) -> None:
    assert str(refused(writer(None, tmp_path))) == "no model configured"


@pytest.mark.parametrize(("state", "message"), [
    ("missing", "the checker is not built; run ./scripts/bootstrap.sh"),
    ("failed", "the checker's last build failed; run ./generation/aegis-check/scripts/build.sh to see why"),
    ("dependencies", "the checker is missing a dependency; run ./scripts/bootstrap.sh"),
])
def test_a_checkout_that_cannot_check_is_found_before_the_model_is_paid(model: Model, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, state: str, message: str) -> None:
    monkeypatch.setattr(program_writer, "REPO_CHECK_DIR", tmp_path)
    assert str(refused(writer(model.settings(), fake_checker(tmp_path, state=state)))) == message
    assert model.requests == []


def test_a_build_that_goes_missing_is_probed_again(model: Model, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(program_writer, "REPO_CHECK_DIR", tmp_path)
    broken = "import sys; sys.exit('Error [ERR_MODULE_NOT_FOUND]: dist')"
    subject = writer(model.settings(), fake_checker(tmp_path, step=broken))
    assert str(refused(subject)) == "the checker is missing a dependency; run ./scripts/bootstrap.sh"
    fake_checker(tmp_path, step=broken, state="missing")
    assert str(refused(subject)) == "the checker is not built; run ./scripts/bootstrap.sh"


def test_a_step_that_crashes_is_not_blamed_on_the_program(model: Model, tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    crashed = fake_checker(tmp_path, step="raise TypeError('quotes the person')")
    assert str(refused(writer(model.settings(), crashed))) == "the checker failed (exit 1)"
    assert "TypeError" in caplog.text and "quotes the person" not in caplog.text
    assert str(refused(writer(model.settings(), fake_checker(tmp_path, step="print('{}')")))) == "the checker failed (exit 0)"
    away = AegisProgramWriter(model.settings(), check_dir=tmp_path, node=str(tmp_path / "no-node"))
    assert str(refused(away)) == program_writer.NODE_MISSING


def test_a_step_that_hangs_is_stopped(model: Model, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(program_writer, "STEP_TIMEOUT_SECONDS", 0.5)
    hangs = fake_checker(tmp_path, step="import time; time.sleep(30)")
    assert str(refused(writer(model.settings(), hangs))) == "the checker did not finish within 60 s"


def test_only_so_many_programs_are_written_at_once(model: Model, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(program_writer, "MAX_PROGRAMS", 0)
    assert "still building earlier screens" in str(refused(writer(model.settings(), fake_checker(tmp_path))))


@pytest.mark.skipif(not (REPO_CHECK_DIR / "dist/aegis-ui/live-writer.js").is_file(), reason="generation/aegis-check is not built")
def test_a_broken_program_is_repaired_with_the_real_checker(model: Model) -> None:
    model.says(answer("export default function App() { return <p>{missing}</p> }"))
    model.says(answer("export default function App() { const { count } = useHostState(); return <p>{count}</p> }"))
    program = asyncio.run(AegisProgramWriter(model.settings()).write(AegisProgramRequest("a counter", language="en")))
    assert "'missing' is not defined" in model.requests[1]["messages"][1]["content"]
    assert (program.title, program.usage, program.inputs[0]["value"]) == ("Counter", ["Look."], 2)
    assert program.runtime is not None and program.runtime["id"] == "aegis-quickjs-ui"
    assert [item["step"] for item in program.timing] == ["model", "check", "repair", "recheck", "lint"]
