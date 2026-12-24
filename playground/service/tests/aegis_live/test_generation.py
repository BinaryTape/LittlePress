"""The screens of a conversation, with the generation service replaced by a recorded transport.

How a program is asked for, checked and repaired is tested where it happens:
`generation/aegis-check/test/live-writer.test.mjs` and `generation/tests/test_aegis_program_writer.py`.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import replace
import json
from typing import Any

import httpx
import pytest

from littlepress_playground.aegis_live import program_service
from littlepress_playground.aegis_live.generation import GenerationError, Generator, describe_inputs, host_meta, keep_values
from littlepress_playground.aegis_live.program_service import ProgramService
from littlepress_playground.aegis_live.session import Artifact, Session, TurnContext, detect_language

RUNTIME = {"id": "aegis-quickjs-ui", "version": "2.3.0", "manifest_sha256": "d" * 64}
DAYS = {"name": "days", "type": "number", "value": 3, "description": "Days", "min": 1, "max": 7}


def written(**changed: Any) -> dict[str, Any]:
    return {"title": "Weather", "usage": ["Tap °C/°F."], "changes": [], "inputs": [dict(DAYS)], "spec": {"title": "Weather"},
            "source": "function App() {}", "compiled": "compiled", "runtime": RUNTIME, "scene_scripts": False,
            "timing": [{"step": "model", "ms": 5, "output_tokens": 1200}, {"step": "check", "ms": 9, "status": "ok"}], **changed}


def events(*found: tuple[str, dict[str, Any]]) -> httpx.Response:
    body = ": keep-alive\n\n" + "".join(f"event: {name}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n" for name, data in found)
    return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=body.encode())


@pytest.fixture(autouse=True)
def _service_address(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LITTLEPRESS_PLAYGROUND_API_BASE_URL", "http://generation.test")


class Studio:
    """A session whose screens are written by `answer`; `asked` is what the service was sent."""

    def __init__(self, answer: Callable[[httpx.Request], httpx.Response]) -> None:
        self.requests: list[httpx.Request] = []

        def handle(request: httpx.Request) -> httpx.Response:
            self.requests.append(request)
            return answer(request)

        self.generator = Generator(ProgramService(lambda: "studio-token", transport=httpx.MockTransport(handle)))
        self.session = Session(id="s")
        self.ctx = TurnContext(session=self.session, _start_ui=self.generator.start)

    async def build(self, request: str = "the weather", context: str = "", base: str | None = None) -> str:
        job = await self.generator.start(self.ctx, request, context, base=base)
        await asyncio.gather(*list(self.generator._tasks))
        return job

    @property
    def asked(self) -> list[dict[str, Any]]:
        return [json.loads(request.content) for request in self.requests]

    @property
    def ui(self) -> list[dict[str, Any]]:
        return [event for event in self.session._backlog if event.get("type") == "ui"]


def first_version() -> Artifact:
    return Artifact(job_id="v1", program="compiled v1", sha256="x", host_meta=None, spec={"title": "Weather"},
                    source="function App() { return <p>v1</p>; }")


async def test_a_screen_is_written_by_the_generation_service_and_announced() -> None:
    studio = Studio(lambda _: events(("progress", {"step": "write", "ms": 1, "output_tokens": 0}),
                                     ("progress", {"step": "check", "ms": 5, "output_tokens": 1200}), ("program", written())))
    studio.session.language, studio.session.last_words = "zh", "看看天气"
    job = await studio.build("the weather", "in Hangzhou")

    request = studio.requests[0]
    assert str(request.url) == "http://generation.test/internal/aegis-programs"
    assert request.headers["authorization"] == "Bearer studio-token"
    assert studio.asked == [{
        "request": "the weather", "context": "in Hangzhou", "language": "zh", "words": "看看天气", "base": None, "values": [],
        "addendum": "", "checks": {}, "scene_scripts": False, "reasoning_effort": None}]
    assert [event["status"] for event in studio.ui] == ["started", "progress", "progress", "ready"]
    assert [(event["step"], event["output_tokens"]) for event in studio.ui[1:3]] == [("write", 0), ("check", 1200)]
    ready = studio.ui[-1]
    assert (ready["title"], ready["usage"], ready["inputs"], ready["version"]) == ("Weather", ["Tap °C/°F."], [DAYS], 1)
    assert ready["output_tokens"] == 1200 and [step["step"] for step in ready["timing"]] == ["model", "check", "ready"]
    assert "base" not in ready and "changes" not in ready
    kept = studio.session.artifacts[job]
    assert (kept.program, kept.source, kept.runtime, kept.scene_scripts) == ("compiled", "function App() {}", RUNTIME, False)
    assert kept.host_meta == host_meta([DAYS])


async def test_a_program_without_a_title_or_inputs_is_named_by_its_request() -> None:
    studio = Studio(lambda _: events(("program", written(title="", inputs=[], usage=[]))))
    job = await studio.build("the weather in Hangzhou")
    assert studio.ui[-1]["title"] == "the weather in Hangzhou"
    assert studio.session.artifacts[job].host_meta is None


async def test_a_new_version_is_asked_for_with_the_program_on_screen_and_the_values_set_on_it() -> None:
    changed = written(changes=["Added a 6-hour line"], inputs=[{**DAYS, "value": 5}])
    studio = Studio(lambda _: events(("program", changed)))
    base = first_version()
    studio.session.keep_program(base, [dict(DAYS)])
    studio.session.set_value("v1", "days", 5)
    job = await studio.build("Add a 6-hour line", base="v1")

    assert studio.asked[0]["base"] == {"spec": base.spec, "source": base.source, "scene_scripts": False}
    assert [item["value"] for item in studio.asked[0]["values"]] == [5]
    started, ready = studio.ui[0], studio.ui[-1]
    assert (started["base"], started["version"], started["title"]) == ("v1", 2, "Weather")
    assert (ready["base"], ready["version"], ready["changes"]) == ("v1", 2, ["Added a 6-hour line"])
    assert ready["inputs"][0]["value"] == 5
    latest = studio.session.latest_program()
    assert latest is not None and (latest.job_id, latest.version, latest.base) == (job, 2, "v1")


async def test_a_value_set_while_a_version_is_built_reaches_it_and_a_changed_screen_fails_it() -> None:
    newer: list[object] = []

    def answer(_: httpx.Request) -> httpx.Response:
        studio.session.set_value("v1", "days", 7)  # set on the old version while the new one is written
        if newer:
            studio.session.keep_program(replace(first_version(), job_id="other", seq=99), [])
        return events(("program", written(changes=["c"])))

    studio = Studio(answer)
    studio.session.keep_program(first_version(), [dict(DAYS)])
    job = await studio.build("change", base="v1")
    assert studio.ui[-1]["inputs"][0]["value"] == 7
    assert studio.session.artifacts[job].host_meta["state"]["inputs"]["days"] == 7  # type: ignore[index]

    newer.append(True)  # this time another screen becomes the one on display meanwhile
    await studio.build("change", base=job)
    assert studio.ui[-1]["status"] == "failed" and "changed while this version was being built" in studio.ui[-1]["reason"]


async def test_the_choices_of_a_session_are_sent_with_each_screen() -> None:
    studio = Studio(lambda _: events(("program", written(scene_scripts=True))))
    studio.session.scene_scripts, studio.session.thinking = True, "none"
    studio.session.profile = replace(studio.session.profile, ui="Large type.", checks={"min_font_px": 18})
    scene = await studio.build("a pump station")
    assert studio.session.artifacts[scene].scene_scripts is True
    studio.session.scene_scripts = False  # turned off again: the service hears that the screen has a scene
    await studio.build("make it blue", base=scene)
    first, second = studio.asked
    assert (first["scene_scripts"], first["reasoning_effort"], first["checks"]) == (True, "none", {"min_font_px": 18})
    assert "Large type." in first["addendum"]
    assert (second["scene_scripts"], second["base"]["scene_scripts"]) == (False, True)


async def test_a_failure_says_why_in_the_page_and_the_conversation() -> None:
    timing = [{"step": "model", "ms": 5}]
    studio = Studio(lambda _: events(("failed", {"reason": "the checker is not built; run ./scripts/bootstrap.sh", "timing": timing})))
    await studio.build()
    failed = studio.ui[-1]
    assert (failed["status"], failed["reason"]) == ("failed", "the checker is not built; run ./scripts/bootstrap.sh")
    assert [step["step"] for step in failed["timing"]] == ["model", "failed"]
    assert "Nothing new is shown." in json.dumps(studio.session.history)
    assert studio.session.artifacts == {} and studio.generator._jobs == {}


def unreachable(_: httpx.Request) -> httpx.Response:
    raise httpx.ConnectError("refused")


def silent(_: httpx.Request) -> httpx.Response:
    raise httpx.ReadTimeout("nothing for 45 s")


async def test_a_generation_service_that_gives_no_program_fails_the_screen() -> None:
    unreadable = "the generation service's answer could not be read"
    cases: list[tuple[Callable[[httpx.Request], httpx.Response], str]] = [
        (unreachable, program_service.NOT_REACHED),
        (silent, program_service.STOPPED),
        (lambda _: httpx.Response(401), program_service.REFUSED_TOKEN),
        (lambda _: httpx.Response(404), program_service.NOT_OFFERED),
        (lambda _: httpx.Response(422), "the generation service answered HTTP 422"),
        (lambda _: events(("progress", {"step": "write", "ms": 1, "output_tokens": 0})), program_service.STOPPED),
        (lambda _: events(("program", {"title": "no program"})), unreadable),
        (lambda _: httpx.Response(200, content=b"event: program\ndata: {\n\n"), unreadable),
    ]
    for answer, reason in cases:
        studio = Studio(answer)
        await studio.build()
        assert (studio.ui[-1]["status"], studio.ui[-1]["reason"]) == ("failed", reason)


async def test_without_an_address_no_request_is_sent(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("LITTLEPRESS_PLAYGROUND_API_BASE_URL")
    studio = Studio(lambda _: events(("program", written())))
    await studio.build()
    assert studio.ui[-1]["reason"] == program_service.NOT_REACHED and studio.requests == []


async def test_a_new_version_of_a_forgotten_program_is_refused() -> None:
    studio = Studio(lambda _: events(("program", written())))
    with pytest.raises(GenerationError, match="that screen is gone"):
        await studio.build("make it blue", base="gone")


async def test_a_new_version_waits_for_screens_in_progress_and_blocks_new_ones(monkeypatch: pytest.MonkeyPatch) -> None:
    studio = Studio(lambda _: events(("program", written())))
    generator, ctx = studio.generator, studio.ctx
    release = asyncio.Event()

    async def slow_run(*_: object, **__: object) -> None:
        await release.wait()

    monkeypatch.setattr(generator, "_run", slow_run)
    studio.session.keep_program(first_version(), [])

    await generator.start(ctx, "a mortgage calculator", "")
    with pytest.raises(GenerationError, match="still being built"):
        await generator.start(ctx, "make it blue", "", base="v1")  # would revise the old screen
    release.set()
    await asyncio.gather(*generator._tasks)
    release.clear()
    await generator.start(ctx, "make it blue", "", base="v1")
    for base in (None, "v1"):
        with pytest.raises(GenerationError, match="being changed"):
            await generator.start(ctx, "another", "", base=base)
    release.set()
    await asyncio.gather(*generator._tasks)
    await generator.start(ctx, "now it can", "")
    await asyncio.gather(*generator._tasks)


def test_the_screen_on_display_is_the_latest_asked_for_not_the_latest_to_finish() -> None:
    session = Session(id="s")
    session.keep_program(replace(first_version(), job_id="b", seq=2), [])
    session.keep_program(replace(first_version(), job_id="a", seq=1), [])  # finished last
    latest = session.latest_program()
    assert latest is not None and latest.job_id == "b"


def test_values_are_kept_only_in_the_inputs_type_and_range() -> None:
    session = Session(id="s")
    session.keep_program(first_version(), [{"name": "n", "type": "number", "value": 1, "max": 5}, {"name": "t", "type": "string", "value": "a"}])
    for name, value in (("n", "text"), ("n", float("inf")), ("n", 9), ("n", True), ("t", 3), ("t", "x" * 201)):
        session.set_value("v1", name, value)
    assert [item["value"] for item in session.inputs["v1"]] == [1, "a"]
    session.set_value("v1", "n", 4)
    assert session.inputs["v1"][0]["value"] == 4
    assert keep_values([{"name": "n", "type": "number", "value": 1}], [{"name": "n", "type": "number", "value": float("nan")}])[0]["value"] == 1


def test_keep_values_carries_set_values_within_the_new_bounds() -> None:
    earlier: list[dict[str, Any]] = [
        {"name": "days", "type": "number", "value": 5},
        {"name": "unit", "type": "enum", "value": "f", "options": ["c", "f"]},
        {"name": "city", "type": "string", "value": "Hangzhou"},
        {"name": "speed", "type": "number", "value": 90},
    ]
    new: list[dict[str, Any]] = [
        {"name": "days", "type": "number", "value": 3, "min": 1, "max": 7},
        {"name": "unit", "type": "enum", "value": "c", "options": ["c", "k"]},  # "f" is no longer a choice
        {"name": "city", "type": "boolean", "value": True},  # same name, other type
        {"name": "speed", "type": "number", "value": 10, "max": 50},  # out of the new range
    ]
    assert [item["value"] for item in keep_values(new, earlier)] == [5, "c", True, 10]


def test_the_inputs_become_the_page_s_meta_file_and_a_line_for_the_voice_model() -> None:
    inputs: list[dict[str, Any]] = [
        {"name": "angle", "type": "number", "value": 30, "description": "Angle", "min": 5, "max": 80},
        {"name": "mode", "type": "enum", "value": "slow", "description": "Speed", "options": ["slow", "fast"]},
    ]
    assert host_meta(inputs) == {
        "inputs": {"angle": {"type": "number", "nullable": False}, "mode": {"type": "string", "nullable": False}},
        "outputs": {}, "actions": {}, "state": {"revision": 0, "inputs": {"angle": 30, "mode": "slow"}}}
    assert "5 to 80" in describe_inputs(inputs) and "one of slow / fast" in describe_inputs(inputs)


def test_detect_language_needs_more_than_one_character() -> None:
    assert detect_language("Make an English flashcard for the character 月") == "en"
    assert detect_language("帮我设置 iPhone 的静音模式") == "zh"
    assert detect_language("把摆长改成两米") == "zh"
    assert detect_language("Show me a pendulum") == "en"
