"""Widget request validation and card recovery through LangGraph checkpoints."""

from __future__ import annotations

import asyncio
from copy import deepcopy
import json
from types import SimpleNamespace
from typing import Any

import pytest
from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.errors import NodeCancelledError
from pydantic import ValidationError
from littlepress_foundation.contracts import GenerateRequest

from littlepress_integrations import HostActionError, HostBridge
from littlepress_integrations.langchain import (
    _conversation,
    _held_locks,
    _server_card,
    pending_card,
    resume_with_action,
    wait_for_action,
    widget_node,
)
from test_langchain import (
    ACTIONS,
    RENDER_TARGET,
    FakeWidgets,
    FollowUpState,
    follow_up_graph,
    follow_up_messages,
)


@pytest.mark.parametrize(
    ("question", "data", "code", "path"),
    [
        ("Show it", {}, "missing_material", ""),
        ("Show it", [], "missing_material", ""),
        ("PRIVATE-QUESTION-" * 300, {"secret": "PRIVATE-DATA"}, "invalid_value", "/question"),
        ("   ", {"secret": "PRIVATE-DATA"}, "missing_question", "/question"),
        ("", {"secret": "PRIVATE-DATA"}, "invalid_value", "/question"),
    ],
)
def test_local_invalid_request_returns_safe_failed_card(
    question: str, data: Any, code: str, path: str
) -> None:
    widgets = FakeWidgets()
    builder = StateGraph(FollowUpState)
    builder.add_node(
        "card",
        widget_node(
            widgets,
            question=question,
            data=data,
            actions=ACTIONS,
            render_target=RENDER_TARGET,
            locale="en",
        ),
    )
    builder.add_edge(START, "card")
    builder.add_edge("card", END)
    result = asyncio.run(builder.compile().ainvoke({"messages": []}))
    card = result["card"]
    assert card["status"] == "failed" and card["retryable"] is False
    assert card["error"]["code"] == "validation"
    assert card["error"]["details"][0]["code"] == code
    assert card["error"]["details"][0]["path"] == path
    if question.startswith("PRIVATE-QUESTION"):
        assert "1000 characters" in card["error"]["details"][0]["message"]
    if question == "":
        assert "at least 1 characters" in card["error"]["details"][0]["message"]
    assert "PRIVATE-" not in json.dumps(card)
    assert "input_value" not in json.dumps(card)
    assert not widgets.requests


@pytest.mark.parametrize("local_validation", [False, True])
def test_application_material_callback_failure_is_not_swallowed(local_validation: bool) -> None:
    def broken(state: Any) -> Any:
        if local_validation:
            GenerateRequest.model_validate({"question": "callback-private-value"})
        raise RuntimeError("application callback failed")

    node = widget_node(
        FakeWidgets(),
        question="Show it",
        data=broken,
        actions=ACTIONS,
        render_target=RENDER_TARGET,
        locale="en",
    )
    with pytest.raises(ValidationError if local_validation else RuntimeError):
        asyncio.run(node({}, {}))


def _parent(*children: Any, checkpointer: Any = None) -> Any:
    builder = StateGraph(FollowUpState)
    for index, child in enumerate(children):
        name = f"child{index}"
        builder.add_node(name, child)
        builder.add_edge(START, name)
        builder.add_edge(name, END)
    return builder.compile(checkpointer=checkpointer or InMemorySaver())


def test_subgraph_recovers_the_card_declaration_and_resumes_exact_interrupt() -> None:
    async def scenario() -> None:
        widgets = FakeWidgets()
        graph = _parent(follow_up_graph(widgets))
        config = {"configurable": {"thread_id": "review-subgraph"}}
        await graph.ainvoke({"messages": follow_up_messages()}, config)
        snapshot = await graph.aget_state(config, subgraphs=True)
        assert "card" not in snapshot.values
        card = pending_card(snapshot)
        assert card is not None and card["actions"] == ACTIONS and "request" not in card
        assert set(snapshot.interrupts[0].value["card"]) == {"status", "artifact"}
        result = await resume_with_action(
            graph,
            config,
            host=HostBridge(),
            surface_id="surface.card",
            action_name="campaign.budget.raise",
            payload={"campaign_id": "c-autumn"},
        )
        assert result["done"] == ["acted:c-autumn"]
        assert result["action"]["request_id"] == card["artifact"]["request_id"]
        assert len(widgets.requests) == 1
        assert not (await graph.aget_state(config, subgraphs=True)).interrupts

    asyncio.run(scenario())


def test_parallel_subgraphs_do_not_send_a_tap_to_another_run() -> None:
    async def scenario() -> None:
        left, right = FakeWidgets(), FakeWidgets()
        graph = _parent(follow_up_graph(left), follow_up_graph(right))
        config = {"configurable": {"thread_id": "review-parallel"}}
        await graph.ainvoke({"messages": follow_up_messages()}, config)
        before = await graph.aget_state(config, subgraphs=True)
        assert len(before.interrupts) == 2
        assert left.requests[0].request_id != right.requests[0].request_id
        with pytest.raises(HostActionError, match="cards are waiting"):
            await resume_with_action(
                graph,
                config,
                host=HostBridge(),
                surface_id="surface.card",
                action_name="campaign.budget.raise",
                payload={"campaign_id": "c-autumn"},
            )
        assert (await graph.aget_state(config, subgraphs=True)).interrupts == before.interrupts
        assert len(left.requests) == len(right.requests) == 1

    asyncio.run(scenario())


def test_server_card_correlation_selects_latest_revision_without_crossing_runs() -> None:
    def card(run: str, revision: int, declared: str = "one") -> Any:
        return {
            "status": "ready",
            "request_id": "req",
            "catalog": {"id": "catalog", "version": declared},
            "actions": {"allowed": [], "required": []},
            "artifact": {
                "request_id": "req",
                "run_id": run,
                "surface_id": "same-shape",
                "revision": revision,
            },
        }

    stale, newest, other = card("original", 0), card("original", 2), card("another", 9)
    snapshot = SimpleNamespace(
        values={"card": other},
        tasks=[
            SimpleNamespace(state=SimpleNamespace(values={"old": stale, "new": newest}, tasks=[]))
        ],
    )
    assert _server_card(snapshot, stale) is newest
    snapshot.values["ambiguous"] = card("original", 2, "another-declaration")
    assert _server_card(snapshot, stale) is None


def test_a_card_updated_while_paused_reparks_wait_before_tap_and_keeps_its_actions() -> None:
    async def scenario() -> None:
        widgets = FakeWidgets()
        graph = follow_up_graph(widgets)
        config = {"configurable": {"thread_id": "updated-while-paused"}}
        await graph.ainvoke({"messages": follow_up_messages()}, config)
        original = pending_card(await graph.aget_state(config))
        assert original is not None
        updated = deepcopy(original)
        updated["artifact"]["revision"] = 1
        await graph.aupdate_state(config, {"card": updated}, as_node="card")
        checkpoint = await graph.aget_state(config)
        assert checkpoint.next == ("wait",) and not checkpoint.interrupts
        with pytest.raises(HostActionError, match="has not paused again"):
            await resume_with_action(
                graph,
                config,
                host=HostBridge(),
                surface_id="surface.card",
                action_name="campaign.budget.raise",
                payload={"campaign_id": "c-autumn"},
            )
        assert len(widgets.requests) == 1
        await graph.ainvoke(None, config)
        paused = pending_card(await graph.aget_state(config))
        assert paused is not None and paused["artifact"]["revision"] == 1
        result = await resume_with_action(
            graph,
            config,
            host=HostBridge(),
            surface_id="surface.card",
            action_name="campaign.budget.raise",
            payload={"campaign_id": "c-autumn"},
        )
        assert result["done"] == ["acted:c-autumn"]
        assert result["action"]["payload"] == {"campaign_id": "c-autumn"}
        assert result["action"]["revision"] == 1
        assert result["card"]["actions"] == original["actions"]
        assert len(widgets.requests) == 1

    asyncio.run(scenario())


@pytest.mark.parametrize("material", [{}, []])
@pytest.mark.parametrize("source", ["artifact", "content"])
def test_empty_latest_tool_material_returns_safe_failed_card(material: Any, source: str) -> None:
    widgets = FakeWidgets()
    graph = follow_up_graph(widgets)
    messages = follow_up_messages()
    tool = messages[-1]
    tool.content = json.dumps(material)
    tool.artifact = material if source == "artifact" else None
    result = asyncio.run(
        graph.ainvoke(
            {"messages": messages},
            {"configurable": {"thread_id": f"empty-{source}-{type(material).__name__}"}},
        )
    )
    card = result["card"]
    assert card["status"] == "failed" and card["retryable"] is False
    assert card["error"]["code"] == "validation"
    assert card["error"]["details"][0]["code"] == "missing_material"
    assert card["error"]["details"][0]["path"] == ""
    assert "request" not in card and "request_id" not in card
    assert result["done"] == ["no-action"]
    assert not widgets.requests


def test_a_subgraph_card_updated_while_paused_is_not_tapped_through_a_stale_interrupt() -> None:
    async def scenario() -> None:
        widgets = FakeWidgets()
        graph = _parent(follow_up_graph(widgets))
        config = {"configurable": {"thread_id": "nested-card-updated"}}
        await graph.ainvoke({"messages": follow_up_messages()}, config)
        snapshot = await graph.aget_state(config, subgraphs=True)
        original = pending_card(snapshot)
        assert original is not None
        checkpoint = snapshot.tasks[0].state
        replacement = deepcopy(original)
        replacement["artifact"]["revision"] = 1
        # The parent routes this checkpoint namespace to its registered subgraph.
        await graph.aupdate_state(checkpoint.config, {"card": replacement}, as_node="card")
        updated = await graph.aget_state(config, subgraphs=True)
        # The parent can still hold the earlier interrupt display until it runs again.
        assert updated.interrupts[0].value["card"]["artifact"]["revision"] == 0
        latest = pending_card(updated)
        assert latest is not None and latest["artifact"]["revision"] == 1
        # Resuming that stale interrupt would re-pause the child and drop the tap silently.
        with pytest.raises(HostActionError, match="has not paused again"):
            await resume_with_action(
                graph,
                config,
                host=HostBridge(),
                surface_id="surface.card",
                action_name="campaign.budget.raise",
                payload={"campaign_id": "c-autumn"},
            )
        await graph.ainvoke(None, config)
        parked = await graph.aget_state(config, subgraphs=True)
        assert len(parked.interrupts) == 1
        assert parked.interrupts[0].value["card"]["artifact"]["revision"] == 1
        result = await resume_with_action(
            graph,
            config,
            host=HostBridge(),
            surface_id="surface.card",
            action_name="campaign.budget.raise",
            payload={"campaign_id": "c-autumn"},
        )
        assert result["done"] == ["acted:c-autumn"]
        assert result["action"]["revision"] == 1
        assert result["action"]["payload"] == {"campaign_id": "c-autumn"}
        assert result["card"]["actions"] == original["actions"]
        assert len(widgets.requests) == 1
        assert not (await graph.aget_state(config, subgraphs=True)).interrupts

    asyncio.run(scenario())


@pytest.mark.parametrize("cancelled", [False, True])
def test_a_previous_card_starts_a_new_turn_after_a_later_node_error_or_cancellation(
    cancelled: bool,
) -> None:
    import httpx
    from langchain_core.messages import HumanMessage

    class LaterFailure(FakeWidgets):
        failure = False

        def generate(self, request: GenerateRequest) -> Any:
            if self.failure:
                if cancelled:
                    raise asyncio.CancelledError("cancelled")
                raise httpx.ConnectError("Cloud unavailable")
            return super().generate(request)

    async def scenario() -> None:
        widgets = LaterFailure()
        graph = follow_up_graph(widgets)
        config = {"configurable": {"thread_id": f"failed-later-{cancelled}"}}
        await graph.ainvoke({"messages": follow_up_messages()}, config)
        await resume_with_action(
            graph,
            config,
            host=HostBridge(),
            surface_id="surface.card",
            action_name="campaign.budget.raise",
            payload={"campaign_id": "c-autumn"},
        )
        widgets.failure = True
        messages = follow_up_messages()
        messages[0] = HumanMessage(content="A second question")
        with pytest.raises(NodeCancelledError if cancelled else httpx.ConnectError):
            await graph.ainvoke({"messages": messages}, config)
        snapshot = await graph.aget_state(config)
        assert snapshot.next and not snapshot.interrupts
        assert snapshot.tasks and all(task.error for task in snapshot.tasks)
        result = await resume_with_action(
            graph,
            config,
            host=HostBridge(),
            surface_id="surface.card",
            action_name="campaign.budget.raise",
            payload={"campaign_id": "c-autumn"},
        )
        assert result["done"] == ["acted:c-autumn", "late:campaign.budget.raise"]
        assert len(widgets.requests) == 1

    asyncio.run(scenario())


@pytest.mark.parametrize(
    ("kind", "reason"), [("unknown", "cannot inspect"), ("mixed", "has not paused again")]
)
def test_pending_work_without_a_known_error_still_refuses_a_late_tap(
    kind: str, reason: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def scenario() -> None:
        graph = follow_up_graph(FakeWidgets())
        config = {"configurable": {"thread_id": f"pending-{kind}"}}
        await graph.ainvoke({"messages": follow_up_messages()}, config)
        original = await graph.aget_state(config)
        tasks = (
            ()
            if kind == "unknown"
            else (original.tasks[0]._replace(error="A failed task"), original.tasks[0])
        )
        snapshot = original._replace(interrupts=(), tasks=tasks)

        async def read(*args: Any, **kwargs: Any) -> Any:
            return snapshot

        monkeypatch.setattr(graph, "aget_state", read)
        with pytest.raises(HostActionError, match=reason):
            await resume_with_action(
                graph,
                config,
                host=HostBridge(),
                surface_id="surface.card",
                action_name="campaign.budget.raise",
                payload={"campaign_id": "c-autumn"},
            )

    asyncio.run(scenario())


@pytest.mark.parametrize("initial_pause,nested", [(False, False), (True, False), (False, True)])
@pytest.mark.parametrize("wrapped", [False, True])
def test_real_task_cancellation_allows_an_earlier_card_but_busy_generation_refuses(
    initial_pause: bool, nested: bool, wrapped: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    from langchain_core.messages import HumanMessage
    from langchain_core.runnables import RunnableLambda
    import test_langchain

    class Blocked(FakeWidgets):
        def __init__(self) -> None:
            super().__init__()
            self.block = False
            self.entered = asyncio.Event()

        def generate(self, request: GenerateRequest) -> Any:
            if not self.block:
                return super().generate(request)

            async def stream() -> Any:
                self.entered.set()
                await asyncio.Event().wait()
                if False:
                    yield None

            return stream()

    if wrapped:
        factory = test_langchain.widget_node

        def wrap(*args: Any, **kwargs: Any) -> Any:
            return RunnableLambda(factory(*args, **kwargs)).with_config(tags=["customer-wrapper"])

        monkeypatch.setattr(test_langchain, "widget_node", wrap)

    async def scenario() -> None:
        widgets = Blocked()
        graph = follow_up_graph(widgets)
        if nested:
            graph = _parent(graph)
        config = {"configurable": {"thread_id": f"cancel-busy-{initial_pause}-{nested}-{wrapped}"}}
        await graph.ainvoke({"messages": follow_up_messages()}, config)
        if not initial_pause:
            await resume_with_action(
                graph,
                config,
                host=HostBridge(),
                surface_id="surface.card",
                action_name="campaign.budget.raise",
                payload={"campaign_id": "c-autumn"},
            )
        widgets.block = True
        messages = follow_up_messages()
        messages[0] = HumanMessage(content="A later question")
        invocation = asyncio.create_task(graph.ainvoke({"messages": messages}, config))
        await widgets.entered.wait()
        during = await graph.aget_state(config)
        assert not during.interrupts and all(task.error is None for task in during.tasks)
        with pytest.raises(HostActionError, match="still running"):
            await resume_with_action(
                graph,
                config,
                host=HostBridge(),
                surface_id="surface.card",
                action_name="campaign.budget.raise",
                payload={"campaign_id": "c-autumn"},
            )
        assert not invocation.done()
        invocation.cancel()
        with pytest.raises(asyncio.CancelledError):
            await invocation
        cancelled = await graph.aget_state(config, subgraphs=True)
        producer = cancelled.tasks[0].state if nested else cancelled
        assert producer.next == ("card",) and all(task.error is None for task in producer.tasks)
        result = await resume_with_action(
            graph,
            config,
            host=HostBridge(),
            surface_id="surface.card",
            action_name="campaign.budget.raise",
            payload={"campaign_id": "c-autumn"},
        )
        expected = [] if initial_pause else ["acted:c-autumn"]
        assert result["done"] == [*expected, "late:campaign.budget.raise"]
        assert len(widgets.requests) == 1

    asyncio.run(scenario())


def test_successful_card_generation_with_a_scheduled_wait_does_not_start_a_new_turn() -> None:
    async def scenario() -> None:
        graph = follow_up_graph(FakeWidgets())
        config = {"configurable": {"thread_id": "generated-awaiting-wait"}}
        await graph.ainvoke({"messages": follow_up_messages()}, config, interrupt_after=["card"])
        snapshot = await graph.aget_state(config)
        assert snapshot.next == ("wait",) and not snapshot.interrupts
        assert snapshot.metadata["source"] == "loop"
        with pytest.raises(HostActionError, match="has not paused again"):
            await resume_with_action(
                graph,
                config,
                host=HostBridge(),
                surface_id="surface.card",
                action_name="campaign.budget.raise",
                payload={"campaign_id": "c-autumn"},
            )

    asyncio.run(scenario())


async def _tap(graph: Any, config: Any) -> Any:
    return await resume_with_action(
        graph,
        config,
        host=HostBridge(),
        surface_id="surface.card",
        action_name="campaign.budget.raise",
        payload={"campaign_id": "c-autumn"},
    )


def _later_question() -> list[Any]:
    from langchain_core.messages import HumanMessage

    messages = follow_up_messages()
    messages[0] = HumanMessage(content="A later question")
    return messages


class _Hanging(FakeWidgets):
    """Answers normally until ``hang`` is set, then never answers, like a slow model."""

    def __init__(self) -> None:
        super().__init__()
        self.hang = False
        self.entered = asyncio.Event()

    def generate(self, request: GenerateRequest) -> Any:
        if not self.hang:
            return super().generate(request)
        self.requests.append(request)

        async def stream() -> Any:
            self.entered.set()
            await asyncio.Event().wait()
            if False:
                yield None

        return stream()


@pytest.mark.parametrize(("paused_first", "nested"), [(False, False), (True, False), (False, True)])
def test_a_generation_stopped_in_one_process_lets_another_process_start_a_new_turn(
    paused_first: bool, nested: bool
) -> None:
    """A restart, a second worker or a serverless call has a new graph object and none of
    the first process's memory; the checkpoint alone decides."""
    saver = InMemorySaver()

    def process(widgets: Any) -> Any:
        graph = follow_up_graph(widgets, checkpointer=saver)
        return _parent(graph, checkpointer=saver) if nested else graph

    async def scenario() -> None:
        config = {"configurable": {"thread_id": f"two-processes-{paused_first}-{nested}"}}
        widgets = _Hanging()
        first = process(widgets)
        await first.ainvoke({"messages": follow_up_messages()}, config)
        if not paused_first:
            await _tap(first, config)
        widgets.hang = True
        call = asyncio.create_task(first.ainvoke({"messages": _later_question()}, config))
        await widgets.entered.wait()
        call.cancel()
        with pytest.raises(asyncio.CancelledError):
            await call

        second = process(FakeWidgets())
        stopped = await second.aget_state(config, subgraphs=True)
        producer = stopped.tasks[0].state if nested else stopped
        assert producer.next == ("card",) and not stopped.interrupts
        assert all(task.error is None for task in producer.tasks)
        result = await _tap(second, config)
        expected = [] if paused_first else ["acted:c-autumn"]
        assert result["done"] == [*expected, "late:campaign.budget.raise"]

    asyncio.run(scenario())


def _fetch_then_card(
    widgets: Any, fetch: Any = None, *, card: Any = None, **compile_options: Any
) -> Any:
    """START -> fetch -> card -> wait -> act, with late taps routed to their own node.
    ``card`` replaces the default ``widget_node`` with your own node."""
    from langchain_core.messages import HumanMessage

    def route(state: FollowUpState) -> str:
        last = state["messages"][-1]
        tapped = isinstance(last, HumanMessage) and "littlepress_action" in last.additional_kwargs
        return "late_tap" if tapped else "fetch"

    async def no_fetch(state: FollowUpState) -> dict[str, Any]:
        return {}

    builder = StateGraph(FollowUpState)
    builder.add_node("fetch", fetch or no_fetch)
    builder.add_node(
        "card",
        card
        or widget_node(
            widgets,
            question="Which campaign?",
            data={"campaign_id": "c-autumn"},
            actions=ACTIONS,
            render_target=RENDER_TARGET,
            locale="en",
        ),
    )
    builder.add_node("wait", wait_for_action())
    builder.add_node("act", lambda state: {"done": [*state.get("done", []), "acted"]})
    builder.add_node("late_tap", lambda state: {"done": [*state.get("done", []), "late"]})
    builder.add_conditional_edges(START, route, {"fetch": "fetch", "late_tap": "late_tap"})
    builder.add_edge("fetch", "card")
    builder.add_edge("card", "wait")
    builder.add_edge("wait", "act")
    builder.add_edge("act", END)
    builder.add_edge("late_tap", END)
    return builder.compile(checkpointer=InMemorySaver(), **compile_options)


@pytest.mark.parametrize(
    ("compiled", "per_call", "stop_fetch", "refusal"),
    [
        ({"interrupt_before": ["card"]}, {}, False, "compiled with breakpoints"),
        ({"interrupt_after": ["fetch"]}, {}, False, "compiled with breakpoints"),
        ({"interrupt_after": ["card"]}, {}, False, "has not paused again"),
        ({}, {"interrupt_after": ["card"]}, False, "has not paused again"),
        ({}, {}, True, "Node fetch is scheduled and has not finished"),
        # Not saved in the checkpoint: it looks like a stopped generation (documented limit).
        ({}, {"interrupt_before": ["card"]}, False, None),
    ],
)
def test_breakpoints_and_unfinished_nodes_keep_the_conversation_from_a_new_turn(
    compiled: dict[str, Any], per_call: dict[str, Any], stop_fetch: bool, refusal: str | None
) -> None:
    entered = asyncio.Event()
    hang = False

    async def fetch(state: FollowUpState) -> dict[str, Any]:
        if hang:
            entered.set()
            await asyncio.Event().wait()
        return {}

    async def scenario() -> None:
        nonlocal hang
        widgets = FakeWidgets()
        graph = _fetch_then_card(widgets, fetch, **compiled)
        config = {"configurable": {"thread_id": "breakpoints"}}
        await graph.ainvoke({"messages": follow_up_messages()}, config)
        while not (await graph.aget_state(config)).interrupts:
            await graph.ainvoke(None, config)  # past the compiled breakpoints of turn one
        assert (await _tap(graph, config))["done"] == ["acted"]
        if stop_fetch:
            hang = True
            call = asyncio.create_task(graph.ainvoke({"messages": _later_question()}, config))
            await entered.wait()
            call.cancel()
            with pytest.raises(asyncio.CancelledError):
                await call
        else:
            await graph.ainvoke({"messages": _later_question()}, config, **per_call)
        paused = await graph.aget_state(config)
        assert paused.next and not paused.interrupts
        assert all(task.error is None for task in paused.tasks)
        if refusal is None:
            assert (await _tap(graph, config))["done"] == ["acted", "late"]
            return
        with pytest.raises(HostActionError, match=refusal):
            await _tap(graph, config)
        assert (await graph.aget_state(config)).next == paused.next, "the pause is kept"

    asyncio.run(scenario())


def test_a_subgraph_stopped_at_a_node_that_is_not_a_widget_node_refuses_a_tap() -> None:
    entered = asyncio.Event()
    hang = False

    async def fetch(state: FollowUpState) -> dict[str, Any]:
        if hang:
            entered.set()
            await asyncio.Event().wait()
        return {}

    async def scenario() -> None:
        nonlocal hang
        graph = _parent(_fetch_then_card(FakeWidgets(), fetch))
        config = {"configurable": {"thread_id": "nested-fetch"}}
        await graph.ainvoke({"messages": follow_up_messages()}, config)
        await _tap(graph, config)
        hang = True
        call = asyncio.create_task(graph.ainvoke({"messages": _later_question()}, config))
        await entered.wait()
        call.cancel()
        with pytest.raises(asyncio.CancelledError):
            await call
        with pytest.raises(HostActionError, match="Node fetch is scheduled"):
            await _tap(graph, config)

    asyncio.run(scenario())


@pytest.mark.parametrize("paused", [True, False])
def test_a_card_stored_in_the_earlier_shape_is_refused_with_a_clear_reason(paused: bool) -> None:
    """Pre-release: no migration, but a card that still holds the whole request must not crash."""

    async def scenario() -> None:
        widgets = FakeWidgets()
        graph = follow_up_graph(widgets)
        config = {"configurable": {"thread_id": f"earlier-shape-{paused}"}}
        await graph.ainvoke({"messages": follow_up_messages()}, config)
        card = pending_card(await graph.aget_state(config))
        assert card is not None
        earlier = {
            "status": "ready",
            "request": widgets.requests[0].model_dump(mode="json"),
            "artifact": card["artifact"],
        }
        if paused:
            await graph.aupdate_state(config, {"card": earlier}, as_node="card")
            await graph.ainvoke(None, config)
            assert (await graph.aget_state(config)).interrupts
        else:
            await _tap(graph, config)
            await graph.aupdate_state(config, {"card": earlier}, as_node="act")
        with pytest.raises(HostActionError, match="no stored action declaration"):
            await _tap(graph, config)

    asyncio.run(scenario())


class _NamedSurfaces(FakeWidgets):
    """Gives each request its own surface, as Cloud does."""

    def generate(self, request: GenerateRequest) -> Any:
        events = super().generate(request)
        surface = "surface." + request.request_id.split(".")[1][:8]

        async def renamed() -> Any:
            async for event in events:
                if event.artifact is not None:
                    shaped = event.model_dump(mode="json")
                    shaped["artifact"]["surface_id"] = surface
                    shaped["artifact"]["messages"][0]["createSurface"]["surfaceId"] = surface
                    event = type(event).model_validate(shaped)
                yield event

        return renamed()


def test_two_paused_cards_have_no_single_pending_card() -> None:
    from test_langchain import TwoCardState

    async def scenario() -> None:
        builder = StateGraph(TwoCardState)
        for name in ("a", "b"):
            builder.add_node(
                f"card_{name}",
                widget_node(
                    _NamedSurfaces(),
                    question="Raise the budget",
                    data={"campaign_id": "c-autumn"},
                    actions=ACTIONS,
                    render_target=RENDER_TARGET,
                    locale="en",
                    key=f"card_{name}",
                ),
            )
            builder.add_node(
                f"wait_{name}", wait_for_action(key=f"card_{name}", action_key=f"action_{name}")
            )
            builder.add_edge(START, f"card_{name}")
            builder.add_edge(f"card_{name}", f"wait_{name}")
            builder.add_edge(f"wait_{name}", END)
        graph = builder.compile(checkpointer=InMemorySaver())
        config = {"configurable": {"thread_id": "two-paused"}}
        await graph.ainvoke({"messages": follow_up_messages()}, config)
        snapshot = await graph.aget_state(config, subgraphs=True)
        first, second = snapshot.values["card_a"], snapshot.values["card_b"]
        assert first["artifact"]["surface_id"] != second["artifact"]["surface_id"]
        with pytest.raises(ValueError, match="2 cards are paused"):
            pending_card(snapshot)

    asyncio.run(scenario())


@pytest.mark.parametrize("wrapper", ["plain", "module-level", "functools.wraps"])
def test_a_wrapped_card_node_after_a_stopped_generation(wrapper: str) -> None:
    """A plain wrapper hides widget_node's mark: taps stay refused, and the refusal says how
    to fix it. ``functools.wraps`` keeps the mark, so the tap starts a new turn."""
    import functools
    import types

    widgets = _Hanging()
    produce = widget_node(
        widgets,
        question="Which campaign?",
        actions=ACTIONS,
        render_target=RENDER_TARGET,
        locale="en",
        tools={"get_campaign"},
    )

    # LangGraph passes the config only to a parameter annotated RunnableConfig.
    async def plain(state: Any, config: RunnableConfig) -> Any:
        return await produce(state, config)

    @functools.wraps(produce)
    async def wrapped(state: Any, config: RunnableConfig) -> Any:
        return await produce(state, config)

    async def via_module(state: Any, config: RunnableConfig) -> Any:
        return await CARD(state, config)  # type: ignore[name-defined]  # noqa: F821

    # The same wrapper, reaching the widget_node function through a module-level name.
    module_level = types.FunctionType(
        via_module.__code__, {**via_module.__globals__, "CARD": produce}, "via_module"
    )
    module_level.__annotations__ = via_module.__annotations__
    node = {"plain": plain, "module-level": module_level, "functools.wraps": wrapped}[wrapper]

    async def scenario() -> None:
        graph = _fetch_then_card(None, card=node)
        config = {"configurable": {"thread_id": f"wrapped-{wrapper}"}}
        await graph.ainvoke({"messages": follow_up_messages()}, config)
        assert (await _tap(graph, config))["done"] == ["acted"]
        widgets.hang = True
        call = asyncio.create_task(graph.ainvoke({"messages": _later_question()}, config))
        await widgets.entered.wait()
        call.cancel()
        with pytest.raises(asyncio.CancelledError):
            await call
        if wrapper == "functools.wraps":
            assert (await _tap(graph, config))["done"] == ["acted", "late"]
            return
        with pytest.raises(HostActionError, match="functools.wraps"):
            await _tap(graph, config)

    asyncio.run(scenario())


def test_stopped_generations_on_two_threads_each_start_a_new_turn_and_direct_cancel_propagates() -> (
    None
):
    from langchain_core.messages import HumanMessage

    class Blocked(FakeWidgets):
        def __init__(self) -> None:
            super().__init__()
            self.block = False
            self.entered: asyncio.Queue[None] = asyncio.Queue()

        def generate(self, request: GenerateRequest) -> Any:
            if not self.block:
                return super().generate(request)

            async def stream() -> Any:
                self.entered.put_nowait(None)
                await asyncio.Event().wait()
                if False:
                    yield None

            return stream()

    async def scenario() -> None:
        widgets = Blocked()
        graph = follow_up_graph(widgets)
        configs = [
            {"configurable": {"thread_id": thread}} for thread in ("cancel-one", "cancel-two")
        ]
        for config in configs:
            await graph.ainvoke({"messages": follow_up_messages()}, config)
        widgets.block = True
        for config in configs:
            messages = follow_up_messages()
            messages[0] = HumanMessage(content="Later question")
            task = asyncio.create_task(graph.ainvoke({"messages": messages}, config))
            await widgets.entered.get()
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
            assert task.cancelled()
        for config in configs:
            result = await resume_with_action(
                graph,
                config,
                host=HostBridge(),
                surface_id="surface.card",
                action_name="campaign.budget.raise",
                payload={"campaign_id": "c-autumn"},
            )
            assert result["done"] == ["late:campaign.budget.raise"]
        assert len(widgets.requests) == 2

        direct = widget_node(
            widgets,
            question="Which campaign?",
            data={"campaign_id": "c-autumn"},
            actions=ACTIONS,
            render_target=RENDER_TARGET,
            locale="en",
        )
        task = asyncio.create_task(direct({}, {}))
        await widgets.entered.get()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert task.cancelled()

    asyncio.run(scenario())


@pytest.mark.parametrize(
    "dispatch", ["direct", "gather", "create_task", "fire_and_forget", "sync_node", "to_thread"]
)
def test_a_tap_from_inside_the_run_it_started_is_refused_not_deadlocked(dispatch: str) -> None:
    """Copied node contexts refuse same-conversation taps while the outer tap still runs,
    including background tasks that the node does not await."""
    seen: list[str] = []
    holder: dict[str, Any] = {}
    entered = asyncio.Event()
    release = asyncio.Event()

    async def tap(state: FollowUpState, config: RunnableConfig) -> None:
        card = state["card"]
        call = resume_with_action(
            holder["graph"],
            config,
            host=HostBridge(),
            surface_id=card["artifact"]["surface_id"],
            action_name="campaign.budget.raise",
            payload={"campaign_id": "c-autumn"},
        )
        try:
            await asyncio.wait_for(call, timeout=2)
            seen.append("returned")
        except asyncio.TimeoutError:
            seen.append("hung")
        except HostActionError as refused:
            seen.append(f"refused: {refused}")

    def from_thread(state: FollowUpState, config: RunnableConfig) -> dict[str, Any]:
        # LangGraph's sync-node executor and to_thread both copy the node context.
        future = asyncio.run_coroutine_threadsafe(tap(state, config), holder["loop"])
        try:
            future.result(timeout=3)
        finally:
            future.cancel()
        return {"done": ["acted"]}

    async def act(state: FollowUpState, config: RunnableConfig) -> dict[str, Any]:
        if dispatch == "gather":
            await asyncio.gather(tap(state, config), tap(state, config))
        elif dispatch == "create_task":
            await asyncio.create_task(tap(state, config))
        elif dispatch == "fire_and_forget":
            holder["background"] = asyncio.create_task(tap(state, config))
            entered.set()
            await release.wait()
        elif dispatch == "to_thread":
            return await asyncio.to_thread(from_thread, state, config)
        else:
            await tap(state, config)
        return {"done": ["acted"]}

    builder = StateGraph(FollowUpState)
    builder.add_node(
        "card",
        widget_node(
            FakeWidgets(),
            question="Which campaign?",
            data={"campaign_id": "c-autumn"},
            actions=ACTIONS,
            render_target=RENDER_TARGET,
            locale="en",
        ),
    )
    builder.add_node("wait", wait_for_action())
    builder.add_node("act", from_thread if dispatch == "sync_node" else act)
    builder.add_edge(START, "card")
    builder.add_edge("card", "wait")
    builder.add_edge("wait", "act")
    builder.add_edge("act", END)
    graph = builder.compile(checkpointer=InMemorySaver())
    holder["graph"] = graph
    config = {"configurable": {"thread_id": f"nested-tap-{dispatch}"}}

    async def scenario() -> None:
        holder["loop"] = asyncio.get_running_loop()
        await graph.ainvoke({"messages": follow_up_messages()}, config)
        if dispatch == "fire_and_forget":
            outer = asyncio.create_task(_tap(graph, config))
            try:
                await asyncio.wait_for(entered.wait(), timeout=2)
                await asyncio.wait_for(holder["background"], timeout=3)
                assert not outer.done(), "the background tap finishes before the outer tap returns"
            finally:
                release.set()
                result = await asyncio.wait_for(outer, timeout=3)
        else:
            result = await _tap(graph, config)
        assert result["done"] == ["acted"]

    asyncio.run(scenario())
    assert len(seen) == (2 if dispatch == "gather" else 1), seen
    assert all(
        "refused: resume_with_action cannot be called from inside the graph run" in s for s in seen
    ), seen


def test_a_background_tap_can_run_after_the_parent_tap_returns() -> None:
    """A task created by a graph node copies its ContextVar values. Once the parent tap
    returns, that copied context must no longer look like it holds the conversation lock."""
    from langchain_core.messages import HumanMessage

    released = asyncio.Event()
    holder: dict[str, Any] = {}

    def route_turn(state: FollowUpState) -> str:
        last = state["messages"][-1]
        if isinstance(last, HumanMessage) and "littlepress_action" in last.additional_kwargs:
            return "late_tap"
        return "card"

    async def later() -> Any:
        await released.wait()
        return await _tap(holder["graph"], holder["config"])

    async def act(state: FollowUpState) -> dict[str, Any]:
        holder["background"] = asyncio.create_task(later())
        return {"done": ["acted"]}

    def late_tap(state: FollowUpState) -> dict[str, Any]:
        return {"done": [*state.get("done", []), "late"]}

    builder = StateGraph(FollowUpState)
    builder.add_node(
        "card",
        widget_node(
            FakeWidgets(),
            question="Which campaign?",
            data={"campaign_id": "c-autumn"},
            actions=ACTIONS,
            render_target=RENDER_TARGET,
            locale="en",
        ),
    )
    builder.add_node("wait", wait_for_action())
    builder.add_node("act", act)
    builder.add_node("late_tap", late_tap)
    builder.add_conditional_edges(START, route_turn, {"card": "card", "late_tap": "late_tap"})
    builder.add_edge("card", "wait")
    builder.add_edge("wait", "act")
    builder.add_edge("act", END)
    builder.add_edge("late_tap", END)
    graph = builder.compile(checkpointer=InMemorySaver())
    holder["graph"] = graph
    config = {"configurable": {"thread_id": "background-tap"}}
    holder["config"] = config

    async def scenario() -> None:
        await graph.ainvoke({"messages": follow_up_messages()}, config)
        assert (await _tap(graph, config))["done"] == ["acted"]
        released.set()
        result = await asyncio.wait_for(holder["background"], timeout=2)
        assert result["done"] == ["acted", "late"]

    asyncio.run(scenario())


@pytest.mark.parametrize("exit_kind", ["error", "cancel"])
def test_a_copied_conversation_context_is_released_after_failure(exit_kind: str) -> None:
    graph = object()
    config = {"configurable": {"thread_id": f"release-after-{exit_kind}"}}

    async def scenario() -> None:
        released = asyncio.Event()
        entered = asyncio.Event()
        holder: dict[str, asyncio.Task[bool]] = {}

        async def later() -> bool:
            await released.wait()
            async with _conversation(graph, config):
                return True

        async def parent() -> None:
            async with _conversation(graph, config):
                holder["background"] = asyncio.create_task(later())
                entered.set()
                if exit_kind == "error":
                    raise RuntimeError("failed graph call")
                await asyncio.Event().wait()

        if exit_kind == "error":
            with pytest.raises(RuntimeError, match="failed graph call"):
                await parent()
        else:
            task = asyncio.create_task(parent())
            await entered.wait()
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        released.set()
        assert await asyncio.wait_for(holder["background"], timeout=2)

    asyncio.run(scenario())


def test_a_held_conversation_does_not_block_a_different_key() -> None:
    graph = object()

    async def scenario() -> None:
        async with _conversation(graph, {"configurable": {"thread_id": "first"}}):
            async with _conversation(graph, {"configurable": {"thread_id": "second"}}):
                pass

    asyncio.run(scenario())


def test_background_task_handoffs_do_not_accumulate_inactive_holders() -> None:
    graph = object()
    config = {"configurable": {"thread_id": "background-handoffs"}}

    async def scenario() -> list[int]:
        lengths: list[int] = []

        async def handoff(round_: int) -> None:
            released = asyncio.Event()

            async def next_round() -> None:
                await released.wait()
                await handoff(round_ + 1)

            next_task: asyncio.Task[None] | None = None
            async with _conversation(graph, config):
                lengths.append(len(_held_locks.get()))
                if round_ < 200:
                    next_task = asyncio.create_task(next_round())
            released.set()
            if next_task is not None:
                await next_task

        await handoff(0)
        return lengths

    assert asyncio.run(scenario()) == [1] * 201
