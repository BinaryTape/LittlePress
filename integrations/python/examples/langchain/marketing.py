"""A marketing team's agent, built with LangGraph, that uses LittlePress for its output.

Three graphs, the three ways a marketing assistant meets LittlePress:

1. ``daily_report_graph``: every morning, call three data tools, then hand all their results
   to the Report API. A report that is ready is saved and sent; when the data cannot
   support one, the team is told what is missing; a failure raises an alert.
2. ``follow_up_graph``: in chat after the report, a question about one campaign gets a
   card with buttons. The graph pauses until the user taps one, checks the tap against the
   declared actions, carries out the action and answers.
3. ``answer_graph``: in chat, the assistant's own model answers a question about the
   channels, and LittlePress draws that answer (text, a chart, a button) while it is written.
   A switch in the state turns this off for a turn; the answer is then plain text.

The tools return made-up numbers so the demo runs anywhere; replace them with your own. The
``plan`` and ``reply`` nodes stand where your chat model goes (``model.bind_tools(tools)``):
they are scripted here so the demo needs no model key. So is ``scripted_answer_model``, which
stands for the chat model ``answer_node`` calls.
"""

from __future__ import annotations

from collections.abc import Mapping
from copy import deepcopy
from typing import Annotated, Any, TypedDict

from langchain_core.language_models import BaseChatModel
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage, AnyMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_core.tools import tool
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.graph.message import add_messages
from langgraph.prebuilt import ToolNode
from langgraph.types import RetryPolicy

from littlepress_integrations import AnswerCompiler, CloudGenerator, CloudReportClient
from littlepress_integrations.langchain import (
    AnswerTurn,
    ReportState,
    WidgetCard,
    answer_node,
    is_retryable,
    report_node,
    route_report,
    wait_for_action,
    widget_node,
)

# --- The team's own tools (made-up data) ---------------------------------------------------


@tool(response_format="content_and_artifact")
def get_channel_metrics(date: str) -> tuple[str, dict[str, Any]]:
    """Spend, leads and conversions per marketing channel for one day."""
    data = {
        "date": date,
        "currency": "CNY",
        "channels": [
            {"channel": "Search ads", "spend": 12000, "leads": 340, "conversions": 41},
            {"channel": "Social", "spend": 8000, "leads": 210, "conversions": 18},
            {"channel": "Email", "spend": 1500, "leads": 95, "conversions": 12},
            {"channel": "Creators", "spend": 6000, "leads": 120, "conversions": 9},
        ],
    }
    return f"Channel metrics for {date}: 4 channels.", data


@tool(response_format="content_and_artifact")
def get_channel_metrics_last_week(date: str) -> tuple[str, dict[str, Any]]:
    """The same channel metrics for the same weekday one week earlier."""
    data = {
        "date": date,
        "currency": "CNY",
        "channels": [
            {"channel": "Search ads", "spend": 11000, "leads": 300, "conversions": 36},
            {"channel": "Social", "spend": 8000, "leads": 260, "conversions": 22},
            {"channel": "Email", "spend": 1500, "leads": 90, "conversions": 11},
            {"channel": "Creators", "spend": 4000, "leads": 70, "conversions": 5},
        ],
    }
    return f"Channel metrics for {date}: 4 channels.", data


@tool(response_format="content_and_artifact")
def get_campaigns(date: str) -> tuple[str, dict[str, Any]]:
    """Every running campaign with its spend, conversions and return on ad spend."""
    data = {
        "date": date,
        "currency": "CNY",
        "campaigns": [
            {
                "id": "c-autumn",
                "name": "Autumn launch",
                "spend": 9000,
                "conversions": 52,
                "roas": 3.4,
            },
            {
                "id": "c-brand",
                "name": "Brand search",
                "spend": 4000,
                "conversions": 21,
                "roas": 2.6,
            },
            {
                "id": "c-creator",
                "name": "Creator week",
                "spend": 6000,
                "conversions": 9,
                "roas": 0.9,
            },
        ],
    }
    return f"Campaigns on {date}: 3 running.", data


@tool(response_format="content_and_artifact")
def get_campaign(campaign_id: str) -> tuple[str, dict[str, Any]]:
    """One campaign's numbers for the last 7 days and its daily budget."""
    data = {
        "campaign_id": campaign_id,
        "name": "Autumn launch",
        "status": "running",
        "daily_budget": 1500,
        "currency": "CNY",
        "last_7_days": {"spend": 9000, "conversions": 52, "roas": 3.4},
    }
    return f"Campaign {campaign_id}: Autumn launch.", data


DAILY_TOOLS = [get_channel_metrics, get_channel_metrics_last_week, get_campaigns]


# --- 1. The daily report ---------------------------------------------------------------------


class DailyState(TypedDict, total=False):
    messages: Annotated[list[AnyMessage], add_messages]
    date: str
    report: ReportState
    delivered: str


def daily_report_graph(reports: CloudReportClient, *, locale: str = "en") -> Any:
    """``invoke({"date": "2026-10-11"})`` writes yesterday's report."""

    def plan(state: DailyState) -> dict[str, Any]:
        # Your model or your own code decides which tools to call; here, all three.
        date = state["date"]
        calls = [
            {"id": "call_metrics", "name": "get_channel_metrics", "args": {"date": date}},
            {
                "id": "call_metrics_lw",
                "name": "get_channel_metrics_last_week",
                "args": {"date": "2026-10-04"},
            },
            {"id": "call_campaigns", "name": "get_campaigns", "args": {"date": date}},
        ]
        return {"messages": [AIMessage(content="", tool_calls=calls)]}

    def save(state: DailyState) -> dict[str, Any]:
        # Save `report` in your own storage: LittlePress deletes runs after 180 days.
        return {"delivered": "saved"}

    def alert(state: DailyState) -> dict[str, Any]:
        error = state["report"].get("error") or {}
        return {"delivered": f"alerted: {error.get('message', 'cancelled')}"}

    graph = StateGraph(DailyState)
    graph.add_node("plan", plan)
    graph.add_node("tools", ToolNode(DAILY_TOOLS))
    graph.add_node(
        "write_report",
        report_node(
            reports,
            question=lambda state: f"How did marketing do on {state['date']}, and what changed from a week earlier?",
            locale=locale,
            instructions="For the head of marketing. Lead with what changed and which campaign needs a decision.",
        ),
        # A run that failed in a way a new attempt may fix is tried again, with a new request_id.
        retry_policy=RetryPolicy(retry_on=is_retryable, max_attempts=3),
    )
    graph.add_node("save", save)
    graph.add_node("alert", alert)
    graph.add_edge(START, "plan")
    graph.add_edge("plan", "tools")
    graph.add_edge("tools", "write_report")
    graph.add_conditional_edges(
        "write_report",
        route_report(),
        {"ready": "save", "failed": "alert"},
    )
    for node in ("save", "alert"):
        graph.add_edge(node, END)
    return graph.compile()


# --- 2. A follow-up question with a card ------------------------------------------------------


CAMPAIGN_ACTIONS: dict[str, Any] = {
    "allowed": [
        {
            "name": "campaign.budget.raise",
            "label": "Raise budget 20%",
            "risk": "medium",
            "loading_behavior": "surface",
            "invokes_model": False,
            "payload_schema": {
                "type": "object",
                "required": ["campaign_id"],
                "properties": {"campaign_id": {"type": "string"}},
                "additionalProperties": False,
            },
            "payload_bindings": {"campaign_id": {"source": "data", "path": "/campaign_id"}},
        },
        {
            "name": "campaign.pause",
            "label": "Pause campaign",
            "risk": "medium",
            "loading_behavior": "surface",
            "invokes_model": False,
            "payload_schema": {
                "type": "object",
                "required": ["campaign_id"],
                "properties": {"campaign_id": {"type": "string"}},
                "additionalProperties": False,
            },
            "payload_bindings": {"campaign_id": {"source": "data", "path": "/campaign_id"}},
        },
    ],
    "required": ["campaign.budget.raise", "campaign.pause"],
}


class ChatState(TypedDict, total=False):
    messages: Annotated[list[AnyMessage], add_messages]
    campaign_id: str
    card: WidgetCard
    action: dict[str, Any] | None
    ads_log: list[str]
    applied_actions: dict[str, dict[str, Any]]


def follow_up_graph(
    widgets: CloudGenerator,
    *,
    render_target: dict[str, Any],
    locale: str = "en",
    checkpointer: Any = None,
) -> Any:
    """Compile with a checkpointer: the graph pauses on the card and resumes on a tap.

    ``invoke({"messages": [HumanMessage(...)]}, {"configurable": {"thread_id": ...}})``
    stops at the card; ``resume_with_action(graph, config, ...)`` continues it.
    Pass your Host's persistent checkpointer to reopen the same thread after a restart.
    """

    def route_turn(state: ChatState) -> str:
        last = state["messages"][-1]
        # A tap on a card after the conversation moved on arrives as a new user message.
        if isinstance(last, HumanMessage) and "littlepress_action" in last.additional_kwargs:
            return "act_on_late_tap"
        return "plan"

    def plan(state: ChatState) -> dict[str, Any]:
        # Your model reads the question and calls a tool; scripted here.
        campaign_id = "c-autumn"
        call = {"id": "call_campaign", "name": "get_campaign", "args": {"campaign_id": campaign_id}}
        return {"campaign_id": campaign_id, "messages": [AIMessage(content="", tool_calls=[call])]}

    def actions_for_campaign(state: Mapping[str, Any]) -> dict[str, Any]:
        # The Host binds this card's business scope before generation. Schema validation
        # then refuses a changed campaign before resuming either a paused or completed flow.
        actions = deepcopy(CAMPAIGN_ACTIONS)
        for action in actions["allowed"]:
            action["payload_schema"]["properties"]["campaign_id"]["const"] = state["campaign_id"]
        return actions

    def act(state: ChatState) -> dict[str, Any]:
        action = state.get("action")
        if action is None:
            return {
                "messages": [
                    AIMessage(content="I could not show the card; here are the numbers in text.")
                ]
            }
        return _carry_out(state, action)

    def act_on_late_tap(state: ChatState) -> dict[str, Any]:
        return _carry_out(state, state["messages"][-1].additional_kwargs["littlepress_action"])

    graph = StateGraph(ChatState)
    graph.add_node("plan", plan)
    graph.add_node("tools", ToolNode([get_campaign]))
    graph.add_node(
        "card",
        widget_node(
            widgets,
            question=lambda state: next(
                str(message.content)
                for message in reversed(state["messages"])
                if isinstance(message, HumanMessage)
            ),
            instructions="Show this campaign's last 7 days and let the user raise its budget or pause it",
            actions=actions_for_campaign,
            render_target=render_target,
            locale=locale,
            tools={"get_campaign"},
        ),
        retry_policy=RetryPolicy(retry_on=is_retryable, max_attempts=3),
    )
    graph.add_node("wait_for_tap", wait_for_action())
    graph.add_node("act", act)
    graph.add_node("act_on_late_tap", act_on_late_tap)
    graph.add_conditional_edges(
        START, route_turn, {"plan": "plan", "act_on_late_tap": "act_on_late_tap"}
    )
    graph.add_edge("plan", "tools")
    graph.add_edge("tools", "card")
    graph.add_edge("card", "wait_for_tap")
    graph.add_edge("wait_for_tap", "act")
    graph.add_edge("act", END)
    graph.add_edge("act_on_late_tap", END)
    return graph.compile(checkpointer=checkpointer if checkpointer is not None else InMemorySaver())


def _carry_out(state: ChatState, action: dict[str, Any]) -> dict[str, Any]:
    """Record a simulated business effect; production effects need Host-side idempotency."""
    campaign = action["payload"]["campaign_id"]
    invocation = action["invocation_id"]
    applied = state.get("applied_actions", {})
    identity = {"action_name": action["action_name"], "payload": action["payload"]}
    if invocation in applied:
        if applied[invocation] != identity:
            raise ValueError("A tap ID cannot be reused for a different operation.")
        return {"messages": [AIMessage(content="This tap was already processed.")]}
    done = {
        "campaign.budget.raise": f"Raised the daily budget of {campaign} by 20%.",
        "campaign.pause": f"Paused {campaign}.",
    }[action["action_name"]]
    return {
        "ads_log": [*state.get("ads_log", []), f"{action['action_name']}:{campaign}"],
        "applied_actions": {**applied, invocation: identity},
        "messages": [AIMessage(content=done)],
    }


# --- 3. An answer LittlePress draws -----------------------------------------------------------


#: What an answer's buttons may do: the same business action as the card's, declared for
#: answers (no label or payload bindings: the button's words are its label, its payload is
#: written in the answer and checked against the schema).
ANSWER_ACTIONS: list[dict[str, Any]] = [
    {
        "name": "campaign.pause",
        "risk": "medium",
        "loading_behavior": "component",
        "invokes_model": False,
        "payload_schema": {
            "type": "object",
            "required": ["campaign_id"],
            "properties": {"campaign_id": {"type": "string", "enum": ["c-creator", "c-brand"]}},
            "additionalProperties": False,
        },
    }
]

SCRIPTED_ANSWER = """Search ads brought the most conversions yesterday (**41**), and Creators the fewest.

<chart type="bar" data="/data/channels" xAxis="channel" series="conversions" title="Conversions by channel"/>

<card padding="md" background="muted">
<title size="sm">Creator week</title>
<text color="muted">9 conversions on ¥6,000 of spend.</text>
<button action="campaign.pause" payload='{"campaign_id": "c-creator"}' variant="outline">Pause Creator week</button>
</card>
"""


SCRIPTED_PLAIN_ANSWER = """Search ads brought the most conversions yesterday (**41**), and Creators the fewest (9 on ¥6,000 of spend). Consider pausing Creator week.
"""


class _ScriptedAnswerModel(GenericFakeChatModel):
    def _stream(self, messages: list[Any], *args: Any, **kwargs: Any) -> Any:
        # Like a real model: LP-MDX only when the guide is in its system prompt.
        guided = any(isinstance(m, SystemMessage) and "LP-MDX" in m.text for m in messages)
        self.messages = iter([SCRIPTED_ANSWER if guided else SCRIPTED_PLAIN_ANSWER])
        yield from super()._stream(messages, *args, **kwargs)


def scripted_answer_model() -> BaseChatModel:
    """Stands for your chat model: it streams a fixed answer word by word, in LP-MDX when its
    system prompt holds the authoring guide and in Markdown when it does not."""
    return _ScriptedAnswerModel(messages=iter([]))


def _keep(earlier: dict[str, AnswerTurn], new: dict[str, AnswerTurn]) -> dict[str, AnswerTurn]:
    return {**earlier, **new}


class AnswerState(TypedDict, total=False):
    messages: Annotated[list[AnyMessage], add_messages]
    answer: AnswerTurn  # this turn only: the next turn replaces it
    answers: Annotated[dict[str, AnswerTurn], _keep]  # every turn, by its AIMessage id
    lpmdx: bool  # the switch, set with each turn's input


def _channels(state: Mapping[str, Any]) -> dict[str, Any]:
    """The latest channel metrics in the conversation, as the answer's ``data``."""
    for message in reversed(state["messages"]):
        if isinstance(message, ToolMessage) and message.name == "get_channel_metrics":
            return {"channels": message.artifact["channels"]}
    return {}


def answer_graph(
    compiler: AnswerCompiler,
    *,
    model: BaseChatModel | None = None,
    locale: str = "en",
    checkpointer: Any = None,
) -> Any:
    """``ainvoke({"messages": [HumanMessage(...)], "lpmdx": True}, config)``; ``lpmdx`` is the
    switch, part of the turn's input so every attempt of the turn reads the same value.

    Stream it with ``stream_mode="custom"`` to receive the frames the app draws: one answer per
    ``turn_id``, a later attempt's frames replacing an earlier attempt's. ``answers`` keeps every
    turn by its ``AIMessage`` id, so the conversation can be shown again as it was made; in
    production, save each turn in your own storage instead and keep the state small.
    """

    def plan(state: AnswerState) -> dict[str, Any]:
        # Your model reads the question and calls a tool; scripted here.
        call = {"id": "call_metrics", "name": "get_channel_metrics", "args": {"date": "2026-10-11"}}
        return {"messages": [AIMessage(content="", tool_calls=[call])]}

    graph = StateGraph(AnswerState)
    graph.add_node("plan", plan)
    graph.add_node("tools", ToolNode([get_channel_metrics]))
    graph.add_node(
        "answer",
        answer_node(
            model or scripted_answer_model(),
            compiler,
            locale=locale,
            enabled=lambda state: state.get("lpmdx", True),  # the turn's input, not a live flag
            instructions="For the marketing team. Lead with the channel that needs a decision.",
            actions=ANSWER_ACTIONS,
            data=_channels,
        ),
        # A failure of the model may pass on a new attempt; a compile failure never raises.
        retry_policy=RetryPolicy(max_attempts=2),
    )

    def keep_answer(state: AnswerState) -> dict[str, Any]:
        # The `answer` key holds only the latest turn; keep each one for history.
        turn = state["answer"]
        return {"answers": {turn["message_id"]: turn}}

    graph.add_node("keep_answer", keep_answer)
    graph.add_edge(START, "plan")
    graph.add_edge("plan", "tools")
    graph.add_edge("tools", "answer")
    graph.add_edge("answer", "keep_answer")
    graph.add_edge("keep_answer", END)
    return graph.compile(checkpointer=checkpointer if checkpointer is not None else InMemorySaver())


__all__ = [
    "ANSWER_ACTIONS",
    "CAMPAIGN_ACTIONS",
    "DAILY_TOOLS",
    "answer_graph",
    "daily_report_graph",
    "follow_up_graph",
    "scripted_answer_model",
]
