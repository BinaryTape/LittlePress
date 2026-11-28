"""``answer_node``: the Host's own chat model writes the answer; a per-turn switch decides
whether LittlePress draws it. A fake chat model and a fake compiler: no network."""

from __future__ import annotations

import asyncio
import base64
from collections.abc import AsyncIterator
import json
import re
from typing import Annotated, Any, TypedDict

import pytest
from langchain_core.callbacks import AsyncCallbackManagerForLLMRun, CallbackManagerForLLMRun
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import (
    AIMessage,
    AIMessageChunk,
    AnyMessage,
    BaseMessage,
    HumanMessage,
    SystemMessage,
)
from langchain_core.outputs import ChatGeneration, ChatGenerationChunk, ChatResult
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.graph.message import add_messages
from langgraph.types import RetryPolicy
from pydantic import Field

from littlepress_foundation.contracts import AnswerCompileRequest, SurfaceArtifact
from littlepress_integrations.langchain import (
    ANSWER_FRAME,
    MAX_ANSWER_PREFIX_LENGTH,
    HOST_TAG,
    LPMDX_TAG,
    AnswerTurn,
    answer_node,
)

from test_answers import _with_script_block, answer

GUIDE = "# Writing the answer in LP-MDX\n\nUse tags.\n"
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


class FakeChat(BaseChatModel):
    """Streams each reply a few characters at a time and records every prompt it gets."""

    replies: list[str]
    prompts: list[list[BaseMessage]] = Field(default_factory=list)
    fail_after: int | None = None
    step: int = 4

    @property
    def _llm_type(self) -> str:
        return "fake-chat"

    def _reply(self, messages: list[BaseMessage]) -> str:
        self.prompts.append(list(messages))
        return self.replies[(len(self.prompts) - 1) % len(self.replies)]

    def _generate(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: CallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> ChatResult:
        text = self._reply(messages)
        return ChatResult(generations=[ChatGeneration(message=AIMessage(content=text))])

    async def _astream(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: AsyncCallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> AsyncIterator[ChatGenerationChunk]:
        text = self._reply(messages)
        for at in range(0, len(text), self.step):
            if self.fail_after is not None and at >= self.fail_after:
                raise ConnectionError("the model went away")
            piece = text[at : at + self.step]
            if run_manager is not None:
                await run_manager.on_llm_new_token(piece)
            yield ChatGenerationChunk(message=AIMessageChunk(content=piece))
            await asyncio.sleep(0)


class FakeCompiler:
    """Compiles to one text block (and a script block when the text has one)."""

    def __init__(self, *, fail_when_done: bool = False, guide: str | None = GUIDE) -> None:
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
        await asyncio.sleep(0)
        if request.done and self.fail_when_done:
            raise ConnectionError("compile service unavailable")
        state = "done" if request.done else "streaming"
        text = request.answer.split("<script-block")[0]
        artifact = answer(request.revision, text, state, surface=request.surface_id)
        if "</script-block>" in request.answer:
            artifact = _with_script_block(artifact, PROGRAM)
        return artifact


class ChatState(TypedDict, total=False):
    messages: Annotated[list[AnyMessage], add_messages]
    answer: AnswerTurn
    lpmdx: bool
    downloads: list[str]


def graph(
    model: FakeChat, compiler: FakeCompiler, *, checkpointer: Any = None, **options: Any
) -> Any:
    builder = StateGraph(ChatState)
    builder.add_node(
        "answer",
        answer_node(model, compiler, locale="en-US", min_interval=0, **options),
        retry_policy=RetryPolicy(max_attempts=2, initial_interval=0.01, jitter=False),
    )
    builder.add_edge(START, "answer")
    builder.add_edge("answer", END)
    return builder.compile(checkpointer=checkpointer)


async def run(
    app: Any, values: dict[str, Any], config: dict[str, Any] | None = None
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    frames: list[dict[str, Any]] = []
    final: dict[str, Any] = {}
    async for mode, chunk in app.astream(values, config, stream_mode=["custom", "values"]):
        if mode == "custom":
            frames.append(chunk)
        else:
            final = chunk
    return final, frames


def question(text: str = "Which plan?") -> dict[str, Any]:
    return {"messages": [HumanMessage(content=text)]}


REPLY = 'Plan A is cheaper.\n\n<button action="choose_plan" payload=\'{"plan": "A"}\'>Choose A</button>\n'


def test_on_the_model_gets_the_guide_and_the_hosts_section_and_littlepress_draws_the_answer() -> (
    None
):
    model = FakeChat(replies=[REPLY])
    compiler = FakeCompiler()
    app = graph(
        model,
        compiler,
        instructions="Be brief.",
        actions=ACTIONS,
        data=DATA,
    )
    final, frames = asyncio.run(run(app, question()))

    system, user = model.prompts[0]
    assert isinstance(system, SystemMessage) and isinstance(user, HumanMessage)
    prompt = str(system.content)
    assert prompt.startswith(GUIDE.rstrip()) and "## From the Host" in prompt
    assert "Be brief." in prompt and "`choose_plan` {plan: string}" in prompt
    assert "`/data/sales`: list of 1 × {month: string, revenue: number}" in prompt
    assert "120" not in prompt  # the shape of the data, never its values

    sent = compiler.sent[-1]
    assert sent.done and sent.format == "lp-mdx" and sent.answer == REPLY
    assert [action.name for action in sent.actions or []] == ["choose_plan"]
    assert sent.data == DATA and {request.surface_id for request in compiler.sent} == {
        sent.surface_id
    }

    turn = final["answer"]
    assert turn["enabled"] is True and turn["rendered_by"] == "littlepress"
    assert turn["text"] == REPLY and "error" not in turn
    assert turn["surface_id"] == sent.surface_id
    assert re.fullmatch(rf"{turn['turn_id']}\.a01[0-9a-f]{{8}}", turn["surface_id"])
    assert turn["message_id"] == turn["turn_id"]
    assert turn["artifact"]["messages"][0]["createSurface"]["dataModel"]["runtimeState"] == {
        "answerState": "done"
    }
    message = final["messages"][-1]
    assert isinstance(message, AIMessage) and message.content == REPLY
    assert message.id == turn["turn_id"]
    assert message.additional_kwargs["littlepress_answer"] == {
        "turn_id": turn["turn_id"],
        "surface_id": turn["surface_id"],
        "enabled": True,
        "rendered_by": "littlepress",
    }
    assert frames[0]["type"] == ANSWER_FRAME and frames[0]["event"] == "snapshot"
    assert all(frame["surface_id"] == turn["surface_id"] for frame in frames)
    assert not any(frame["event"] == "host_rendered" for frame in frames)


def test_the_answer_streams_as_a_snapshot_then_updates_that_end_on_the_final_artifact() -> None:
    model = FakeChat(replies=["One two three four five six seven eight nine ten."], step=3)
    compiler = FakeCompiler()
    final, frames = asyncio.run(run(graph(model, compiler, guide=GUIDE), question()))

    assert len(compiler.sent) > 2, "the answer was compiled as it grew"
    assert [frame["event"] for frame in frames][0] == "snapshot"
    assert {frame["event"] for frame in frames[1:]} == {"update"}
    revisions = [
        frame["artifact"]["revision"]
        if frame["event"] == "snapshot"
        else frame["update"]["revision"]
        for frame in frames
    ]
    assert revisions == sorted(revisions) and len(set(revisions)) == len(revisions)
    assert revisions[-1] == final["answer"]["artifact"]["revision"]
    assert compiler.guide_reads == 0  # the guide was passed in


def test_off_the_model_gets_the_conversation_as_it_is_and_the_host_shows_the_text() -> None:
    model = FakeChat(replies=["Plan A is cheaper."])
    compiler = FakeCompiler()
    own = SystemMessage(content="You are a helpful assistant.")
    final, frames = asyncio.run(
        run(
            graph(model, compiler, enabled=False, actions=ACTIONS, data=DATA),
            {"messages": [own, HumanMessage(content="Which plan?")]},
        )
    )
    assert [message.content for message in model.prompts[0]] == [
        "You are a helpful assistant.",
        "Which plan?",
    ]
    assert compiler.sent == [] and compiler.guide_reads == 0
    turn = final["answer"]
    assert turn["enabled"] is False and turn["rendered_by"] == "host"
    assert turn["text"] == "Plan A is cheaper." and "artifact" not in turn and "error" not in turn
    assert frames == [
        {
            "type": ANSWER_FRAME,
            "event": "host_rendered",
            "turn_id": turn["turn_id"],
            "surface_id": turn["surface_id"],
            "text": "Plan A is cheaper.",
        }
    ]


def test_exports_reach_the_prompt_and_every_compile_of_the_turn_that_offers_them() -> None:
    model = FakeChat(replies=["Here are the points."], step=5)
    compiler = FakeCompiler()
    app = graph(
        model,
        compiler,
        data={"points": [{"x": 1}], "table": {"rows": []}},
        exports=lambda state: state.get("downloads"),
        checkpointer=InMemorySaver(),
    )
    config = {"configurable": {"thread_id": "chat-exports"}}

    async def two_turns() -> None:
        await run(app, {**question(), "downloads": ["/data/table/rows", "/data/points"]}, config)
        await run(app, {**question("And now?"), "downloads": []}, config)

    asyncio.run(two_turns())
    first, second = (str(prompt[0].content) for prompt in model.prompts)
    assert first.endswith(
        "Data you may offer for download (with <download>):\n"
        "- `/data/points`\n- `/data/table/rows`\n"
    )
    assert "download" not in second
    by_turn: dict[str, list[AnswerCompileRequest]] = {}
    for request in compiler.sent:
        by_turn.setdefault(request.surface_id, []).append(request)
    offered, plain = by_turn.values()
    assert len(offered) > 1 and all(
        request.exports == ["/data/table/rows", "/data/points"] for request in offered
    )
    assert all(request.exports is None for request in plain)


def test_an_export_path_the_compile_would_refuse_fails_the_turn_before_the_model_runs() -> None:
    model = FakeChat(replies=["Unused."])
    compiler = FakeCompiler()
    with pytest.raises(ValueError, match="exports"):
        asyncio.run(run(graph(model, compiler, guide=GUIDE, exports=["/data/"]), question()))
    assert model.prompts == [] and compiler.sent == []
    # Off, the exports are not read at all.
    asyncio.run(run(graph(model, compiler, enabled=False, exports=["/data/"]), question()))
    assert compiler.sent == []


def test_a_system_message_of_the_hosts_own_stays_first_and_the_section_follows_it() -> None:
    model = FakeChat(replies=["Hi."])
    own = SystemMessage(content="You are a helpful assistant.", id="sys")
    asyncio.run(
        run(
            graph(model, FakeCompiler(), guide=GUIDE),
            {"messages": [own, HumanMessage(content="Hello")]},
        )
    )
    system, user = model.prompts[0]
    assert isinstance(system, SystemMessage) and system.id == "sys"
    assert str(system.content).startswith("You are a helpful assistant.\n\n# Writing the answer")
    assert user.content == "Hello"


def test_the_switch_is_read_once_per_turn_and_each_turn_keeps_the_value_it_used() -> None:
    model = FakeChat(replies=["Turn answer."])
    compiler = FakeCompiler()
    reads: list[bool] = []

    def switch(state: Any) -> bool:
        reads.append(bool(state.get("lpmdx")))
        return reads[-1]

    app = graph(model, compiler, enabled=switch, checkpointer=InMemorySaver())
    config = {"configurable": {"thread_id": "chat-1"}}

    async def three_turns() -> list[dict[str, Any]]:
        turns = []
        for on in (True, False, True):
            final, _frames = await run(app, {**question(), "lpmdx": on}, config)
            turns.append(final["answer"])
        return turns

    turns = asyncio.run(three_turns())
    assert reads == [True, False, True]
    assert [turn["enabled"] for turn in turns] == [True, False, True]
    assert [turn["rendered_by"] for turn in turns] == ["littlepress", "host", "littlepress"]
    # Each turn's prompt followed the same value as its display.
    injected = [isinstance(prompt[0], SystemMessage) for prompt in model.prompts]
    assert injected == [True, False, True]
    assert compiler.guide_reads == 1, "the guide is read on the first turn that is on, then kept"
    state = asyncio.run(app.aget_state(config))
    markers = [
        message.additional_kwargs["littlepress_answer"]["rendered_by"]
        for message in state.values["messages"]
        if isinstance(message, AIMessage)
    ]
    assert markers == ["littlepress", "host", "littlepress"]


def test_a_compile_that_fails_keeps_the_text_and_hands_the_turn_to_the_host() -> None:
    model = FakeChat(replies=[REPLY])
    compiler = FakeCompiler(fail_when_done=True)
    final, frames = asyncio.run(run(graph(model, compiler, actions=ACTIONS), question()))
    turn = final["answer"]
    assert turn["enabled"] is True and turn["rendered_by"] == "host"
    assert turn["text"] == REPLY and "artifact" not in turn
    assert turn["error"]["code"] == "compile_failed"
    assert final["messages"][-1].content == REPLY
    assert frames[-1] == {
        "type": ANSWER_FRAME,
        "event": "host_rendered",
        "turn_id": turn["turn_id"],
        "surface_id": turn["surface_id"],
        "text": REPLY,
    }


def test_a_guide_that_cannot_be_read_turns_the_answer_into_a_plain_one_for_that_turn() -> None:
    model = FakeChat(replies=["Plain."])
    compiler = FakeCompiler(guide=None)
    final, frames = asyncio.run(run(graph(model, compiler), question()))
    assert not isinstance(model.prompts[0][0], SystemMessage), "no guide, so no LP-MDX prompt"
    assert compiler.sent == []
    turn = final["answer"]
    assert turn["enabled"] is True and turn["rendered_by"] == "host"
    assert turn["error"]["code"] == "guide_unavailable"
    assert frames[-1]["event"] == "host_rendered"


def test_script_programs_reach_the_host_with_their_snapshot_and_are_kept_in_the_turn() -> None:
    reply = (
        "Try it:\n\n"
        '<script-block fallback="A counter.">\nfunction App() { return null; }\n</script-block>\n'
    )
    model = FakeChat(replies=[reply], step=8)
    final, frames = asyncio.run(run(graph(model, FakeCompiler(), guide=GUIDE), question()))
    turn = final["answer"]
    scripts = turn["artifact"]["scripts"]
    assert [base64.b64decode(script["content_base64"]) for script in scripts] == [PROGRAM]
    key = scripts[0]["asset_key"]
    bringing = [
        frame
        for frame in frames
        if frame["event"] == "snapshot"
        and key in [script["asset_key"] for script in frame["artifact"].get("scripts", [])]
    ]
    assert bringing, "the program came with a snapshot"
    first = frames.index(bringing[0])
    assert all(
        key not in json.dumps(frame["update"])
        for frame in frames[:first]
        if frame["event"] == "update"
    )


def test_the_turn_is_plain_json_and_survives_a_checkpoint() -> None:
    reply = '<script-block fallback="A counter.">\nfunction App() { return null; }\n</script-block>'
    model = FakeChat(replies=[reply])
    saver = InMemorySaver()
    app = graph(model, FakeCompiler(), guide=GUIDE, checkpointer=saver)
    config = {"configurable": {"thread_id": "chat-json"}}
    final, _frames = asyncio.run(run(app, question(), config))
    turn = final["answer"]
    assert json.loads(json.dumps(turn)) == turn
    saved = asyncio.run(app.aget_state(config)).values["answer"]
    assert saved == turn
    # Typed back as the contract model, as an app would read it from storage.
    assert SurfaceArtifact.model_validate(saved["artifact"]).scripts


def test_a_model_failure_is_raised_for_the_retry_policy_and_the_retry_draws_a_new_surface() -> None:
    model = FakeChat(replies=["A long enough answer to fail halfway."], fail_after=8)
    compiler = FakeCompiler()
    with pytest.raises(ConnectionError):
        asyncio.run(run(graph(model, compiler, guide=GUIDE), question()))
    assert len(model.prompts) == 2, "the RetryPolicy ran the node again"
    surfaces = list(dict.fromkeys(request.surface_id for request in compiler.sent))
    assert len(surfaces) == 2, "each attempt draws on its own surface"
    assert not any(request.done for request in compiler.sent)

    model = FakeChat(replies=["Fails once."], fail_after=4)
    model_ok = FakeChat(replies=["Works."])
    attempts: list[FakeChat] = [model, model_ok]

    class Flaky(FakeChat):
        async def _astream(self, *args: Any, **kwargs: Any) -> AsyncIterator[ChatGenerationChunk]:
            async for chunk in attempts.pop(0)._astream(*args, **kwargs):
                yield chunk

    compiler = FakeCompiler()
    final, frames = asyncio.run(run(graph(Flaky(replies=[""]), compiler, guide=GUIDE), question()))
    assert final["answer"]["text"] == "Works." and final["answer"]["rendered_by"] == "littlepress"
    assert {frame["surface_id"] for frame in frames if frame["event"] == "snapshot"} >= {
        final["answer"]["surface_id"]
    }


def test_a_retry_keeps_the_turns_switch_and_turn_id_even_when_the_switch_flips() -> None:
    reads: list[bool] = []

    def flipping(state: Any) -> bool:
        reads.append(not reads[-1] if reads else True)  # on, then off, then on …
        return reads[-1]

    first = FakeChat(replies=["A long enough answer to fail halfway."], fail_after=12)
    second = FakeChat(replies=[REPLY])
    attempts = [first, second]

    class Flaky(FakeChat):
        async def _astream(self, *args: Any, **kwargs: Any) -> AsyncIterator[ChatGenerationChunk]:
            async for chunk in attempts.pop(0)._astream(*args, **kwargs):
                yield chunk

    compiler = FakeCompiler()
    final, frames = asyncio.run(
        run(graph(Flaky(replies=[""]), compiler, guide=GUIDE, enabled=flipping), question())
    )

    assert reads == [True], "the switch is read once, by the turn's first attempt"
    # Both attempts got the guide, as the first read said.
    assert isinstance(first.prompts[0][0], SystemMessage)
    assert isinstance(second.prompts[0][0], SystemMessage)
    turn = final["answer"]
    assert turn["enabled"] is True and turn["rendered_by"] == "littlepress"
    assert re.fullmatch(rf"{turn['turn_id']}\.a02[0-9a-f]{{8}}", turn["surface_id"])
    # Both attempts drew in the same place: one turn_id, one surface per attempt.
    assert {frame["turn_id"] for frame in frames} == {turn["turn_id"]}
    surfaces = list(dict.fromkeys(frame["surface_id"] for frame in frames))
    assert [surface[:-8] for surface in surfaces] == [
        f"{turn['turn_id']}.a01",
        f"{turn['turn_id']}.a02",
    ]
    assert not any(frame["event"] == "host_rendered" for frame in frames)
    assert final["messages"][-1].id == turn["turn_id"]

    # The next turn reads the switch again, and gets a new turn_id.
    app = graph(FakeChat(replies=["Next."]), FakeCompiler(), guide=GUIDE, enabled=flipping)
    following, _frames = asyncio.run(run(app, question()))
    assert reads == [True, False] and following["answer"]["enabled"] is False
    assert following["answer"]["turn_id"] != turn["turn_id"]


def test_the_longest_prefix_still_compiles_on_every_attempt_and_a_longer_one_is_refused() -> None:
    prefix = "p" * MAX_ANSWER_PREFIX_LENGTH
    attempts = [
        FakeChat(replies=["An answer that fails halfway."], fail_after=8),
        FakeChat(replies=[REPLY]),
    ]

    class Flaky(FakeChat):
        async def _astream(self, *args: Any, **kwargs: Any) -> AsyncIterator[ChatGenerationChunk]:
            async for chunk in attempts.pop(0)._astream(*args, **kwargs):
                yield chunk

    compiler = FakeCompiler()
    app = graph(Flaky(replies=[""]), compiler, guide=GUIDE, surface_id_prefix=prefix)
    final, frames = asyncio.run(run(app, question()))
    turn = final["answer"]
    # Each compile request passed the contract (an id of at most 160), so nothing degraded.
    assert turn["rendered_by"] == "littlepress" and "error" not in turn
    surfaces = list(dict.fromkeys(request.surface_id for request in compiler.sent))
    assert len(surfaces) == 2 and all(len(surface) == 160 for surface in surfaces)
    assert compiler.sent[-1].done and len(compiler.sent[-1].request_id) <= 160
    assert {frame["surface_id"] for frame in frames} == set(surfaces)

    for refused in ("p" * (MAX_ANSWER_PREFIX_LENGTH + 1), "", "-answer", "answer/x"):
        with pytest.raises(ValueError, match="surface_id_prefix"):
            answer_node(
                FakeChat(replies=["x"]), FakeCompiler(), locale="en", surface_id_prefix=refused
            )


def test_the_model_call_is_tagged_so_a_messages_stream_can_tell_lpmdx_from_plain_text() -> None:
    async def tags(enabled: bool) -> set[str]:
        app = graph(FakeChat(replies=["Hi."]), FakeCompiler(), guide=GUIDE, enabled=enabled)
        found: set[str] = set()
        async for _chunk, metadata in app.astream(question(), stream_mode="messages"):
            found.update(metadata.get("tags", []))
        return found

    assert LPMDX_TAG in asyncio.run(tags(True)) and HOST_TAG not in asyncio.run(tags(True))
    assert HOST_TAG in asyncio.run(tags(False)) and LPMDX_TAG not in asyncio.run(tags(False))


def test_a_node_without_a_guide_needs_a_compiler_that_can_read_one() -> None:
    class CompileOnly:
        async def compile(self, request: AnswerCompileRequest) -> SurfaceArtifact:
            raise AssertionError

    with pytest.raises(TypeError):
        answer_node(FakeChat(replies=["x"]), CompileOnly(), locale="en")
    answer_node(FakeChat(replies=["x"]), CompileOnly(), locale="en", guide=GUIDE)


def test_the_marketing_examples_answer_graph_follows_its_switch_and_keeps_each_turn() -> None:
    import sys
    from pathlib import Path

    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "examples" / "langchain"))
    from marketing import ANSWER_ACTIONS, answer_graph

    compiler = FakeCompiler()
    app = answer_graph(compiler)
    config = {"configurable": {"thread_id": "example"}}

    async def two_turns() -> list[dict[str, Any]]:
        turns = []
        for lpmdx in (True, False):
            values = {
                "messages": [HumanMessage(content="How did the channels do?")],
                "lpmdx": lpmdx,
            }
            final, _frames = await run(app, values, config)
            turns.append(final["answer"])
        return turns

    drawn, plain = asyncio.run(two_turns())
    assert drawn["rendered_by"] == "littlepress"
    sent = compiler.sent[-1]
    assert "<chart" in sent.answer and sent.data is not None and len(sent.data["channels"]) == 4
    assert [action.model_dump(mode="json") for action in sent.actions or []] == ANSWER_ACTIONS
    assert plain["rendered_by"] == "host" and "<" not in plain["text"]
    assert len(compiler.sent) == len(
        [r for r in compiler.sent if r.surface_id == drawn["surface_id"]]
    )
    # The latest checkpoint keeps every turn by its AIMessage id, scripts and all.
    state = asyncio.run(app.aget_state(config)).values
    replies = [m for m in state["messages"] if "littlepress_answer" in m.additional_kwargs]
    assert [state["answers"][m.id] for m in replies] == [drawn, plain]


def test_answer_node_forwards_sources_and_entities_to_prompt_and_compiler() -> None:
    sources = [
        {
            "id": "s1",
            "title": "Q3 Filing",
            "url": "https://sec.example.com/q3",
            "site": "SEC",
            "favicon_url": "https://cdn.example.com/sec.png",
        }
    ]
    entities = [
        {
            "id": "e1",
            "name": "Acme Corp",
            "category": "Company",
            "subtitle": "NYSE: ACME",
            "url": "https://acme.example.com",
        }
    ]
    model = FakeChat(replies=['<entity id="e1"/> grew 18% <cite source="s1"/>.'])
    compiler = FakeCompiler()
    app = graph(
        model,
        compiler,
        guide=GUIDE,
        sources=lambda state: sources,
        entities=entities,
    )
    final, _frames = asyncio.run(run(app, question()))
    assert final["answer"]["rendered_by"] == "littlepress"
    sent = compiler.sent[-1]
    assert sent.sources is not None and [s.id for s in sent.sources] == ["s1"]
    assert sent.entities is not None and [e.id for e in sent.entities] == ["e1"]
    system_prompt = model.prompts[0][0].content
    assert "s1" in system_prompt and "e1" in system_prompt and "Acme Corp" in system_prompt
