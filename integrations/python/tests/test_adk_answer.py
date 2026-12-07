"""``littlepress_integrations.adk``: the Host's own ADK agent writes the answer; a per-turn
switch decides whether LittlePress draws it. A scripted ``BaseLlm`` and a fake compiler: no
network and no model key."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator
import json
import subprocess
import sys
from typing import Any

import pytest

pytest.importorskip("google.adk")

from google.adk.agents import LlmAgent  # noqa: E402
from google.adk.agents.run_config import RunConfig, StreamingMode  # type: ignore[attr-defined]  # noqa: E402
from google.adk.models.base_llm import BaseLlm  # noqa: E402
from google.adk.models.llm_request import LlmRequest  # noqa: E402
from google.adk.models.llm_response import LlmResponse  # noqa: E402
from google.adk.runners import Runner  # noqa: E402
from google.adk.sessions import InMemorySessionService  # noqa: E402
from google.genai import types  # noqa: E402
from pydantic import Field  # noqa: E402

from littlepress_contracts.contracts import AnswerCompileRequest, SurfaceArtifact  # noqa: E402
from littlepress_integrations import adk  # noqa: E402
from littlepress_integrations.adk import (  # noqa: E402
    ANSWER_FRAME,
    AnswerRun,
    answer_callback,
    stream_answer,
)

from test_answers import _with_script_block, answer  # noqa: E402

GUIDE = '# Writing the answer in LP-MDX\n\nUse tags like {this} and {"json": 1}.\n'
ACTIONS = [
    {
        "name": "choose_plan",
        "risk": "low",
        "loading_behavior": "component",
        "invokes_model": False,
        "payload_schema": {
            "type": "object",
            "additionalProperties": False,
            "required": ["plan"],
            "properties": {"plan": {"type": "string"}},
        },
    }
]
DATA = {"sales": [{"month": "Jan", "revenue": 120}]}
PROGRAM = b";compiled(counter);"
REPLY = 'Plan A is cheaper.\n\n<button action="choose_plan" payload=\'{"plan": "A"}\'>Choose A</button>\n'


def text(value: str, *, partial: bool = False, thought: bool = False) -> LlmResponse:
    part = types.Part(text=value, thought=True) if thought else types.Part(text=value)
    return LlmResponse(content=types.Content(role="model", parts=[part]), partial=partial or None)


def streamed(*pieces: str) -> list[LlmResponse]:
    """A model response as SSE streams it: each fragment, then the whole text once."""
    return [*(text(piece, partial=True) for piece in pieces), text("".join(pieces))]


def call(name: str, **args: Any) -> LlmResponse:
    function = types.FunctionCall(name=name, args=args)
    return LlmResponse(
        content=types.Content(role="model", parts=[types.Part(function_call=function)])
    )


def with_call(value: str, name: str) -> LlmResponse:
    """A whole response with text and then a function call."""
    parts = [
        types.Part(text=value),
        types.Part(function_call=types.FunctionCall(name=name, args={})),
    ]
    return LlmResponse(content=types.Content(role="model", parts=parts))


class ScriptedLlm(BaseLlm):
    """Answers each model call with the next scripted list of responses and records the
    system instruction of every call."""

    model: str = "scripted"
    script: list[list[LlmResponse]]
    instructions: list[str] = Field(default_factory=list)
    fail_on_call: int | None = None

    async def generate_content_async(
        self, llm_request: LlmRequest, stream: bool = False
    ) -> AsyncGenerator[LlmResponse, None]:
        self.instructions.append(str(llm_request.config.system_instruction or ""))
        position = len(self.instructions) - 1
        if self.fail_on_call == position:
            raise ConnectionError("the model went away")
        for response in self.script[position]:
            await asyncio.sleep(0)
            yield response


class FakeCompiler:
    """Compiles to one text block (and a script block when the text has one)."""

    def __init__(
        self, *, fail_when_done: bool = False, guide: str | None = GUIDE, delay: float = 0
    ) -> None:
        self.delay = delay
        self.sent: list[AnswerCompileRequest] = []
        self.fail_when_done = fail_when_done
        self.guide = guide
        self.guide_reads = 0

    async def get_authoring_guide(self) -> str:
        self.guide_reads += 1
        if self.guide is None:
            raise ConnectionError("no guide today")
        return self.guide

    async def compile(self, request: AnswerCompileRequest) -> SurfaceArtifact:
        self.sent.append(request)
        await asyncio.sleep(self.delay)
        if request.done and self.fail_when_done:
            raise ConnectionError("compile service unavailable")
        state = "done" if request.done else "streaming"
        artifact = answer(
            request.revision,
            request.answer.split("<script-block")[0],
            state,
            surface=request.surface_id,
        )
        if "</script-block>" in request.answer:
            artifact = _with_script_block(artifact, PROGRAM)
        return artifact


def unprompted(prompt: str) -> bool:
    """The Host's own instruction only, as ADK renders it, with no LP-MDX section."""
    return (
        prompt.startswith("You help Ada.")
        and "## From the Host" not in prompt
        and (GUIDE.strip() not in prompt)
    )


def get_plan() -> dict[str, Any]:
    """The user's current plan."""
    return {"plan": "B", "price": 45}


def agent(model: ScriptedLlm, compiler: FakeCompiler, **options: Any) -> LlmAgent:
    return LlmAgent(
        name="support",
        model=model,
        instruction="You help {user_name}.",
        tools=[get_plan],
        before_model_callback=answer_callback(compiler),
        **options,
    )


async def run_turn(
    root: LlmAgent,
    compiler: FakeCompiler,
    *,
    question: str = "Which plan?",
    **options: Any,
) -> tuple[AnswerRun, list[Any], list[dict[str, Any]]]:
    sessions = InMemorySessionService()
    await sessions.create_session(
        app_name="demo", user_id="u1", session_id="s1", state={"user_name": "Ada"}
    )
    runner = Runner(agent=root, app_name="demo", session_service=sessions)
    events = runner.run_async(
        user_id="u1",
        session_id="s1",
        new_message=types.Content(role="user", parts=[types.Part(text=question)]),
        run_config=RunConfig(streaming_mode=StreamingMode.SSE),
    )
    options.setdefault("locale", "en-US")
    options.setdefault("min_interval", 0)
    turn = stream_answer(events, compiler, **options)
    items: list[Any] = []
    frames: list[dict[str, Any]] = []
    async for item in turn:
        # The turn stays with the run: code of the Host between items is not in it.
        assert adk._current.get() is None
        items.append(item)
        if isinstance(item, dict):
            assert item["type"] == ANSWER_FRAME
            frames.append(item)
    return turn, items, frames


def test_on_the_section_follows_the_hosts_instruction_and_littlepress_draws_the_answer() -> None:
    model = ScriptedLlm(script=[streamed("Plan A ", "is cheaper.\n\n", REPLY.split("\n\n", 1)[1])])
    compiler = FakeCompiler()
    turn, items, frames = asyncio.run(
        run_turn(
            agent(model, compiler), compiler, instructions="Be brief.", actions=ACTIONS, data=DATA
        )
    )

    prompt = model.instructions[0]
    # The Host's instruction comes first, with its {state} templating resolved; the section's
    # braces stay literal.
    assert prompt.startswith("You help Ada.")
    assert (
        prompt.index("You help Ada.")
        < prompt.index(GUIDE.strip())
        < prompt.index("## From the Host")
    )
    assert "{this}" in prompt and '{"json": 1}' in prompt
    assert "Be brief." in prompt and "`choose_plan` {plan: string}" in prompt
    assert "`/data/sales`: list of 1 × {month: string, revenue: number}" in prompt
    assert "120" not in prompt

    sent = compiler.sent[-1]
    assert sent.done and sent.format == "lp-mdx" and sent.answer == REPLY
    assert [action.name for action in sent.actions or []] == ["choose_plan"] and sent.data == DATA

    result = turn.result
    json.dumps(result)  # plain JSON, for any store
    assert result["enabled"] is True and result["rendered_by"] == "littlepress"
    assert result["text"] == REPLY and "error" not in result
    assert result["artifact"]["revision"] == sent.revision
    assert result["turn_id"].startswith("answer_") and len(result["turn_id"]) == len("answer_") + 12
    assert result["surface_id"].startswith(result["turn_id"] + ".a")
    assert (
        result["message_id"]
        == next(item for item in items if not isinstance(item, dict)).invocation_id
    )
    assert frames[0]["event"] == "snapshot"
    assert {frame["event"] for frame in frames} <= {"snapshot", "update"}
    assert {(frame["turn_id"], frame["surface_id"]) for frame in frames} == {
        (result["turn_id"], result["surface_id"])
    }
    # Every ADK event is passed on, unchanged.
    assert any(not isinstance(item, dict) and item.partial for item in items)


def test_the_callback_does_nothing_outside_stream_answer() -> None:
    model = ScriptedLlm(script=[streamed("Hello.")])
    compiler = FakeCompiler()

    async def plain() -> None:
        runner = Runner(
            agent=agent(model, compiler), app_name="demo", session_service=InMemorySessionService()
        )
        await runner.session_service.create_session(
            app_name="demo", user_id="u1", session_id="s1", state={"user_name": "Ada"}
        )
        async for _event in runner.run_async(
            user_id="u1",
            session_id="s1",
            new_message=types.Content(role="user", parts=[types.Part(text="Hi")]),
        ):
            pass

    asyncio.run(plain())
    assert [unprompted(prompt) for prompt in model.instructions] == [True]
    assert compiler.guide_reads == 0 and compiler.sent == []


def test_thoughts_are_left_out_of_the_answer() -> None:
    model = ScriptedLlm(
        script=[
            [
                text("I should answer briefly.", partial=True, thought=True),
                text("Plan A.", partial=True),
                LlmResponse(
                    content=types.Content(
                        role="model",
                        parts=[
                            types.Part(text="I should answer briefly.", thought=True),
                            types.Part(text="Plan A."),
                        ],
                    )
                ),
            ]
        ]
    )
    compiler = FakeCompiler()
    turn, _items, _frames = asyncio.run(run_turn(agent(model, compiler), compiler))
    assert turn.result["text"] == "Plan A."
    assert all("briefly" not in request.answer for request in compiler.sent)


def test_text_before_a_tool_call_and_the_answer_are_separate_paragraphs() -> None:
    model = ScriptedLlm(
        script=[
            [
                text("Let me check ", partial=True),
                text("your plan.", partial=True),
                with_call("Let me check your plan.", "get_plan"),
            ],
            streamed("Your plan is ", "**45**."),
        ]
    )
    compiler = FakeCompiler()
    turn, items, _frames = asyncio.run(run_turn(agent(model, compiler), compiler))
    assert turn.result["text"] == "Let me check your plan.\n\nYour plan is **45**."
    assert compiler.sent[-1].answer == turn.result["text"]
    # Both model calls of the turn were told about LP-MDX.
    assert len(model.instructions) == 2 and all(
        GUIDE.strip() in prompt for prompt in model.instructions
    )
    # The tool call and its result reach the Host as ADK events.
    assert any(not isinstance(item, dict) and item.get_function_responses() for item in items)


def test_a_response_whose_text_already_streamed_is_not_added_twice() -> None:
    model = ScriptedLlm(script=[streamed("One, ", "two, ", "three.")])
    compiler = FakeCompiler()
    turn, _items, _frames = asyncio.run(run_turn(agent(model, compiler), compiler))
    assert turn.result["text"] == "One, two, three."


def test_a_response_with_no_fragments_is_added_whole() -> None:
    # The first model call streams; the second sends its text only once, whole.
    model = ScriptedLlm(
        script=[
            [text("Checking.", partial=True), with_call("Checking.", "get_plan")],
            [text("Your plan is B.")],
        ]
    )
    compiler = FakeCompiler()
    turn, _items, _frames = asyncio.run(run_turn(agent(model, compiler), compiler))
    assert turn.result["text"] == "Checking.\n\nYour plan is B."


def test_frames_reach_the_host_while_a_tool_runs() -> None:
    async def slow_lookup() -> dict[str, Any]:
        """Looks the plan up slowly."""
        await asyncio.sleep(0.3)
        return {"plan": "B"}

    model = ScriptedLlm(
        script=[
            [text("Let me check.", partial=True), with_call("Let me check.", "slow_lookup")],
            streamed("Plan B."),
        ]
    )
    compiler = FakeCompiler(delay=0.1)  # the first compile ends while the tool runs
    root = LlmAgent(
        name="support",
        model=model,
        instruction="You help {user_name}.",
        tools=[slow_lookup],
        before_model_callback=answer_callback(compiler),
    )
    _turn, items, _frames = asyncio.run(run_turn(root, compiler))
    called = next(
        i
        for i, item in enumerate(items)
        if not isinstance(item, dict) and item.get_function_calls()
    )
    answered = next(
        i
        for i, item in enumerate(items)
        if not isinstance(item, dict) and item.get_function_responses()
    )
    assert any(isinstance(item, dict) for item in items[called:answered])


def test_turns_running_at_once_keep_their_own_switch() -> None:
    model = ScriptedLlm(script=[streamed("One."), streamed("Two.")])
    compiler = FakeCompiler()
    root = agent(model, compiler)

    async def both() -> tuple[Any, Any]:
        (on, _, _), (off, _, _) = await asyncio.gather(
            run_turn(root, compiler), run_turn(root, compiler, enabled=False)
        )
        return on.result, off.result

    on, off = asyncio.run(both())
    assert on["rendered_by"] == "littlepress" and off["rendered_by"] == "host"
    assert sorted(unprompted(prompt) for prompt in model.instructions) == [False, True]


def test_text_of_an_agent_without_the_callback_is_left_out() -> None:
    helper_model = ScriptedLlm(script=[streamed("Internal notes from the helper.")])
    helper = LlmAgent(name="helper", model=helper_model, instruction="Help.")
    model = ScriptedLlm(
        script=[
            [call("transfer_to_agent", agent_name="helper")],
        ]
    )
    compiler = FakeCompiler()
    root = LlmAgent(
        name="support",
        model=model,
        instruction="You help {user_name}.",
        sub_agents=[helper],
        before_model_callback=answer_callback(compiler),
    )
    turn, items, _frames = asyncio.run(run_turn(root, compiler))
    assert any(not isinstance(item, dict) and item.author == "helper" for item in items)
    assert "Internal notes" not in turn.result["text"]
    assert all("Internal notes" not in request.answer for request in compiler.sent)
    assert GUIDE.strip() not in helper_model.instructions[0]


def test_off_the_events_pass_through_and_the_turn_ends_host_rendered() -> None:
    model = ScriptedLlm(script=[streamed("Plan A ", "is cheaper.")])
    compiler = FakeCompiler()
    turn, items, frames = asyncio.run(
        run_turn(agent(model, compiler), compiler, enabled=False, actions=ACTIONS)
    )
    assert [unprompted(prompt) for prompt in model.instructions] == [True]
    assert compiler.sent == [] and compiler.guide_reads == 0
    result = turn.result
    assert result["enabled"] is False and result["rendered_by"] == "host"
    assert result["text"] == "Plan A is cheaper." and "error" not in result
    assert frames == [
        {
            "type": ANSWER_FRAME,
            "event": "host_rendered",
            "turn_id": result["turn_id"],
            "surface_id": result["surface_id"],
            "text": "Plan A is cheaper.",
        }
    ]
    assert items[-1] == frames[-1]


def test_a_compile_failure_keeps_the_text_for_the_host() -> None:
    model = ScriptedLlm(script=[streamed("Plan A ", "is cheaper.")])
    compiler = FakeCompiler(fail_when_done=True)
    turn, items, frames = asyncio.run(run_turn(agent(model, compiler), compiler))
    result = turn.result
    assert result["rendered_by"] == "host" and result["enabled"] is True
    assert result["error"]["code"] == "compile_failed" and "artifact" not in result
    assert result["text"] == "Plan A is cheaper."
    assert items[-1] == frames[-1] and frames[-1]["event"] == "host_rendered"
    assert frames[-1]["text"] == "Plan A is cheaper."


def test_when_the_guide_cannot_be_read_the_turn_is_not_prompted() -> None:
    model = ScriptedLlm(script=[streamed("Plan A.")])
    compiler = FakeCompiler(guide=None)
    turn, _items, frames = asyncio.run(run_turn(agent(model, compiler), compiler))
    assert [unprompted(prompt) for prompt in model.instructions] == [True]
    assert compiler.sent == []
    result = turn.result
    assert result["rendered_by"] == "host" and result["error"]["code"] == "guide_unavailable"
    assert [frame["event"] for frame in frames] == ["host_rendered"]


def test_a_given_guide_is_used_and_the_compiler_is_not_asked() -> None:
    model = ScriptedLlm(script=[streamed("Plan A.")])
    compiler = FakeCompiler()
    asyncio.run(run_turn(agent(model, compiler), compiler, guide="# My own guide\n"))
    assert "# My own guide" in model.instructions[0] and compiler.guide_reads == 0


def test_the_guide_is_read_once_and_kept() -> None:
    model = ScriptedLlm(script=[streamed("One."), streamed("Two.")])
    compiler = FakeCompiler()
    root = agent(model, compiler)

    async def two_turns() -> None:
        await run_turn(root, compiler)
        await run_turn(root, compiler)

    asyncio.run(two_turns())
    assert compiler.guide_reads == 1


def test_a_snapshot_carries_the_script_blocks_program() -> None:
    reply = 'A counter.\n\n<script-block fallback="A counter.">count()</script-block>\n'
    model = ScriptedLlm(script=[streamed(reply)])
    compiler = FakeCompiler()
    turn, _items, frames = asyncio.run(run_turn(agent(model, compiler), compiler))
    with_scripts = [
        frame
        for frame in frames
        if frame["event"] == "snapshot" and frame["artifact"].get("scripts")
    ]
    assert with_scripts, [frame["event"] for frame in frames]
    assert turn.result["artifact"]["scripts"][0]["asset_key"].startswith("answer-script-")


def test_a_model_failure_is_raised_and_there_is_no_result() -> None:
    model = ScriptedLlm(script=[streamed("Plan A.")], fail_on_call=0)
    compiler = FakeCompiler()

    async def failing() -> AnswerRun:
        sessions = InMemorySessionService()
        await sessions.create_session(
            app_name="demo", user_id="u1", session_id="s1", state={"user_name": "Ada"}
        )
        runner = Runner(agent=agent(model, compiler), app_name="demo", session_service=sessions)
        turn = stream_answer(
            runner.run_async(
                user_id="u1",
                session_id="s1",
                new_message=types.Content(role="user", parts=[types.Part(text="Hi")]),
            ),
            compiler,
            locale="en-US",
        )
        with pytest.raises(ConnectionError, match="the model went away"):
            async for _item in turn:
                pass
        return turn

    turn = asyncio.run(failing())
    with pytest.raises(RuntimeError, match="has not ended"):
        _ = turn.result


def correct_the_date(callback_context: Any, llm_response: LlmResponse) -> LlmResponse | None:
    """A Host's after_model_callback that rewrites the whole response once it is complete."""
    if llm_response.partial:
        return None
    parts = (llm_response.content.parts if llm_response.content else None) or []
    if not any(part.text and "Thursday" in part.text for part in parts):
        return None
    return LlmResponse(
        content=types.Content(role="model", parts=[types.Part(text="Corrected date: Friday.")])
    )


@pytest.mark.parametrize("enabled", [True, False])
def test_the_answer_follows_a_response_an_after_model_callback_replaced(enabled: bool) -> None:
    model = ScriptedLlm(
        script=[
            [text("Let me check.", partial=True), with_call("Let me check.", "get_plan")],
            streamed("Estimated date: ", "Thursday."),
        ]
    )
    compiler = FakeCompiler()
    root = agent(model, compiler, after_model_callback=correct_the_date)
    turn, items, frames = asyncio.run(run_turn(root, compiler, enabled=enabled))
    final = [
        item
        for item in items
        if not isinstance(item, dict) and item.is_final_response() and item.content
    ][-1]
    assert final.content is not None and final.content.parts
    assert final.content.parts[0].text == "Corrected date: Friday."
    result = turn.result
    assert result["text"] == "Let me check.\n\nCorrected date: Friday."
    if not enabled:
        assert frames[-1]["text"] == result["text"]
        return
    assert compiler.sent[-1].done and compiler.sent[-1].answer == result["text"]
    assert result["rendered_by"] == "littlepress"
    # The provisional surface is replaced by a new one under the same turn_id.
    surfaces = list(dict.fromkeys(frame["surface_id"] for frame in frames))
    assert len(surfaces) == 2 and surfaces[-1] == result["surface_id"]
    assert {frame["turn_id"] for frame in frames} == {result["turn_id"]}
    first_of_new = next(frame for frame in frames if frame["surface_id"] == surfaces[-1])
    assert first_of_new["event"] == "snapshot"


def test_an_unchanged_response_keeps_one_surface() -> None:
    model = ScriptedLlm(script=[streamed("Estimated date: ", "Thursday.")])
    compiler = FakeCompiler()
    root = agent(model, compiler, after_model_callback=lambda *_: None)
    turn, _items, frames = asyncio.run(run_turn(root, compiler))
    assert turn.result["text"] == "Estimated date: Thursday."
    assert {frame["surface_id"] for frame in frames} == {turn.result["surface_id"]}


def test_closing_while_a_read_waits_ends_the_read() -> None:
    compiler = FakeCompiler()

    async def waiting() -> None:
        started = asyncio.Event()
        never = asyncio.Event()

        async def events() -> AsyncGenerator[Any, None]:
            started.set()
            await never.wait()
            yield None

        turn = stream_answer(events(), compiler, locale="en-US")
        reader = asyncio.create_task(anext(turn))
        await started.wait()
        await turn.aclose()
        with pytest.raises(StopAsyncIteration):
            await reader
        with pytest.raises(StopAsyncIteration):
            await anext(turn)

    asyncio.run(waiting())


def test_closing_early_stops_the_run() -> None:
    model = ScriptedLlm(script=[streamed(*(f"word{n} " for n in range(50)))])
    compiler = FakeCompiler()

    async def early() -> int:
        sessions = InMemorySessionService()
        await sessions.create_session(
            app_name="demo", user_id="u1", session_id="s1", state={"user_name": "Ada"}
        )
        runner = Runner(agent=agent(model, compiler), app_name="demo", session_service=sessions)
        turn = stream_answer(
            runner.run_async(
                user_id="u1",
                session_id="s1",
                new_message=types.Content(role="user", parts=[types.Part(text="Hi")]),
                run_config=RunConfig(streaming_mode=StreamingMode.SSE),
            ),
            compiler,
            locale="en-US",
            min_interval=0,
        )
        seen = 0
        async for _item in turn:
            seen += 1
            if seen == 3:
                break
        await turn.aclose()
        with pytest.raises(StopAsyncIteration):
            await turn.__anext__()
        return len(compiler.sent)

    sent = asyncio.run(early())
    assert sent < 50


def test_the_switch_and_values_are_checked_when_the_turn_is_made() -> None:
    compiler = FakeCompiler()

    async def empty() -> AsyncGenerator[Any, None]:
        if False:
            yield None

    with pytest.raises(ValueError, match="surface_id_prefix"):
        stream_answer(empty(), compiler, locale="en-US", surface_id_prefix="x" * 136)
    with pytest.raises(ValueError, match="exports"):
        stream_answer(empty(), compiler, locale="en-US", exports=["/sales"])
    with pytest.raises(TypeError, match="get_authoring_guide"):
        answer_callback(object())  # type: ignore[arg-type]


def test_the_core_package_does_not_need_google_adk() -> None:
    probe = (
        "import sys, littlepress_integrations, littlepress_integrations.answers; "
        "print(any(m.startswith(('google.adk', 'google.genai')) for m in sys.modules))"
    )
    output = subprocess.run(
        [sys.executable, "-c", probe], capture_output=True, text=True, check=True
    )
    assert output.stdout.strip() == "False"
