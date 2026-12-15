"""The LangChain layer inside real LangGraph graphs, with fake LittlePress clients.

Each test builds the graph a partner would build: a daily report from several tool calls, a
model that calls the report tool, and a follow-up card whose button continues the graph.
The clients are fakes so no network or model is involved; `m3_langchain_integration.py`
runs the same flows against a live service.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
import json
from pathlib import Path
import subprocess
import sys
from typing import Annotated, Any, TypedDict

import httpx
import pytest
from langchain_core.messages import AIMessage, AnyMessage, HumanMessage, ToolMessage
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.graph.message import add_messages
from langgraph.prebuilt import ToolNode
from langgraph.types import RetryPolicy
from langchain_core.tools import tool

from littlepress_contracts.contracts import GenerateRequest, GenerationEvent
from littlepress_integrations import (
    CloudHttpError,
    CloudProtocolError,
    HostActionError,
    HostBridge,
    ReportFailed,
    ReportReady,
)
from littlepress_integrations.langchain import (
    GenerationFailedError,
    WidgetCard,
    is_retryable,
    pending_card,
    report_node,
    report_tool,
    resume_with_action,
    route_report,
    tool_results,
    wait_for_action,
    widget_node,
)

from _helpers import artifact as base_artifact

CATALOG = {"id": "https://littlepress.ai/catalogs/base", "version": "0.1"}
RENDER_TARGET = {
    "protocol": "a2ui",
    "protocol_version": "1.0",
    "catalog": CATALOG,
    "capabilities": [],
}
ACTIONS = {
    "allowed": [
        {
            "name": "campaign.budget.raise",
            "label": "Raise budget",
            "risk": "medium",
            "loading_behavior": "surface",
            "invokes_model": True,
            "payload_schema": {
                "type": "object",
                "properties": {"campaign_id": {"type": "string"}},
                "required": ["campaign_id"],
                "additionalProperties": False,
            },
            "payload_bindings": {"campaign_id": {"source": "data", "path": "/campaign_id"}},
        }
    ],
    "required": ["campaign.budget.raise"],
}


def tool_turn(
    call_id: str, name: str, args: dict[str, Any], result: Any, **message: Any
) -> list[AnyMessage]:
    return [
        AIMessage(content="", tool_calls=[{"id": call_id, "name": name, "args": args}]),
        ToolMessage(
            content=json.dumps(result) if "artifact" not in message else "summary",
            tool_call_id=call_id,
            name=name,
            **message,
        ),
    ]


class FakeReports:
    """Answers with the outcomes it was given, one per call, and keeps every request."""

    def __init__(self, *outcomes: Any) -> None:
        self.outcomes = list(outcomes)
        self.requests: list[dict[str, Any]] = []

    async def generate(self, request: dict[str, Any]) -> Any:
        self.requests.append(request)
        outcome = self.outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome


def ready(request_id: str = "r", issues: list[dict[str, str]] | None = None) -> ReportReady:
    return ReportReady(
        request_id=request_id,
        run_id="run.1",
        report={"title": "Channels yesterday", "issues": issues or []},
        answer="Search brought the most leads.",
    )


# --- tool_results -----------------------------------------------------------------------


def test_tool_results_pairs_each_result_with_its_call() -> None:
    messages: list[AnyMessage] = [
        HumanMessage(content="Daily report please"),
        *tool_turn("c1", "get_channel_metrics", {"date": "2026-10-11"}, {"leads": 340}),
        *tool_turn("c2", "get_channel_metrics", {"date": "2026-10-10"}, {"leads": 300}),
        *tool_turn("c3", "get_campaigns", {}, None, artifact=[{"id": "c-autumn"}]),
        *tool_turn("c4", "get_social", {}, "plain text result"),
        *tool_turn("c5", "broken_tool", {}, "Error: timeout", status="error"),
        *tool_turn("c6", "write_report", {"question": "q"}, "earlier report"),
    ]

    data = tool_results(messages, exclude={"write_report"})

    assert data == [
        {
            "tool": "get_channel_metrics",
            "arguments": {"date": "2026-10-11"},
            "result": {"leads": 340},
        },
        {
            "tool": "get_channel_metrics",
            "arguments": {"date": "2026-10-10"},
            "result": {"leads": 300},
        },
        {"tool": "get_campaigns", "arguments": {}, "result": [{"id": "c-autumn"}]},
        {"tool": "get_social", "arguments": {}, "result": "plain text result"},
    ]


# --- report_node ------------------------------------------------------------------------


class ReportGraphState(TypedDict, total=False):
    messages: Annotated[list[AnyMessage], add_messages]
    report: dict[str, Any]
    delivered: str


def daily_report_graph(reports: Any, *, retry: bool = False) -> Any:
    graph = StateGraph(ReportGraphState)
    graph.add_node(
        "write_report",
        report_node(
            reports,
            question="How did each channel do yesterday?",
            locale="zh-CN",
            instructions=lambda state: "For the marketing lead.",
        ),
        retry_policy=RetryPolicy(retry_on=is_retryable, initial_interval=0.01, jitter=False)
        if retry
        else None,
    )
    graph.add_node("save", lambda state: {"delivered": "saved"})
    graph.add_node("alert", lambda state: {"delivered": "alerted"})
    graph.add_edge(START, "write_report")
    graph.add_conditional_edges(
        "write_report",
        route_report(),
        {"ready": "save", "failed": "alert"},
    )
    for node in ("save", "alert"):
        graph.add_edge(node, END)
    return graph.compile()


def daily_messages() -> list[AnyMessage]:
    return [
        *tool_turn("c1", "get_channel_metrics", {"date": "2026-10-11"}, {"leads": 340}),
        *tool_turn(
            "c2", "get_campaigns", {"date": "2026-10-11"}, {"campaigns": [{"id": "c-autumn"}]}
        ),
    ]


def test_the_report_node_sends_the_tool_results_and_stores_the_report() -> None:
    reports = FakeReports(ready(issues=[{"kind": "conflict", "message": "Totals differ."}]))

    result = asyncio.run(daily_report_graph(reports).ainvoke({"messages": daily_messages()}))

    assert result["delivered"] == "saved"
    stored = result["report"]
    assert stored["status"] == "ready"
    assert stored["answer"] == "Search brought the most leads."
    assert stored["issues"] == [{"kind": "conflict", "message": "Totals differ."}]
    json.dumps(stored)  # plain JSON: any checkpointer and any Web layer can carry it
    (request,) = reports.requests
    assert request["question"] == "How did each channel do yesterday?"
    assert request["locale"] == "zh-CN"
    assert request["instructions"] == "For the marketing lead."
    assert [entry["tool"] for entry in request["data"]] == ["get_channel_metrics", "get_campaigns"]
    assert "answer" not in request and "sources" not in request


def test_a_failure_to_fix_is_stored_and_routed_not_retried() -> None:
    from littlepress_contracts.contracts import GenerationError

    failure = ReportFailed(
        request_id="r",
        run_id="run.1",
        error=GenerationError(code="validation", message="Still failing.", retryable=False),
    )
    reports = FakeReports(failure)
    result = asyncio.run(
        daily_report_graph(reports, retry=True).ainvoke({"messages": daily_messages()})
    )
    assert result["delivered"] == "alerted"
    assert result["report"]["error"]["code"] == "validation"
    assert len(reports.requests) == 1


def test_a_retryable_failure_is_retried_with_a_new_request_id() -> None:
    from littlepress_contracts.contracts import GenerationError

    failure = ReportFailed(
        request_id="r",
        run_id="run.1",
        error=GenerationError(code="provider", message="Upstream 503.", retryable=True),
    )
    reports = FakeReports(failure, ready())

    result = asyncio.run(
        daily_report_graph(reports, retry=True).ainvoke({"messages": daily_messages()})
    )

    assert result["delivered"] == "saved"
    first, second = (request["request_id"] for request in reports.requests)
    assert first != second, "the same request_id would only find the failed run again"


def test_retry_rule_follows_what_littlepress_says() -> None:
    def http_error(status: int, retryable: bool | None) -> CloudHttpError:
        from littlepress_contracts.contracts import GenerationError

        error = (
            None
            if retryable is None
            else GenerationError(code="quota", message="x", retryable=retryable)
        )
        return CloudHttpError(status, "refused", error=error)

    assert is_retryable(GenerationFailedError(None, request_id="r", run_id="run"))
    assert is_retryable(http_error(429, True))
    assert not is_retryable(http_error(422, False))
    assert is_retryable(http_error(503, None)), "a proxy's 503 without a Cloud body"
    assert not is_retryable(
        httpx.ConnectError("refused")
    ), "the client already resent with the same request_id; a new one could pay twice"
    assert not is_retryable(CloudProtocolError("bad stream"))


# --- report_tool ------------------------------------------------------------------------


class ToolGraphState(TypedDict):
    messages: Annotated[list[AnyMessage], add_messages]


def test_the_report_tool_reads_data_from_the_state_not_from_the_model() -> None:
    reports = FakeReports(
        ready(issues=[{"kind": "missing_context", "message": "No spend for Email."}])
    )
    tool = report_tool(reports, locale="en")
    assert set(tool.args) == {"question", "instructions"}, "the model never passes data"
    graph = StateGraph(ToolGraphState)
    graph.add_node("tools", ToolNode([tool]))
    graph.add_edge(START, "tools")
    graph.add_edge("tools", END)
    call = AIMessage(
        content="",
        tool_calls=[{"id": "w1", "name": "write_report", "args": {"question": "Channels?"}}],
    )

    result = asyncio.run(graph.compile().ainvoke({"messages": [*daily_messages(), call]}))

    message = result["messages"][-1]
    assert isinstance(message, ToolMessage)
    assert message.content.startswith("Search brought the most leads.")
    assert "No spend for Email." in message.content
    assert message.artifact["status"] == "ready"
    assert message.artifact["report"]["title"] == "Channels yesterday"
    (request,) = reports.requests
    assert [entry["tool"] for entry in request["data"]] == ["get_channel_metrics", "get_campaigns"]


# --- widget_node, wait_for_action, resume_with_action -----------------------------------


class FakeWidgets:
    """Generates a card for every request, as Cloud would answer it."""

    def __init__(self) -> None:
        self.requests: list[GenerateRequest] = []

    def generate(self, request: GenerateRequest) -> AsyncIterator[GenerationEvent]:
        self.requests.append(request)

        async def events() -> AsyncIterator[GenerationEvent]:
            card = base_artifact().model_dump(mode="json")
            card.update(request_id=request.request_id, run_id="run.card", surface_id="surface.card")
            card["messages"][0]["createSurface"]["surfaceId"] = "surface.card"
            shell = {
                "contract_version": "1.0",
                "request_id": request.request_id,
                "run_id": "run.card",
            }
            yield GenerationEvent.model_validate(
                {**shell, "event": "started", "sequence": 0, "stage": "accepted"}
            )
            yield GenerationEvent.model_validate(
                {
                    **shell,
                    "event": "completed",
                    "sequence": 1,
                    "stage": "completed",
                    "artifact": card,
                }
            )

        return events()


class FollowUpState(TypedDict, total=False):
    messages: Annotated[list[AnyMessage], add_messages]
    card: WidgetCard
    action: dict[str, Any] | None
    done: list[str]


def follow_up_graph(widgets: Any, *, checkpointer: Any = None, **compile_options: Any) -> Any:
    """A chat graph with a card. Pass one ``checkpointer`` to several calls to stand for
    several processes (a restart, a second worker) serving the same conversations."""

    def route_turn(state: FollowUpState) -> str:
        last = state["messages"][-1]
        if isinstance(last, HumanMessage) and "littlepress_action" in last.additional_kwargs:
            return "late_tap"
        return "card"

    def act(state: FollowUpState) -> dict[str, Any]:
        action = state.get("action")
        done = list(state.get("done", []))
        done.append(f"acted:{action['payload']['campaign_id']}" if action else "no-action")
        return {"done": done}

    def late_tap(state: FollowUpState) -> dict[str, Any]:
        tap = state["messages"][-1].additional_kwargs["littlepress_action"]
        return {"done": [*state.get("done", []), f"late:{tap['action_name']}"]}

    graph = StateGraph(FollowUpState)
    graph.add_node(
        "card",
        widget_node(
            widgets,
            question=lambda state: next(
                str(message.content)
                for message in reversed(state["messages"])
                if isinstance(message, HumanMessage)
            ),
            instructions="Show the campaign and let the user raise its budget",
            actions=ACTIONS,
            render_target=RENDER_TARGET,
            locale="en",
            tools={"get_campaign"},
        ),
    )
    graph.add_node("wait", wait_for_action())
    graph.add_node("act", act)
    graph.add_node("late_tap", late_tap)
    graph.add_conditional_edges(START, route_turn, {"card": "card", "late_tap": "late_tap"})
    graph.add_edge("card", "wait")
    graph.add_edge("wait", "act")
    graph.add_edge("act", END)
    graph.add_edge("late_tap", END)
    return graph.compile(checkpointer=checkpointer or InMemorySaver(), **compile_options)


def follow_up_messages() -> list[AnyMessage]:
    return [
        HumanMessage(content="Which campaign should get more budget?"),
        *tool_turn(
            "c9", "get_campaign", {"id": "c-autumn"}, {"campaign_id": "c-autumn", "name": "Autumn"}
        ),
    ]


def test_a_card_pauses_the_graph_and_its_tap_continues_it() -> None:
    widgets = FakeWidgets()
    graph = follow_up_graph(widgets)
    config = {"configurable": {"thread_id": "nas-chat-1"}}
    host = HostBridge()

    async def scenario() -> tuple[Any, Any, Any]:
        await graph.ainvoke({"messages": follow_up_messages()}, config)
        paused = await graph.aget_state(config)
        result = await resume_with_action(
            graph,
            config,
            host=host,
            surface_id="surface.card",
            action_name="campaign.budget.raise",
            payload={"campaign_id": "c-autumn"},
        )
        return paused, result, await graph.aget_state(config)

    paused, result, after = asyncio.run(scenario())

    card = pending_card(paused)
    assert card is not None and card["status"] == "ready"
    assert card["artifact"]["surface_id"] == "surface.card"
    (request,) = widgets.requests
    assert request.question == "Which campaign should get more budget?"
    assert request.instructions == "Show the campaign and let the user raise its budget"
    assert request.data == {"campaign_id": "c-autumn", "name": "Autumn"}
    assert result["done"] == ["acted:c-autumn"]
    assert result["action"]["action_name"] == "campaign.budget.raise"
    assert result["action"]["surface_id"] == "surface.card"
    assert after.interrupts == ()
    assert len(widgets.requests) == 1, "resuming does not generate the card again"


def test_a_tap_that_breaks_the_declaration_never_reaches_the_graph() -> None:
    graph = follow_up_graph(FakeWidgets())
    config = {"configurable": {"thread_id": "nas-chat-2"}}

    async def scenario() -> Any:
        await graph.ainvoke({"messages": follow_up_messages()}, config)
        for name, payload in (
            ("campaign.delete", {"campaign_id": "c-autumn"}),
            ("campaign.budget.raise", {"campaign_id": "c-autumn", "amount": 9999}),
        ):
            with pytest.raises(HostActionError):
                await resume_with_action(
                    graph,
                    config,
                    host=HostBridge(),
                    surface_id="surface.card",
                    action_name=name,
                    payload=payload,
                )
        with pytest.raises(HostActionError, match="something else"):
            await resume_with_action(
                graph,
                config,
                host=HostBridge(),
                surface_id="surface.other",
                action_name="campaign.budget.raise",
                payload={"campaign_id": "c-autumn"},
            )
        return await graph.aget_state(config)

    state = asyncio.run(scenario())
    assert pending_card(state) is not None, "the graph still waits for a valid tap"


def test_a_tap_after_the_flow_ended_starts_a_new_turn() -> None:
    graph = follow_up_graph(FakeWidgets())
    config = {"configurable": {"thread_id": "nas-chat-3"}}
    host = HostBridge()

    async def scenario() -> Any:
        await graph.ainvoke({"messages": follow_up_messages()}, config)
        tap = {
            "host": host,
            "surface_id": "surface.card",
            "action_name": "campaign.budget.raise",
            "payload": {"campaign_id": "c-autumn"},
        }
        await resume_with_action(graph, config, **tap)
        return await resume_with_action(graph, config, **tap)

    result = asyncio.run(scenario())
    assert result["done"] == ["acted:c-autumn", "late:campaign.budget.raise"]


def test_a_tap_on_a_card_this_conversation_never_had_is_refused() -> None:
    graph = follow_up_graph(FakeWidgets())
    config = {"configurable": {"thread_id": "nas-chat-4"}}
    with pytest.raises(HostActionError, match="No card"):
        asyncio.run(
            resume_with_action(
                graph,
                config,
                host=HostBridge(),
                surface_id="surface.card",
                action_name="campaign.budget.raise",
                payload={"campaign_id": "c-autumn"},
            )
        )


def test_a_tool_result_array_can_become_widget_material_without_wrapping() -> None:
    widgets = FakeWidgets()
    graph = follow_up_graph(widgets)
    data = [{"campaign_id": "c-autumn"}]
    messages = [HumanMessage(content="Campaigns?"), *tool_turn("c9", "get_campaign", {}, data)]
    result = asyncio.run(
        graph.ainvoke({"messages": messages}, {"configurable": {"thread_id": "t5"}})
    )
    assert widgets.requests[0].data == data
    assert result["card"]["status"] == "ready"


def test_the_core_package_does_not_need_langchain() -> None:
    probe = (
        "import sys, littlepress_integrations; "
        "print(any(m.startswith(('langchain', 'langgraph')) for m in sys.modules))"
    )
    output = subprocess.run(
        [sys.executable, "-c", probe], capture_output=True, text=True, check=True
    )
    assert output.stdout.strip() == "False"


def test_tool_results_pair_a_reused_call_id_with_its_own_call() -> None:
    messages: list[AnyMessage] = [
        *tool_turn("call_1", "get_channel_metrics", {"date": "2026-10-10"}, {"leads": 300}),
        HumanMessage(content="And the campaigns?"),
        *tool_turn("call_1", "get_campaign", {"id": "c-autumn"}, {"campaign_id": "c-autumn"}),
        ToolMessage(
            content=[{"type": "image_url", "image_url": {"url": "x"}}],
            tool_call_id="lost",
            name="chart",
        ),
    ]
    data = tool_results(messages)
    assert [(entry["tool"], entry["arguments"]) for entry in data] == [
        ("get_channel_metrics", {"date": "2026-10-10"}),
        ("get_campaign", {"id": "c-autumn"}),
        ("chart", {}),
    ]
    assert data[2]["result"] == [{"type": "image_url", "image_url": {"url": "x"}}]
    widgets = FakeWidgets()
    graph = follow_up_graph(widgets)
    asyncio.run(
        graph.ainvoke({"messages": messages[:-1]}, {"configurable": {"thread_id": "reuse"}})
    )
    assert widgets.requests[0].data == {"campaign_id": "c-autumn"}


def _report_tool_graph(reports: Any) -> Any:
    from langgraph.prebuilt import ToolNode as _ToolNode

    @tool(response_format="content_and_artifact")
    def get_channel_metrics(date: str) -> tuple[str, dict[str, Any]]:
        """Channel metrics."""
        return "metrics", {"leads": 340}

    graph = StateGraph(ToolGraphState)
    graph.add_node("tools", _ToolNode([get_channel_metrics, report_tool(reports, locale="en")]))
    graph.add_edge(START, "tools")
    graph.add_edge("tools", END)
    return graph.compile()


def test_the_report_tool_waits_for_data_tools_called_in_the_same_step() -> None:
    reports = FakeReports(ready())
    step = AIMessage(
        content="",
        tool_calls=[
            {"id": "m1", "name": "get_channel_metrics", "args": {"date": "2026-10-11"}},
            {"id": "w1", "name": "write_report", "args": {"question": "Channels?"}},
        ],
    )
    result = asyncio.run(
        _report_tool_graph(reports).ainvoke(
            {"messages": [HumanMessage(content="Report please"), step]}
        )
    )
    answer = next(
        m for m in result["messages"] if isinstance(m, ToolMessage) and m.name == "write_report"
    )
    assert "on its own" in answer.content and answer.artifact is None
    assert reports.requests == [], "LittlePress is not called without the data"


def test_the_report_tool_answers_the_model_instead_of_crashing_the_graph() -> None:
    from littlepress_contracts.contracts import GenerationError

    refusal = CloudHttpError(
        422,
        "refused",
        error=GenerationError(
            code="validation",
            message="The request does not match the contract; see details.",
            retryable=False,
            details=[{"code": "missing_material", "path": "", "message": "provide answer or data"}],
        ),
    )
    reports = FakeReports(refusal)
    call = AIMessage(
        content="", tool_calls=[{"id": "w2", "name": "write_report", "args": {"question": "Q?"}}]
    )
    turn = [HumanMessage(content="Report please"), *daily_messages(), call]
    result = asyncio.run(_report_tool_graph(reports).ainvoke({"messages": turn}))
    assert "provide answer or data" in result["messages"][-1].content

    no_data = asyncio.run(
        _report_tool_graph(FakeReports()).ainvoke(
            {"messages": [HumanMessage(content="Report"), call]}
        )
    )
    assert "Call the data tools first" in no_data["messages"][-1].content


def test_the_report_tool_uses_only_the_latest_question_s_data() -> None:
    reports = FakeReports(ready())
    call = AIMessage(
        content="", tool_calls=[{"id": "w3", "name": "write_report", "args": {"question": "Q?"}}]
    )
    earlier = [
        HumanMessage(content="Yesterday?"),
        *tool_turn("old", "get_social", {}, {"mentions": 9}),
    ]
    now = [HumanMessage(content="Channels?"), *daily_messages(), call]
    asyncio.run(_report_tool_graph(reports).ainvoke({"messages": [*earlier, *now]}))
    assert [entry["tool"] for entry in reports.requests[0]["data"]] == [
        "get_channel_metrics",
        "get_campaigns",
    ]


def test_two_taps_at_once_resume_the_card_once() -> None:
    graph = follow_up_graph(FakeWidgets())
    config = {"configurable": {"thread_id": "double-tap"}}
    host = HostBridge()
    tap = {
        "surface_id": "surface.card",
        "action_name": "campaign.budget.raise",
        "payload": {"campaign_id": "c-autumn"},
    }

    async def scenario() -> Any:
        await graph.ainvoke({"messages": follow_up_messages()}, config)
        await asyncio.gather(
            resume_with_action(graph, config, host=host, **tap),
            resume_with_action(graph, config, host=host, **tap),
        )
        return await graph.aget_state(config)

    state = asyncio.run(scenario())
    assert state.values["done"] == [
        "acted:c-autumn",
        "late:campaign.budget.raise",
    ], "one tap resumes the card; the other arrives after the flow ended, as a new turn"


def test_a_tap_on_an_old_card_never_drops_another_pause() -> None:
    from langgraph.types import interrupt

    def approve(state: FollowUpState) -> dict[str, Any]:
        interrupt({"type": "approval", "what": "send the newsletter"})
        return {}

    graph = StateGraph(FollowUpState)
    graph.add_node(
        "card",
        widget_node(
            FakeWidgets(),
            question="Raise the budget",
            actions=ACTIONS,
            render_target=RENDER_TARGET,
            locale="en",
        ),
    )
    graph.add_node("approve", approve)
    graph.add_edge(START, "card")
    graph.add_edge("card", "approve")
    graph.add_edge("approve", END)
    app = graph.compile(checkpointer=InMemorySaver())
    config = {"configurable": {"thread_id": "approval"}}

    async def scenario() -> Any:
        await app.ainvoke({"messages": follow_up_messages()}, config)
        with pytest.raises(HostActionError, match="something else"):
            await resume_with_action(
                app,
                config,
                host=HostBridge(),
                surface_id="surface.card",
                action_name="campaign.budget.raise",
                payload={"campaign_id": "c-autumn"},
            )
        return await app.aget_state(config)

    state = asyncio.run(scenario())
    assert [pending.value["type"] for pending in state.interrupts] == ["approval"]


class TwoCardState(TypedDict, total=False):
    messages: Annotated[list[AnyMessage], add_messages]
    card_a: WidgetCard
    card_b: WidgetCard
    action_a: dict[str, Any] | None
    action_b: dict[str, Any] | None


def test_two_cards_paused_at_once_are_refused_clearly() -> None:
    graph = StateGraph(TwoCardState)
    for name in ("a", "b"):
        graph.add_node(
            f"card_{name}",
            widget_node(
                FakeWidgets(),
                question="Raise the budget",
                actions=ACTIONS,
                render_target=RENDER_TARGET,
                locale="en",
                key=f"card_{name}",
            ),
        )
        graph.add_node(
            f"wait_{name}", wait_for_action(key=f"card_{name}", action_key=f"action_{name}")
        )
        graph.add_edge(START, f"card_{name}")
        graph.add_edge(f"card_{name}", f"wait_{name}")
        graph.add_edge(f"wait_{name}", END)
    app = graph.compile(checkpointer=InMemorySaver())
    config = {"configurable": {"thread_id": "parallel"}}

    async def scenario() -> None:
        await app.ainvoke({"messages": follow_up_messages()}, config)
        with pytest.raises(HostActionError, match="2 cards are waiting"):
            await resume_with_action(
                app,
                config,
                host=HostBridge(),
                surface_id="surface.card",
                action_name="campaign.budget.raise",
                payload={"campaign_id": "c-autumn"},
            )

    asyncio.run(scenario())


# --- Stale card data, and request ids across a resumed graph -------------------------


def test_a_failed_tool_call_never_falls_back_to_an_earlier_result() -> None:
    widgets = FakeWidgets()
    graph = follow_up_graph(widgets)
    messages: list[AnyMessage] = [
        HumanMessage(content="How is campaign A?"),
        *tool_turn("a1", "get_campaign", {"id": "A"}, {"campaign_id": "A", "budget": 100}),
        HumanMessage(content="And campaign B?"),
        *tool_turn("b1", "get_campaign", {"id": "B"}, "Error: upstream timeout", status="error"),
    ]
    result = asyncio.run(
        graph.ainvoke({"messages": messages}, {"configurable": {"thread_id": "a-then-b"}})
    )
    assert result["card"]["status"] == "failed"
    assert "get_campaign call failed" in result["card"]["error"]["message"]
    assert widgets.requests == [], "campaign A's data must not become campaign B's card"
    assert result["action"] is None, "a card that was not made does not pause the graph"

    no_call = asyncio.run(
        graph.ainvoke(
            {"messages": [*messages[:3], HumanMessage(content="Thanks")]},
            {"configurable": {"thread_id": "no-call"}},
        )
    )
    assert no_call["card"]["status"] == "failed" and widgets.requests == []


def test_a_resumed_report_node_sends_the_same_request_id() -> None:
    """The answer was lost after Cloud may have accepted the run: resuming must find that run."""
    reports = FakeReports(httpx.ReadError("connection reset"), ready())
    graph = StateGraph(ReportGraphState)
    graph.add_node(
        "write_report",
        report_node(reports, question="Q?", locale="en"),
        retry_policy=RetryPolicy(retry_on=is_retryable, initial_interval=0.01, jitter=False),
    )
    graph.add_edge(START, "write_report")
    graph.add_edge("write_report", END)
    app = graph.compile(checkpointer=InMemorySaver())
    config = {"configurable": {"thread_id": "resume-report"}}

    async def scenario() -> Any:
        with pytest.raises(httpx.ReadError):
            await app.ainvoke({"messages": daily_messages()}, config)
        return await app.ainvoke(None, config)

    result = asyncio.run(scenario())
    assert result["report"]["status"] == "ready"
    first, second = (request["request_id"] for request in reports.requests)
    assert first == second


class _LostThenAnswered(FakeWidgets):
    def __init__(self) -> None:
        super().__init__()
        self.lost = False

    def generate(self, request: GenerateRequest) -> AsyncIterator[GenerationEvent]:
        if not self.lost:
            self.lost = True
            self.requests.append(request)

            async def broken() -> AsyncIterator[GenerationEvent]:
                raise httpx.ReadError("connection reset")
                yield  # pragma: no cover

            return broken()
        return super().generate(request)


def test_a_resumed_widget_node_sends_the_same_request_id() -> None:
    widgets = _LostThenAnswered()
    graph = follow_up_graph(widgets)
    config = {"configurable": {"thread_id": "resume-card"}}

    async def scenario() -> Any:
        with pytest.raises(httpx.ReadError):
            await graph.ainvoke({"messages": follow_up_messages()}, config)
        await graph.ainvoke(None, config)
        return await graph.aget_state(config)

    state = asyncio.run(scenario())
    assert pending_card(state) is not None
    first, second = (request.request_id for request in widgets.requests)
    assert first == second


def test_a_resumed_report_tool_sends_the_same_request_id() -> None:
    reports = FakeReports(httpx.ReadError("connection reset"), ready())
    graph = StateGraph(ToolGraphState)
    graph.add_node("tools", ToolNode([report_tool(reports, locale="en")], handle_tool_errors=False))
    graph.add_edge(START, "tools")
    graph.add_edge("tools", END)
    app = graph.compile(checkpointer=InMemorySaver())
    config = {"configurable": {"thread_id": "resume-tool"}}
    call = AIMessage(
        content="", tool_calls=[{"id": "w9", "name": "write_report", "args": {"question": "Q?"}}]
    )

    async def scenario() -> Any:
        with pytest.raises(httpx.ReadError):
            await app.ainvoke(
                {"messages": [HumanMessage(content="Report"), *daily_messages(), call]}, config
            )
        return await app.ainvoke(None, config)

    asyncio.run(scenario())
    first, second = (request["request_id"] for request in reports.requests)
    assert first == second


def test_the_report_node_reads_only_the_latest_question_s_data() -> None:
    """A second question in the same conversation must not be answered with the first one's data."""
    first_turn: list[AnyMessage] = [
        HumanMessage(content="How did the channels do yesterday?"),
        *tool_turn("d1", "get_channel_metrics", {"date": "2026-10-11"}, {"leads": 340}),
    ]
    failed_turn: list[AnyMessage] = [
        HumanMessage(content="And the day before?"),
        *tool_turn(
            "d2", "get_channel_metrics", {"date": "2026-10-10"}, "Error: timeout", status="error"
        ),
    ]
    reports = FakeReports()
    result = asyncio.run(
        daily_report_graph(reports).ainvoke({"messages": [*first_turn, *failed_turn]})
    )
    assert result["delivered"] == "alerted"
    assert result["report"]["error"]["details"][0]["code"] == "missing_material"
    assert reports.requests == [], "the first question's data is never sent for the second"

    reports = FakeReports(ready())
    second_turn: list[AnyMessage] = [
        HumanMessage(content="And the day before?"),
        *tool_turn("d3", "get_channel_metrics", {"date": "2026-10-10"}, {"leads": 300}),
    ]
    asyncio.run(daily_report_graph(reports).ainvoke({"messages": [*first_turn, *second_turn]}))
    assert [entry["arguments"] for entry in reports.requests[0]["data"]] == [{"date": "2026-10-10"}]

    batch = FakeReports(ready())
    asyncio.run(daily_report_graph(batch).ainvoke({"messages": daily_messages()}))
    assert (
        len(batch.requests[0]["data"]) == 2
    ), "a scheduled job without user messages still sends all"


def test_widget_node_uses_existing_answer_without_inventing_a_tool_call() -> None:
    widgets = FakeWidgets()
    node = widget_node(
        widgets,
        question="What should we check?",
        locale="en",
        answer=lambda state: state["answer"],
        instructions="Keep the uncertainty.",
        actions={"allowed": [], "required": []},
        render_target=RENDER_TARGET,
    )
    result = asyncio.run(node({"messages": [], "answer": "Revenue may have risen."}, {}))
    assert result["card"]["status"] == "ready"
    (sent,) = widgets.requests
    assert sent.question == "What should we check?"
    assert sent.answer == "Revenue may have risen."
    assert sent.data is None
    assert sent.instructions == "Keep the uncertainty."
    assert "input" not in sent.model_dump()


def test_widget_node_sends_the_host_component_declarations_it_is_given() -> None:
    fixture = (
        Path(__file__).resolve().parents[3]
        / "ui-foundation/surface/contracts/fixtures/valid/generate-request-host-component.json"
    )
    material = json.loads(fixture.read_text("utf-8"))
    widgets = FakeWidgets()
    node = widget_node(
        widgets,
        question=material["question"],
        locale="en",
        data=lambda state: material["data"],
        actions=material["actions"],
        render_target=material["render_target"],
    )
    result = asyncio.run(node({"messages": []}, {}))
    assert result["card"]["status"] == "ready"
    (sent,) = widgets.requests
    assert (
        sent.model_dump(mode="json", exclude_none=True)["render_target"]
        == material["render_target"]
    )


@pytest.mark.parametrize("material", [0, False, [{"tool": "today", "result": {"revenue": 123}}]])
def test_widget_node_explicit_material_preserves_scalars_and_named_tool_arrays(
    material: Any,
) -> None:
    widgets = FakeWidgets()
    node = widget_node(
        widgets,
        question="Show the result",
        locale="en",
        data=lambda state: state["material"],
        actions={"allowed": [], "required": []},
        render_target=RENDER_TARGET,
    )
    result = asyncio.run(node({"messages": [], "material": material}, {}))
    assert result["card"]["status"] == "ready"
    assert widgets.requests[0].data == material


CANARIES = {
    "question": "CANARY-QUESTION-5b1e",
    "answer": "CANARY-ANSWER-0c7d",
    "data": "CANARY-DATA-91fa",
    "instructions": "CANARY-INSTRUCTIONS-e4a2",
}


def test_graph_state_streams_and_interrupts_carry_no_widget_material() -> None:
    """LangGraph Server sends a thread's state and its ``values`` stream to the browser
    (``useStream``), so the card in state must hold none of the material it was made from."""

    def act(state: FollowUpState) -> dict[str, Any]:
        action = state.get("action")
        return {"done": [f"acted:{action['payload']['campaign_id']}" if action else "none"]}

    widgets = FakeWidgets()
    builder = StateGraph(FollowUpState)
    builder.add_node(
        "card",
        widget_node(
            widgets,
            question=lambda state: f"Which campaign? {CANARIES['question']}",
            answer=f"Autumn is ahead. {CANARIES['answer']}",
            data={"campaign_id": "c-autumn", "unused": CANARIES["data"]},
            instructions=f"Let the user raise the budget. {CANARIES['instructions']}",
            actions=ACTIONS,
            render_target=RENDER_TARGET,
            locale="en",
        ),
    )
    builder.add_node("wait", wait_for_action())
    builder.add_node("act", act)
    builder.add_edge(START, "card")
    builder.add_edge("card", "wait")
    builder.add_edge("wait", "act")
    builder.add_edge("act", END)
    graph = builder.compile(checkpointer=InMemorySaver())
    user = {"messages": [HumanMessage(content="Which campaign should get more budget?")]}

    def thread(name: str) -> dict[str, Any]:
        return {"configurable": {"thread_id": f"canary-{name}"}}

    async def scenario() -> tuple[dict[str, Any], Any, Any]:
        seen: dict[str, Any] = {
            "astream()": [chunk async for chunk in graph.astream(user, thread("default"))],
            "values stream": [
                chunk async for chunk in graph.astream(user, thread("values"), stream_mode="values")
            ],
            "updates stream": [
                chunk
                async for chunk in graph.astream(user, thread("updates"), stream_mode="updates")
            ],
        }
        snapshot = await graph.aget_state(thread("default"), subgraphs=True)
        seen["aget_state().values"] = snapshot.values
        seen["interrupt values"] = [pending.value for pending in snapshot.interrupts]
        result = await resume_with_action(
            graph,
            thread("default"),
            host=HostBridge(),
            surface_id="surface.card",
            action_name="campaign.budget.raise",
            payload={"campaign_id": "c-autumn"},
        )
        return seen, snapshot, result

    seen, snapshot, result = asyncio.run(scenario())

    sent = widgets.requests[0].model_dump_json()
    assert all(canary in sent for canary in CANARIES.values()), "LittlePress got the material"
    leaks = {
        where: [
            name for name, canary in CANARIES.items() if canary in json.dumps(value, default=repr)
        ]
        for where, value in seen.items()
    }
    assert leaks == {where: [] for where in seen}
    card = snapshot.values["card"]
    assert set(card) == {"status", "request_id", "catalog", "actions", "artifact"}
    assert card["actions"] == ACTIONS and card["catalog"] == CATALOG
    assert result["done"] == ["acted:c-autumn"], "a tap is still checked and resumes the graph"
