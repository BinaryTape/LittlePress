"""LittlePress for LangChain and LangGraph applications.

Install with the ``langchain`` extra (``littlepress-harness-integrations[langchain]``). This module
is a thin layer over the Cloud clients and the HostBridge; it adds no generation logic:

- ``tool_results`` turns the tool calls in a conversation into Report ``data``.
- ``report_node`` is a graph node that writes a report from the state and stores the outcome
  (``ready`` or ``failed``) as plain JSON; ``route_report`` routes on it.
  ``report_tool`` is the same as a tool, for a model that decides when to write a report.
- ``widget_node`` turns existing answer text or JSON material into a card with buttons; ``wait_for_action``
  pauses the graph (``interrupt``) until the user taps one; ``resume_with_action`` checks the
  tap against the actions you declared and continues the graph from where it waited.
- ``answer_node`` has your own chat model write the answer and, when its switch is on for the
  turn, tells the model how to write LP-MDX and streams the answer through LittlePress, so the
  app draws it; when the switch is off, the model is called as it is and you show its text.
- ``is_retryable`` is a ``RetryPolicy(retry_on=...)`` rule for failures worth retrying.

The state contains plain JSON that a checkpointer can save. A Widget card in the state keeps
no question, answer, data or instructions, only what the browser renders and what a tap is
checked against, so the state, its streams and its interrupts can reach a browser.
"""

from __future__ import annotations

import asyncio
import json
import re
import weakref
from contextlib import asynccontextmanager
from contextvars import ContextVar
from hashlib import sha256
from collections.abc import AsyncIterator, Awaitable, Callable, Collection, Mapping, Sequence
from typing import (
    Annotated,
    Any,
    Literal,
    NamedTuple,
    NotRequired,
    TypeAlias,
    TypedDict,
    TypeVar,
    cast,
)
from uuid import uuid4

import httpx
from langchain_core.language_models import LanguageModelInput
from langchain_core.messages import (
    AIMessage,
    AIMessageChunk,
    BaseMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
    message_chunk_to_message,
)
from langchain_core.runnables import Runnable, RunnableConfig
from langchain_core.tools import BaseTool, StructuredTool
from langchain_core.tools import InjectedToolCallId
from langgraph.prebuilt import InjectedState
from langgraph.pregel import Pregel
from langgraph.types import Command, RetryPolicy, interrupt
from pydantic import ValidationError

from littlepress_foundation.contracts import (
    CONTRACT_VERSION,
    ActionEvent,
    AnswerAction,
    AnswerEntity,
    AnswerSource,
    GenerateRequest,
    GenerationError,
    SurfaceArtifact,
    SurfaceUpdate,
)

from .answers import (
    DEFAULT_ANSWER_INTERVAL_SECONDS,
    AnswerCompiler,
    AnswerStream,
    _export_paths,
    answer_system_prompt,
)
from .cloud import (
    CloudGenerator,
    CloudHttpError,
    _is_retryable,
)
from .host import ActionInvocation, HostActionError, HostBridge
from .report import (
    CloudReportClient,
    ReportFailed,
    ReportOutcome,
    ReportReady,
)

State = Mapping[str, Any]
S = TypeVar("S")
#: A setting given as a value, or as a function of the graph state that returns it.
Value: TypeAlias = S | Callable[[State], S]

_WIDGET_INTERRUPT = "littlepress.widget"


class GenerationFailedError(RuntimeError):
    """A run ended with a failure that a new attempt may not repeat (``retryable`` is true).

    Nodes raise it so a LangGraph ``RetryPolicy`` with ``retry_on=is_retryable`` runs the node
    again; every attempt sends a new ``request_id``, because the same id only finds the
    failed run again.
    """

    def __init__(self, error: GenerationError | None, *, request_id: str, run_id: str) -> None:
        super().__init__(error.message if error is not None else "The run failed.")
        self.error = error
        self.request_id = request_id
        self.run_id = run_id


def is_retryable(exc: Exception) -> bool:
    """``RetryPolicy(retry_on=is_retryable)``: retry what LittlePress says may pass next time.

    True for a retryable failed run (``GenerationFailedError``) and an HTTP refusal Cloud marks
    retryable (429, 500, 503); false for refusals to fix in the request and for contract
    errors. Also false for a connection error: the client has already sent the request again
    with the same ``request_id`` (which finds the run Cloud may have created), and a node
    retry would send a new one and could pay for a second run. Other exceptions follow
    LangGraph's own rule.
    """
    if isinstance(exc, GenerationFailedError):
        return True
    if isinstance(exc, CloudHttpError):
        return _is_retryable(exc)
    if isinstance(exc, httpx.TransportError):
        return False
    if isinstance(exc, RuntimeError):
        return False
    default = RetryPolicy().retry_on
    return bool(default(exc)) if callable(default) else False


def _resolve(value: Value[S], state: State) -> S:
    return value(state) if callable(value) else value


# --- Material ----------------------------------------------------------------------------


def _content_value(content: str | list[Any]) -> Any:
    if isinstance(content, list):
        text = "".join(
            part if isinstance(part, str) else str(part.get("text", ""))
            for part in content
            if isinstance(part, str) or (isinstance(part, dict) and part.get("type") == "text")
        )
        if not text:
            # Only images or other blocks: hand them over as they are rather than as "".
            return content
        content = text
    try:
        return json.loads(content)
    except (json.JSONDecodeError, TypeError):
        return content


def _tool_pairs(
    messages: Sequence[BaseMessage], *, with_failures: bool = False
) -> list[tuple[dict[str, Any], ToolMessage]]:
    """Every successful ``ToolMessage`` (and failed one, with ``with_failures``) with the call
    that asked for it, in order.

    A result is paired with the latest call before it that has its id, so an id a provider
    reuses in a later turn still pairs each result with its own call. A result whose call is
    not in ``messages`` keeps the tool's name and no arguments.
    """
    calls: dict[str, dict[str, Any]] = {}
    pairs: list[tuple[dict[str, Any], ToolMessage]] = []
    for message in messages:
        if isinstance(message, AIMessage):
            for tool_call in message.tool_calls:
                if tool_call.get("id"):
                    calls[str(tool_call["id"])] = dict(tool_call)
        elif isinstance(message, ToolMessage) and (with_failures or message.status != "error"):
            call = calls.get(message.tool_call_id) or {
                "id": message.tool_call_id,
                "name": message.name or "",
                "args": {},
            }
            pairs.append((call, message))
    return pairs


def _tool_result_value(message: ToolMessage) -> Any:
    """What a tool returned: its ``artifact`` when it has one, else its content.

    A tool built with ``response_format="content_and_artifact"`` keeps a short text for the
    model in ``content`` and the full data in ``artifact``; LittlePress wants the full data.
    Content that is JSON is parsed, so numbers stay numbers.
    """
    if message.artifact is not None:
        return message.artifact
    return _content_value(message.content)


def tool_results(
    messages: Sequence[BaseMessage], *, exclude: Collection[str] = ()
) -> list[dict[str, Any]]:
    """The tool calls in ``messages`` as Report ``data``: ``[{tool, arguments, result}]``.

    Each ``ToolMessage`` is paired with the call that asked for it, so the arguments (the
    period, the market, the currency) stay next to the result, and two calls of the same tool
    stay apart. Calls whose tool failed (``status="error"``) and the tools named in
    ``exclude`` are left out. Pass only the part of the conversation the report is about.
    """
    return [
        {
            "tool": call["name"],
            "arguments": dict(call.get("args") or {}),
            "result": _tool_result_value(message),
        }
        for call, message in _tool_pairs(messages)
        if call["name"] not in exclude
    ]


# --- Report --------------------------------------------------------------------------------


class ReportState(TypedDict):
    """A report outcome as plain JSON, for graph state and for your Web layer.

    ``status`` is ``ready`` (``report``, ``answer``, ``issues``) or ``failed`` (``error``,
    ``retryable``; ``error`` is null for a cancelled run).
    """

    status: Literal["ready", "failed"]
    request_id: str
    run_id: str
    report: NotRequired[dict[str, Any]]
    answer: NotRequired[str]
    issues: NotRequired[list[dict[str, Any]]]
    error: NotRequired[dict[str, Any] | None]
    retryable: NotRequired[bool]


def _report_state(outcome: ReportOutcome) -> ReportState:
    if isinstance(outcome, ReportReady):
        return {
            "status": "ready",
            "request_id": outcome.request_id,
            "run_id": outcome.run_id,
            "report": outcome.report,
            "answer": outcome.answer,
            "issues": outcome.issues,
        }
    return {
        "status": "failed",
        "request_id": outcome.request_id,
        "run_id": outcome.run_id,
        "error": outcome.error.model_dump(mode="json") if outcome.error is not None else None,
        "retryable": outcome.retryable,
    }


# How many runs of one graph task ended as a known failure in this process. The task's
# request_id ends with this count, so it changes only after a run is known to have failed.
_failed_runs: dict[str, int] = {}


def _attempt(prefix: str, config: RunnableConfig | None, *, call_id: str = "") -> tuple[str, str]:
    """The ``request_id`` for this run of a node or tool call, and the key that names it.

    The id is fixed by the graph task (LangGraph keeps a task's ``checkpoint_ns`` across
    ``RetryPolicy`` retries and when a stopped graph is resumed) or by the tool call, plus
    the number of runs of it already known to have failed. A run whose answer was lost (a
    broken connection, a crash) is sent again with the same id, which finds the run Cloud may
    have started instead of paying for a second one; only a known failure moves to a new id.
    Outside a graph there is no task to name, so each call gets a new id.
    """
    configurable = (config or {}).get("configurable") or {}
    task = call_id or str(configurable.get("checkpoint_ns") or "")
    if not task:
        return f"{prefix}.{uuid4().hex}", ""
    key = sha256(f"{configurable.get('thread_id', '')}|{task}".encode()).hexdigest()[:24]
    return f"{prefix}.{key}.{_failed_runs.get(key, 0)}", key


def _failed(key: str) -> None:
    if key:
        _failed_runs[key] = _failed_runs.get(key, 0) + 1


async def _write_report(
    client: CloudReportClient, request: dict[str, Any], attempt_key: str
) -> ReportState:
    outcome = await client.generate(request)
    if isinstance(outcome, ReportFailed):
        _failed(attempt_key)
        if outcome.retryable:
            raise GenerationFailedError(
                outcome.error, request_id=outcome.request_id, run_id=outcome.run_id
            )
    return _report_state(outcome)


def report_node(
    client: CloudReportClient,
    *,
    question: Value[str],
    locale: Value[str],
    data: Value[Any] | None = None,
    answer: Value[str | None] | None = None,
    instructions: Value[str | None] | None = None,
    sources: Value[list[dict[str, Any]]] | None = None,
    key: str = "report",
    request_id_prefix: str = "report",
) -> Callable[[State, RunnableConfig], Awaitable[dict[str, Any]]]:
    """A node that writes one report from the state and stores its outcome under ``key``.

    Every argument is a value or a function of the state. ``data`` defaults to the results of
    the tools called since the user's latest message (every tool result, when the state has
    no user message, as in a scheduled job), so an earlier question's data never slips in.
    When none of them succeeded, LittlePress is not called and the outcome is ``failed``
    (``details[].code`` ``missing_material``). A retryable failure raises ``GenerationFailedError``,
    so add the node with ``retry_policy=RetryPolicy(retry_on=is_retryable)``; any other
    outcome is stored for ``route_report`` to branch on. The ``request_id`` stays the same
    when the node runs again after its answer was lost (a resumed graph, a broken connection)
    and changes only after a run is known to have failed, so a retry never pays twice for one
    report.
    """

    async def write_report(state: State, config: RunnableConfig) -> dict[str, Any]:
        if data is not None:
            material = _resolve(data, state)
        else:
            material = tool_results(_since_last_user_message(state.get("messages", [])))
            if not material:
                # Nothing to write from, so LittlePress is not called: an earlier question's
                # data is never used in its place, and the graph takes its failure branch.
                return {key: _no_material()}
        request_id, attempt_key = _attempt(request_id_prefix, config)
        request: dict[str, Any] = {
            "request_id": request_id,
            "question": _resolve(question, state),
            "locale": _resolve(locale, state),
            "data": material,
        }
        optional: dict[str, Any] = {
            "answer": answer,
            "instructions": instructions,
            "sources": sources,
        }
        for name, value in optional.items():
            resolved = _resolve(value, state) if value is not None else None
            if resolved is not None:
                request[name] = resolved
        return {key: await _write_report(client, request, attempt_key)}

    return write_report


def _no_material() -> ReportState:
    message = "No tool returned data for the latest question, so no report was written."
    return {
        "status": "failed",
        "request_id": "",
        "run_id": "",
        "error": {
            "code": "validation",
            "message": message,
            "retryable": False,
            "details": [{"code": "missing_material", "path": "", "message": message}],
        },
        "retryable": False,
    }


def route_report(key: str = "report") -> Callable[[State], str]:
    """For ``add_conditional_edges``: ``"ready"`` or ``"failed"``."""

    def route(state: State) -> str:
        return str(state[key]["status"])

    return route


REPORT_TOOL_DESCRIPTION = (
    "Write a report that answers one question from the results of the tools you called for "
    "the user's latest message. Charts, tables and metrics in the report read their numbers "
    "from those results. Call it on its own, after the data tools have returned, with the "
    "user's question and, if useful, how the report should be written (reader, emphasis, "
    "length)."
)


def _since_last_user_message(messages: Sequence[BaseMessage]) -> Sequence[BaseMessage]:
    for index in range(len(messages) - 1, -1, -1):
        if isinstance(messages[index], HumanMessage):
            return messages[index + 1 :]
    return messages


def report_tool(
    client: CloudReportClient,
    *,
    locale: str,
    name: str = "write_report",
    description: str = REPORT_TOOL_DESCRIPTION,
) -> BaseTool:
    """The report as a tool the model can call, for ``ToolNode``.

    The model passes only the question and writing instructions. The data is the results of
    the tools called since the user's latest message, read from the state, so the model never
    retypes a number and an earlier question's data does not slip in. The tool answers with
    ``response_format="content_and_artifact"``: ``content`` is the short answer (or what went
    wrong) for the model, ``artifact`` is the ``ReportState`` for your UI, so the report never
    goes back into the model's context.

    Anything that stops a report becomes the tool's answer to the model rather than an
    exception: a call made in the same step as the data tools (their results are not in the
    state yet), no data, a request LittlePress refuses, or a failed run.
    """

    async def write_report(
        question: str,
        state: Annotated[dict[str, Any], InjectedState],
        tool_call_id: Annotated[str, InjectedToolCallId],
        config: RunnableConfig,
        instructions: str | None = None,
    ) -> tuple[str, ReportState | None]:
        turn = _since_last_user_message(state.get("messages", []))
        siblings = [
            call["name"]
            for message in turn
            if isinstance(message, AIMessage)
            and any(c.get("id") == tool_call_id for c in message.tool_calls)
            for call in message.tool_calls
            if call.get("id") != tool_call_id
        ]
        if siblings:
            return (
                f"No report was written: {', '.join(siblings)} ran in the same step, so their "
                f"results were not available yet. Call {name} again on its own now that they "
                "have returned.",
                None,
            )
        data = tool_results(turn, exclude={name})
        if not data:
            return (
                "No report was written: no tool has returned data for this question yet. Call "
                f"the data tools first, then call {name}.",
                None,
            )
        request_id, attempt_key = _attempt(name, config, call_id=tool_call_id)
        request: dict[str, Any] = {
            "request_id": request_id,
            "question": question,
            "locale": locale,
            "data": data,
        }
        if instructions:
            request["instructions"] = instructions
        try:
            outcome = await _write_report(client, request, attempt_key)
        except GenerationFailedError as failed:
            outcome = {
                "status": "failed",
                "request_id": failed.request_id,
                "run_id": failed.run_id,
                "error": failed.error.model_dump(mode="json") if failed.error else None,
                "retryable": True,
            }
        except CloudHttpError as refused:
            reasons = (
                "; ".join(detail.message for detail in refused.error.details)
                if refused.error
                else ""
            )
            return (
                f"No report was written: LittlePress refused the request. {reasons}".strip(),
                None,
            )
        return _report_content(outcome), outcome

    return StructuredTool.from_function(
        coroutine=write_report,
        name=name,
        description=description,
        response_format="content_and_artifact",
    )


def _report_content(outcome: ReportState) -> str:
    if outcome["status"] == "ready":
        issues = outcome.get("issues") or []
        lines = [outcome.get("answer", "")]
        if issues:
            lines.append("The report notes these points to check before relying on it:")
            lines.extend(f"- {issue.get('message', '')}" for issue in issues)
        lines.append("The full report is shown to the user separately.")
        return "\n".join(line for line in lines if line)
    error = outcome.get("error") or {}
    return f"No report was written: {error.get('message', 'the run was cancelled')}"


# --- Widget ---------------------------------------------------------------------------------


class WidgetCard(TypedDict):
    """A Widget card in graph state, without the material it was made from.

    ``status`` is ``ready`` or ``failed``. A ready card holds ``artifact`` (what the browser
    renders) and what a tap is checked against: ``request_id``, ``catalog`` (from your
    ``render_target``) and ``actions`` (your declaration). A failed card holds ``error`` and
    ``retryable``, and ``request_id`` when a run was started. The question, answer, data and
    instructions are not stored, so the graph state, its streams and its interrupts carry
    none of them; the artifact holds only the values its components show.
    """

    status: Literal["ready", "failed"]
    request_id: NotRequired[str]
    catalog: NotRequired[dict[str, Any]]
    actions: NotRequired[dict[str, Any]]
    artifact: NotRequired[dict[str, Any]]
    error: NotRequired[dict[str, Any] | None]
    retryable: NotRequired[bool]


_DEFAULT_CHROME = {"frame": "card", "section_dividers": "subtle", "item_dividers": "inset"}

# The attribute that marks the functions widget_node and wait_for_action return, so a tap
# handler in any process can tell which kind of node a pending task belongs to.
_NODE_KIND = "_littlepress_node_kind"
_WAIT_NODE = "wait_for_action"
_NOT_PAUSED_AGAIN = (
    "The card's wait_for_action is scheduled but has not paused again, for example because "
    "the run stopped after the card was made or the card's state was updated. Run the graph "
    "with None so it pauses on the card again, then send the tap."
)


class _WidgetProducer:
    """Marks a ``widget_node`` function.

    ``running`` counts, per ``thread_id``, the generations of this node running in this
    process. It is extra safety for a Host that breaks per-thread serialization inside one
    process; correctness does not depend on it. An entry is removed when its count returns
    to zero, so it holds only generations in progress.
    """

    def __init__(self) -> None:
        self.running: dict[str, int] = {}


def _latest_tool_result(
    messages: Sequence[BaseMessage], *, tools: Collection[str] = ()
) -> tuple[dict[str, Any], ToolMessage] | None:
    """The latest result of one of ``tools`` (any tool, when empty) since the user's latest
    message, and its call. A failed result counts too: a card must never show an earlier,
    successful result in place of the one that just failed."""
    turn = _since_last_user_message(messages)
    for call, message in reversed(_tool_pairs(turn, with_failures=True)):
        if not tools or call["name"] in tools:
            return call, message
    return None


def _no_card(message: str, *, details: list[dict[str, str]] | None = None) -> WidgetCard:
    return {
        "status": "failed",
        "error": {
            "code": "validation",
            "message": message,
            "retryable": False,
            "details": details or [],
        },
        "retryable": False,
    }


def _invalid_widget_request(error: ValidationError) -> WidgetCard:
    """Keep field locations and contract rules without Pydantic's submitted values."""
    messages = {
        "missing_material": "At least one of answer or data must contain material.",
        "missing_question": "The question must contain text.",
        "input_size": "The parsed compact JSON exceeds 1 MiB.",
        "input_depth": "The JSON exceeds 200 container levels.",
        "string_too_long": "The text is longer than allowed.",
        "string_too_short": "The text is shorter than allowed.",
        "string_type": "This field must be text.",
        "missing": "Field required.",
        "extra_forbidden": "This field is not allowed.",
    }
    codes = {
        "missing": "missing_field",
        "extra_forbidden": "unknown_field",
        "input_depth": "data_too_deep",
    }
    details = []
    for item in error.errors(include_input=False, include_context=True, include_url=False)[:32]:
        rule = item["type"]
        path = "/".join(str(part).replace("~", "~0").replace("/", "~1") for part in item["loc"])
        code = codes.get(
            rule,
            rule
            if rule in {"missing_material", "missing_question", "input_size"}
            else "invalid_value",
        )
        message = messages.get(rule, "This field does not match the contract.")
        if rule in {"string_too_long", "string_too_short"}:
            context_key = "max_length" if rule == "string_too_long" else "min_length"
            limit = item.get("ctx", {}).get(context_key)
            if type(limit) is int:
                bound = "at most" if rule == "string_too_long" else "at least"
                message = f"The text must contain {bound} {limit} characters."
        details.append(
            {
                "code": code,
                "path": ("/" + path if path else "")[:500],
                "message": message,
            }
        )
    return _no_card("The request does not match the contract; see details.", details=details)


def _widget_request(
    *,
    request_id: str,
    question: str,
    answer: str | None,
    data: Any,
    instructions: str | None,
    actions: Mapping[str, Any],
    render_target: Mapping[str, Any],
    locale: str,
    footprint: Literal["narrow", "medium", "wide"] = "medium",
) -> GenerateRequest:
    """Build the material contract without inventing a tool call for an existing answer."""
    return GenerateRequest.model_validate(
        {
            "contract_version": CONTRACT_VERSION,
            "request_id": request_id,
            "question": question,
            "answer": answer,
            "data": data,
            "instructions": instructions,
            "actions": dict(actions),
            "render_target": dict(render_target),
            "locale": locale,
            "footprint": footprint,
            "state": "success",
            "chrome": dict(_DEFAULT_CHROME),
        }
    )


async def _generate_card(
    generator: CloudGenerator, request: GenerateRequest, attempt_key: str
) -> WidgetCard:
    async for event in generator.generate(request):
        if event.event == "completed" and event.artifact is not None:
            # Only what a tap is checked against stays with the artifact; the question,
            # answer, data and instructions never enter graph state.
            return {
                "status": "ready",
                "request_id": request.request_id,
                "catalog": request.render_target.catalog.model_dump(mode="json"),
                "actions": request.actions.model_dump(mode="json"),
                "artifact": event.artifact.model_dump(mode="json", exclude_none=True),
            }
        if event.event in {"failed", "cancelled"}:
            _failed(attempt_key)
            error = event.error
            if error is not None and error.retryable:
                raise GenerationFailedError(error, request_id=event.request_id, run_id=event.run_id)
            return {
                "status": "failed",
                "request_id": request.request_id,
                "error": error.model_dump(mode="json") if error is not None else None,
                "retryable": False,
            }
    raise GenerationFailedError(None, request_id=request.request_id, run_id="")


def widget_node(
    generator: CloudGenerator,
    *,
    question: Value[str],
    actions: Value[Mapping[str, Any]],
    render_target: Value[Mapping[str, Any]],
    locale: Value[str],
    answer: Value[str | None] | None = None,
    data: Value[Any] | None = None,
    instructions: Value[str | None] | None = None,
    tools: Collection[str] = (),
    footprint: Literal["narrow", "medium", "wide"] = "medium",
    key: str = "card",
    request_id_prefix: str = "card",
) -> Callable[[State, RunnableConfig], Awaitable[dict[str, Any]]]:
    """Generate from explicit question, existing answer, JSON data and display instructions.

    Values may be functions of graph state. When data is omitted, the latest matching tool
    result since the latest user message is a convenience source. A failed current call
    never falls back to an earlier result. An answer can produce a card without a tool.
    The card stored under ``key`` is a ``WidgetCard``: the material is sent to LittlePress
    but not stored. The attempt id remains stable after a lost response and advances only
    after a known failed run.

    Add the returned function as the node itself (``RunnableLambda`` and ``with_config``
    also work). If you wrap it in your own function, decorate the wrapper with
    ``functools.wraps``: ``resume_with_action`` recognizes this node by a mark on the
    function, and without it a stopped generation keeps taps refused until the next turn.
    """

    async def material(state: State, config: RunnableConfig) -> dict[str, Any]:
        existing_answer = (
            _resolve(cast(Value[str | None], answer), state) if answer is not None else None
        )
        if data is not None:
            material = _resolve(data, state)
        else:
            found = _latest_tool_result(state.get("messages", []), tools=tools)
            material = None
            if found is not None:
                tool_call, tool_message = found
                if tool_message.status != "error":
                    material = _tool_result_value(tool_message)
                elif not existing_answer or not existing_answer.strip():
                    return {
                        key: _no_card(
                            f"The latest {tool_call['name']} call failed, so there is no card."
                        )
                    }
            elif not existing_answer or not existing_answer.strip():
                return {
                    key: _no_card(
                        "No material was supplied for the latest question, so there is no card.",
                        details=[
                            {
                                "code": "missing_material",
                                "path": "",
                                "message": "At least one of answer or data must contain material.",
                            }
                        ],
                    )
                }
        # Resolve application callbacks outside the validation handler: their failures
        # must remain visible to the application's own error handling.
        resolved_question = _resolve(question, state)
        resolved_instructions = (
            _resolve(cast(Value[str | None], instructions), state)
            if instructions is not None
            else None
        )
        resolved_actions = _resolve(actions, state)
        resolved_target = _resolve(render_target, state)
        resolved_locale = _resolve(locale, state)
        request_id, attempt_key = _attempt(request_id_prefix, config)
        try:
            request = _widget_request(
                request_id=request_id,
                question=resolved_question,
                answer=existing_answer,
                data=material,
                instructions=resolved_instructions,
                actions=resolved_actions,
                render_target=resolved_target,
                locale=resolved_locale,
                footprint=footprint,
            )
        except ValidationError as error:
            return {key: _invalid_widget_request(error)}
        return {key: await _generate_card(generator, request, attempt_key)}

    producer = _WidgetProducer()

    async def present(state: State, config: RunnableConfig) -> dict[str, Any]:
        thread = str((config.get("configurable") or {}).get("thread_id", ""))
        producer.running[thread] = producer.running.get(thread, 0) + 1
        try:
            return await material(state, config)
        finally:
            remaining = producer.running[thread] - 1
            if remaining:
                producer.running[thread] = remaining
            else:
                del producer.running[thread]

    # Lets resume_with_action recognize this node in any process (see _new_turn_blocker).
    setattr(present, _NODE_KIND, producer)
    return present


def wait_for_action(
    *, key: str = "card", action_key: str = "action"
) -> Callable[[State], dict[str, Any]]:
    """A node that pauses the graph until the user taps a button on the card under ``key``.

    It calls LangGraph's ``interrupt`` with ``{"type": "littlepress.widget", "card": ...}``,
    where the card holds only ``status`` and ``artifact``. ``resume_with_action`` continues
    it with the checked ``ActionEvent``, which this node stores under ``action_key`` as JSON.
    A card that failed does not pause: the action is ``None``. Keep this node apart from ``widget_node``: LangGraph runs a paused node again
    from its start when it resumes, and generating the card twice would cost twice.
    """

    def wait(state: State) -> dict[str, Any]:
        card = state.get(key)
        if not card or card.get("status") != "ready":
            return {action_key: None}
        # The interrupt carries what the browser renders; resume_with_action reads the
        # action declaration from the card in graph state.
        display = {"status": "ready", "artifact": card["artifact"]}
        event = interrupt({"type": _WIDGET_INTERRUPT, "card": display})
        return {action_key: event}

    setattr(wait, _NODE_KIND, _WAIT_NODE)
    return wait


_DECLARATION = ("request_id", "catalog", "actions")


def attach_card(host: HostBridge, card: Mapping[str, Any]) -> Any:
    """The ``SurfaceHostBridge`` for a ready card: checks taps against its declared actions."""
    if card.get("status") != "ready" or "artifact" not in card:
        raise HostActionError("This card was not generated, so it has no buttons.")
    if any(field not in card for field in _DECLARATION):
        # A card stored by an earlier preview kept the whole request instead.
        raise HostActionError(
            "This card has no stored action declaration (request_id, catalog and actions), "
            "for example because an earlier version of littlepress_integrations stored it. "
            "Generate the card again before it can take taps."
        )
    return host._attach_declared(
        request_id=card["request_id"],
        catalog=card["catalog"],
        actions=card["actions"],
        artifact=card["artifact"],
    )


def _cards_in(values: Any) -> list[Mapping[str, Any]]:
    """Every ready ``WidgetCard`` among the state's top-level values.

    A card without its action declaration is included too, so a tap on it gets
    ``attach_card``'s explanation instead of "no card".
    """
    if not isinstance(values, Mapping):
        return []
    return [
        value
        for value in values.values()
        if isinstance(value, Mapping)
        and value.get("status") == "ready"
        and isinstance(value.get("artifact"), Mapping)
    ]


def _action_message(event: ActionEvent) -> dict[str, Any]:
    """The default next turn after a tap on a card the graph no longer waits for: one user
    message that says which button was tapped and with what payload."""
    text = json.dumps(
        {"action": event.action_name, "payload": event.payload, "item_id": event.item_id},
        ensure_ascii=False,
    )
    return {
        "messages": [
            HumanMessage(
                content=f"I tapped a button on the card: {text}",
                additional_kwargs={"littlepress_action": event.model_dump(mode="json")},
            )
        ]
    }


# One lock per graph and thread, so two taps on the same conversation are handled one after
# the other: otherwise both could read "paused on this card" and both resume it. Weak values
# drop a lock once no tap holds or waits for it.
_tap_locks: weakref.WeakValueDictionary[tuple[int, str], asyncio.Lock] = (
    weakref.WeakValueDictionary()
)


class _HeldConversation:
    """A conversation lock inherited through copied async contexts."""

    __slots__ = ("active", "key")

    def __init__(self, key: tuple[int, str]) -> None:
        self.key = key
        self.active = True


# A node of the graph run that resume_with_action started inherits this context, so a
# nested tap is refused instead of waiting for its caller's lock. asyncio tasks copy the
# context and may outlive that call. Their holder is the same mutable object, which becomes
# inactive when the call releases the lock.
_held_locks: ContextVar[tuple[_HeldConversation, ...]] = ContextVar(
    "littlepress_held_locks", default=()
)


@asynccontextmanager
async def _conversation(graph: Any, config: Mapping[str, Any]) -> AsyncIterator[None]:
    """Hold the conversation's tap lock; refuse a tap sent from inside a run that holds it."""
    thread = str((config.get("configurable") or {}).get("thread_id", ""))
    key = (id(graph), thread)
    if any(held.active and held.key == key for held in _held_locks.get()):
        raise HostActionError(
            "resume_with_action cannot be called from inside the graph run it started for "
            "the same conversation: that call holds the conversation until the run ends. Do "
            "the work after the call returns."
        )
    lock = _tap_locks.get(key)
    if lock is None:
        lock = asyncio.Lock()
        _tap_locks[key] = lock
    async with lock:
        active = tuple(held for held in _held_locks.get() if held.active)
        held = _HeldConversation(key)
        token = _held_locks.set((*active, held))
        try:
            yield
        finally:
            held.active = False
            _held_locks.reset(token)


async def resume_with_action(
    graph: Any,
    config: Mapping[str, Any],
    *,
    host: HostBridge,
    surface_id: str,
    action_name: str,
    payload: Mapping[str, Any],
    item_id: str | None = None,
    invocation_id: str | None = None,
    new_turn: Callable[[ActionEvent], Any] = _action_message,
) -> Any:
    """Send a tap from your UI back into the graph with ``thread_id`` in ``config``.

    The tap is checked first: the action must be one you declared for that card and its
    payload must match your ``payload_schema``; otherwise ``HostActionError`` is raised and
    the graph is not touched. Then:

    - the graph is paused at ``wait_for_action`` on this card: it resumes there
      (``Command(resume=...)``) with the ``ActionEvent``;
    - the flow has ended, or all that is left is a ``widget_node`` generation that stopped
      (its call was cancelled or its process ended) or nodes that failed: the tap starts a
      new turn, ``new_turn(event)``, by default one user message describing the tap. Like
      any new input, the new turn drops that unfinished work;
    - anything else is refused, so that work or pause is not lost: a pause on something else
      (another card, an approval of your own), two cards paused at once (LangGraph would
      continue only after both were tapped), a ``wait_for_action`` that is scheduled but not
      paused yet, a graph compiled with breakpoints, or any other node that has not
      finished.

    These rules read only the checkpoint and the compiled graph, so every process gives the
    same answer. They rely on the Host running one operation at a time for each
    ``thread_id`` (new messages, cancellation and taps) across all of its processes: a
    scheduled generation is then one that stopped, not one still running elsewhere. Taps
    through one graph object take a lock per ``thread_id`` in this process; other graph
    objects and other processes need one process per conversation or a lock of your own.
    Calling it from inside a node of the run it started for the same conversation raises
    ``HostActionError`` at once instead of waiting for that lock. A background asyncio task
    created by the node is also refused if it calls before the outer call returns, even if
    the node does not await the task. After the outer call returns, the task uses the normal
    conversation lock.

    This check relies on Python context propagation. LangGraph's synchronous nodes and
    ``asyncio.to_thread`` copy the context; ``loop.run_in_executor`` does not automatically.
    Use ``asyncio.to_thread`` so the check still applies to thread work. With
    ``run_in_executor``, capture the context in the calling task before dispatch with
    ``contextvars.copy_context()``, then pass its ``run`` method to the executor. A thread
    callback that loses the context and waits for a same-conversation tap through
    ``asyncio.run_coroutine_threadsafe(...).result()`` can wait for its own lock indefinitely.
    Handle taps outside node callbacks, after the outer call returns.

    After cancelling a call, await it before sending a tap. A breakpoint passed
    to a single ``invoke`` call is not saved in the checkpoint, so a pause it makes before a
    ``widget_node`` looks like a stopped generation. ``surface_id`` comes from the card your
    UI rendered (``artifact.surface_id``); a card the state no longer holds is refused. Pass
    a stable ``invocation_id`` per tap when a repeated tap must not run twice, and
    de-duplicate it in your own storage.
    """
    invocation = ActionInvocation(
        action_name=action_name,
        payload=dict(payload),
        invocation_id=invocation_id,
        item_id=item_id,
    )
    thread = str((config.get("configurable") or {}).get("thread_id", ""))
    async with _conversation(graph, config):
        snapshot = await graph.aget_state(config, subgraphs=True)
        tasks = _pending_tasks(graph, snapshot)
        if any(
            isinstance(pending.kind, _WidgetProducer) and pending.kind.running.get(thread)
            for pending in tasks
        ):
            raise HostActionError(
                "A Widget generation for this conversation is still running in this process. "
                "Wait for it, or cancel it and await the call, before sending a tap on an "
                "earlier card."
            )
        if _stale_interrupts(snapshot, tasks):
            raise HostActionError(_NOT_PAUSED_AGAIN)
        pending = list(snapshot.interrupts)
        cards = [
            (interrupt_, interrupt_.value["card"])
            for interrupt_ in pending
            if isinstance(interrupt_.value, Mapping)
            and interrupt_.value.get("type") == _WIDGET_INTERRUPT
        ]
        if len(cards) > 1:
            raise HostActionError(
                f"{len(cards)} cards are waiting at once in this conversation; "
                "resume_with_action handles one paused card at a time."
            )
        if cards and cards[0][1].get("artifact", {}).get("surface_id") == surface_id:
            interrupt_, display = cards[0]
            card = _server_card(snapshot, display)
            if card is None:
                raise HostActionError(
                    "The graph state no longer holds the card this conversation is paused on, "
                    "so the tap cannot be checked against its actions."
                )
            event = attach_card(host, card).create_action_event(invocation)
            return await graph.ainvoke(
                Command(resume={interrupt_.id: event.model_dump(mode="json")}), config
            )
        if pending:
            # A new turn now would drop that pause: the card or approval would wait forever.
            raise HostActionError(
                f"The conversation is waiting on something else, not on card {surface_id}."
            )
        blocker = _new_turn_blocker(snapshot, tasks)
        if blocker is not None:
            raise HostActionError(blocker)
        for card in _snapshot_cards(snapshot):
            if card["artifact"].get("surface_id") == surface_id:
                event = attach_card(host, card).create_action_event(invocation)
                return await graph.ainvoke(new_turn(event), config)
        raise HostActionError(f"No card {surface_id} in this conversation; it cannot take a tap.")


def _node_kind(runnable: Any, seen: set[int] | None = None) -> Any:
    """The marker ``widget_node`` or ``wait_for_action`` put on a node's function, or None.

    It is found through LangGraph's node wrapper and Runnable wrappers such as
    ``RunnableLambda`` and ``with_config``. A subgraph is not looked into: its own
    checkpoint describes its tasks.
    """
    seen = set() if seen is None else seen
    if runnable is None or id(runnable) in seen or isinstance(runnable, Pregel):
        return None
    seen.add(id(runnable))
    kind = getattr(runnable, _NODE_KIND, None)
    if kind is not None:
        return kind
    for attribute in ("bound", "func", "afunc", "__wrapped__"):
        found = _node_kind(getattr(runnable, attribute, None), seen)
        if found is not None:
            return found
    return None


class _Pending(NamedTuple):
    """A task the checkpoint still has to run."""

    owner: Any  # the compiled graph the task's node belongs to
    task: Any
    kind: Any  # the node's marker, or None


def _pending_tasks(graph: Any, snapshot: Any) -> list[_Pending]:
    """Every task the checkpoint still has to run. A subgraph task that has started is
    replaced by its own pending tasks."""
    nodes = getattr(graph, "nodes", None)
    nodes = nodes if isinstance(nodes, Mapping) else {}
    found: list[_Pending] = []
    for task in getattr(snapshot, "tasks", ()):
        node = nodes.get(task.name)
        child = getattr(task, "state", None)
        if not task.error and getattr(child, "tasks", None):
            subgraphs = getattr(node, "subgraphs", None) or ()
            found.extend(_pending_tasks(subgraphs[0] if subgraphs else None, child))
        else:
            found.append(_Pending(graph, task, _node_kind(node)))
    return found


def _stale_interrupts(snapshot: Any, tasks: list[_Pending]) -> bool:
    """Whether the snapshot shows an interrupt no pending task holds any more.

    A parent graph keeps a subgraph's interrupt until it runs again, also after the
    subgraph's state was updated (``update_state``). Resuming that interrupt would re-pause the
    graph and drop the tap.
    """
    live = {
        interrupt_.id for pending in tasks for interrupt_ in getattr(pending.task, "interrupts", ())
    }
    return any(interrupt_.id not in live for interrupt_ in getattr(snapshot, "interrupts", ()))


def _has_breakpoints(graph: Any, node: str) -> bool:
    """Whether a graph compiled with ``interrupt_before`` / ``interrupt_after`` may be paused
    at a breakpoint while ``node`` is scheduled. The checkpoint does not record which
    breakpoint stopped it, so any breakpoint after a node counts."""
    before = getattr(graph, "interrupt_before_nodes", None) or ()
    after = getattr(graph, "interrupt_after_nodes", None) or ()
    return before == "*" or node in before or bool(after)


def _new_turn_blocker(snapshot: Any, tasks: list[_Pending]) -> str | None:
    """Why a tap may not start a new turn while the graph is not paused, or None.

    ``tasks`` is ``_pending_tasks`` of the snapshot. Only the checkpoint and the compiled
    graph are read, so the answer holds in any process, given that the Host serializes each
    thread's operations.
    """
    if getattr(snapshot, "next", ()) and not getattr(snapshot, "tasks", ()):
        return (
            "The conversation has scheduled nodes that resume_with_action cannot inspect. "
            "Resume or finish them before sending a tap."
        )
    for owner, task, kind in tasks:
        if task.error:
            continue  # a failed node: the new turn drops it, as any new input does
        if isinstance(kind, _WidgetProducer):
            if _has_breakpoints(owner, task.name):
                return (
                    f"The graph is compiled with breakpoints, so node {task.name} may be "
                    "paused at one rather than stopped. Resume the graph before sending a tap."
                )
            continue  # a Widget generation that stopped: the new turn replaces it
        if kind == _WAIT_NODE:
            return _NOT_PAUSED_AGAIN
        unfinished = f"Node {task.name} is scheduled and has not finished."
        node = (getattr(owner, "nodes", None) or {}).get(task.name)
        if _calls_widget_node(node):
            return (
                f"{unfinished} It calls a widget_node function, but a plain wrapper hides "
                "it, so a stopped generation cannot be told apart from other work. Add the "
                "widget_node result as the node itself, or wrap it with functools.wraps. "
                "Until then, resume or finish the node before sending a tap."
            )
        return (
            f"{unfinished} Resume or finish it before sending a tap: a tap starts a new turn "
            "only after the flow ended, a Widget generation stopped, or a node failed."
        )
    return None


def _calls_widget_node(runnable: Any, seen: set[int] | None = None) -> bool:
    """Whether an unmarked node function refers to a ``widget_node`` function, through its
    closure or a module-level name. Only used to explain a refusal: such a wrapper may do
    other work too, so it is never treated as a generation."""
    seen = set() if seen is None else seen
    if runnable is None or id(runnable) in seen or isinstance(runnable, Pregel):
        return False
    seen.add(id(runnable))
    referenced: list[Any] = []
    for cell in getattr(runnable, "__closure__", None) or ():
        try:
            referenced.append(cell.cell_contents)
        except ValueError:  # a cell not assigned yet
            continue
    module = getattr(runnable, "__globals__", None) or {}
    names = getattr(getattr(runnable, "__code__", None), "co_names", ())
    referenced.extend(module[name] for name in names if name in module)
    if any(isinstance(_marker(value), _WidgetProducer) for value in referenced):
        return True
    return any(
        _calls_widget_node(getattr(runnable, attribute, None), seen)
        for attribute in ("bound", "func", "afunc", "__wrapped__")
    )


def _marker(value: Any) -> Any:
    try:
        return getattr(value, _NODE_KIND, None)
    except Exception:  # an object whose attribute lookup fails in its own way
        return None


def _snapshot_cards(snapshot: Any) -> list[Mapping[str, Any]]:
    """Find cards in a snapshot and hydrated LangGraph subgraph task snapshots."""
    cards = _cards_in(getattr(snapshot, "values", {}))
    for task in getattr(snapshot, "tasks", ()):
        child = getattr(task, "state", None)
        if hasattr(child, "values") and hasattr(child, "tasks"):
            cards.extend(_snapshot_cards(child))
    return cards


def _server_card(snapshot: Any, display: Mapping[str, Any]) -> Mapping[str, Any] | None:
    identity = display.get("artifact", {})
    matches = [
        card
        for card in _snapshot_cards(snapshot)
        if all(
            card["artifact"].get(field) == identity.get(field)
            for field in ("request_id", "run_id", "surface_id")
        )
    ]
    if not matches:
        return None
    latest = max(card["artifact"].get("revision", 0) for card in matches)
    candidates = [card for card in matches if card["artifact"].get("revision", 0) == latest]
    # The same card can occur at both parent and child boundaries. Distinct records
    # with the same correlation and revision are ambiguous and cannot authorize a tap.
    selected = candidates[0]
    if any(card != selected for card in candidates[1:]):
        return None
    return selected


def _widget_interrupts(interrupts: Any) -> list[Any]:
    return [
        interrupt_
        for interrupt_ in interrupts
        if isinstance(interrupt_.value, Mapping)
        and interrupt_.value.get("type") == _WIDGET_INTERRUPT
        and isinstance(interrupt_.value.get("card"), Mapping)
    ]


def pending_card(snapshot: Any) -> WidgetCard | None:
    """The card a paused graph waits on, from graph state, or ``None``.

    The interrupt names the card; the ``WidgetCard`` with its latest revision is read from
    the state, so a card updated in the state while paused is returned as updated. Fetch the snapshot
    with ``get_state(config, subgraphs=True)`` for nested graphs. ``ValueError`` is raised
    when several cards are paused at once (parallel branches), as there is no single answer;
    ``resume_with_action`` refuses taps in that state too.
    """
    paused = _widget_interrupts(getattr(snapshot, "interrupts", ()))
    if len(paused) > 1:
        raise ValueError(
            f"{len(paused)} cards are paused at once in this conversation, so there is no "
            "single pending card. Read each card from the state key its widget_node writes."
        )
    if not paused:
        return None
    return _server_card(snapshot, paused[0].value["card"])  # type: ignore[return-value]


# --- Answer --------------------------------------------------------------------------------

#: The ``type`` of every frame ``answer_node`` writes to LangGraph's ``custom`` stream.
ANSWER_FRAME = "littlepress.answer"
#: Tags on the model call, so a ``messages`` stream can tell LP-MDX text from a plain answer.
ANSWER_TAG = "littlepress.answer"
LPMDX_TAG = "littlepress.answer.lp-mdx"
HOST_TAG = "littlepress.answer.host"


class AnswerTurn(TypedDict):
    """One answer turn in graph state, as plain JSON a checkpointer can save.

    ``enabled`` is the switch's value for this turn; the prompt and the display both followed
    it. ``rendered_by`` says how to show the turn, now and in history: ``littlepress`` means
    draw ``artifact`` (the final ``SurfaceArtifact``; its ``scripts`` hold the compiled program
    of each script block, to serve by ``asset_key``); ``host`` means show ``text`` as you show
    any answer, because the switch was off or, with ``error``, because LittlePress could not
    compile it. ``text`` is what the model wrote. ``turn_id`` names the turn: it is the id of
    the ``AIMessage`` the node added (``message_id``) and stays the same when a ``RetryPolicy``
    runs the node again; ``surface_id`` is the surface of the attempt that succeeded.
    """

    enabled: bool
    rendered_by: Literal["littlepress", "host"]
    turn_id: str
    surface_id: str
    message_id: str
    text: str
    artifact: NotRequired[dict[str, Any]]
    error: NotRequired[dict[str, Any]]


class _TurnStart(NamedTuple):
    """What the first attempt of a turn fixed, for the attempts after it."""

    enabled: bool
    attempts: int


# The switch value of each answer turn still running in this process, by graph task. A
# RetryPolicy runs the node again in the same task (the same ``checkpoint_ns``), so a retry
# finds the value its first attempt used, whatever the switch says by then. An entry is
# removed when its turn ends; the oldest go first past the limit, so failed turns do not pile up.
_answer_turns: dict[str, _TurnStart] = {}
_MAX_ANSWER_TURNS = 1024

# A surface id is ``<prefix>_<turn>.a<attempt><random>``: the turn is 12 hex digits, the
# attempt two digits (its count modulo 100) and the random part 8 hex digits, so the suffix
# is always 25 characters and the prefix may take the rest of the contract's 160.
_TURN_DIGITS = 12
_ID_SUFFIX = len(f"_{'0' * _TURN_DIGITS}.a00{'0' * 8}")
#: The longest ``surface_id_prefix`` ``answer_node`` takes.
MAX_ANSWER_PREFIX_LENGTH = 160 - _ID_SUFFIX
_PREFIX = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]*")


def _turn_key(config: RunnableConfig | None) -> str:
    configurable = (config or {}).get("configurable") or {}
    task = str(configurable.get("checkpoint_ns") or "")
    if not task:
        return ""
    key = sha256(f"{configurable.get('thread_id', '')}|{task}".encode()).hexdigest()
    return key[:_TURN_DIGITS]


def _stream_writer() -> Callable[[Any], None]:
    """LangGraph's ``custom`` stream writer, or one that drops frames outside a graph."""
    try:
        from langgraph.config import get_stream_writer

        writer: Callable[[Any], None] = get_stream_writer()
        return writer
    except RuntimeError:
        return lambda _frame: None


def _text(chunk: Any) -> str:
    """The text of a model chunk: text blocks only, not reasoning or tool calls."""
    if isinstance(chunk, BaseMessage):
        return chunk.text
    return chunk if isinstance(chunk, str) else ""


def _with_section(messages: Sequence[BaseMessage], section: str) -> list[BaseMessage]:
    """``messages`` with ``section`` in the system prompt, keeping a single system message.

    A leading system message of your own stays first; the section follows its text.
    """
    if messages and isinstance(messages[0], SystemMessage):
        first = messages[0]
        content: str | list[Any]
        if isinstance(first.content, str):
            content = f"{first.content.rstrip()}\n\n{section}" if first.content.strip() else section
        else:
            content = [*first.content, {"type": "text", "text": section}]
        return [first.model_copy(update={"content": content}), *messages[1:]]
    return [SystemMessage(content=section), *messages]


def _final_message(chunks: list[Any]) -> AIMessage:
    """The model's whole message from the chunks it streamed."""
    if not chunks:
        return AIMessage(content="")
    if all(isinstance(chunk, AIMessageChunk) for chunk in chunks):
        whole: AIMessageChunk = chunks[0]
        for chunk in chunks[1:]:
            whole = whole + chunk
        message = message_chunk_to_message(whole)
        return message if isinstance(message, AIMessage) else AIMessage(content=message.content)
    last = chunks[-1]
    if isinstance(last, AIMessage):
        return last
    return AIMessage(content="".join(_text(chunk) for chunk in chunks))


def answer_node(
    model: Runnable[LanguageModelInput, Any],
    compiler: AnswerCompiler,
    *,
    locale: Value[str],
    enabled: Value[bool] = True,
    guide: str | None = None,
    instructions: Value[str | None] | None = None,
    actions: Value[Sequence[AnswerAction | Mapping[str, Any]] | None] | None = None,
    data: Value[Mapping[str, Any] | None] | None = None,
    exports: Value[Sequence[str] | None] | None = None,
    sources: Value[Sequence[AnswerSource | Mapping[str, Any]] | None] | None = None,
    entities: Value[Sequence[AnswerEntity | Mapping[str, Any]] | None] | None = None,
    messages_key: str = "messages",
    key: str = "answer",
    surface_id_prefix: str = "answer",
    min_interval: float = DEFAULT_ANSWER_INTERVAL_SECONDS,
) -> Callable[[State, RunnableConfig], Awaitable[dict[str, Any]]]:
    """A node in which your chat model writes the answer to the conversation so far.

    ``enabled`` (a value or a function of the state) is read once per turn, by the turn's first
    attempt, and that one value decides both the prompt and the display, which
    ``AnswerTurn.enabled`` records. A ``RetryPolicy`` attempt of the same turn uses the value
    the first attempt read, not the switch's value by then. Make the switch a function of the
    turn's input (``lambda state: state["lpmdx"]``, set when you start the turn): the input
    is the same on every attempt, and also when a graph stopped in another process is resumed,
    where this process's memory of the first attempt is gone.

    - On: the model's system prompt gets the LP-MDX authoring guide followed by your section
      (``instructions``, ``actions``, the keys of ``data`` and the ``exports`` paths a
      ``<download>`` may offer, see ``answer_system_prompt``), and its text streams through
      ``AnswerStream`` with ``format="lp-mdx"`` and the same ``actions``, ``data`` and
      ``exports``. Each snapshot and
      update goes to LangGraph's ``custom`` stream as ``{"type": "littlepress.answer", "event":
      "snapshot" | "update", "turn_id", "surface_id", "artifact" | "update"}``; a snapshot
      that brings a script block carries its program in ``artifact["scripts"]``, so store those
      before you forward the frame. The turn is ``rendered_by="littlepress"`` with the final ``artifact``.
    - Off: the model gets the conversation as it is, nothing is compiled, and the turn is
      ``rendered_by="host"``: show its ``text`` as you show any answer.

    When the answer cannot be compiled (or the guide cannot be read), the turn falls back to
    ``rendered_by="host"`` with ``error``, and the model's text is kept; the ``custom`` stream
    then gets ``{"event": "host_rendered", "turn_id", "surface_id", "text"}`` so the app
    replaces what it drew with the text. Off turns end with the same frame. A failure of the
    model itself is raised, for your ``RetryPolicy``.

    Show one answer per ``turn_id``. Every attempt of a turn has the same ``turn_id`` and its
    own ``surface_id`` (``<turn_id>.a<two-digit attempt><8 random hex digits>``), so a frame
    of a later attempt replaces what the earlier attempt drew in that place; never add it as a
    second answer. ``surface_id_prefix`` starts every id and takes up to
    ``MAX_ANSWER_PREFIX_LENGTH`` (135) characters; a longer one is refused here.

    The node adds the model's ``AIMessage`` to ``messages_key`` (its id is the ``turn_id``,
    and ``additional_kwargs["littlepress_answer"]`` says how it is shown) and stores the
    ``AnswerTurn`` under ``key``. ``guide`` is the text of ``get_authoring_guide()``; without
    it the node reads it from ``compiler`` on the first turn that is on, and keeps it. The
    model call is tagged ``littlepress.answer`` plus ``littlepress.answer.lp-mdx`` or
    ``littlepress.answer.host``, so a ``messages`` stream can leave LP-MDX text out. Run the
    graph asynchronously (``ainvoke``, ``astream``).
    """
    if len(surface_id_prefix) > MAX_ANSWER_PREFIX_LENGTH or not _PREFIX.fullmatch(
        surface_id_prefix
    ):
        raise ValueError(
            f"surface_id_prefix must be 1 to {MAX_ANSWER_PREFIX_LENGTH} letters, digits, '.', "
            "'_', ':' or '-', starting with a letter or digit: the node adds 25 characters and "
            "a surface id has at most 160."
        )
    if guide is None and not callable(getattr(compiler, "get_authoring_guide", None)):
        raise TypeError("Pass guide=..., or a compiler with get_authoring_guide().")
    known_guide = guide

    async def read_guide() -> str:
        nonlocal known_guide
        if known_guide is None:
            known_guide = str(await compiler.get_authoring_guide())  # type: ignore[attr-defined]
        return known_guide

    async def answer(state: State, config: RunnableConfig) -> dict[str, Any]:
        task = _turn_key(config)
        started = _answer_turns.pop(task, None) if task else None
        if started is None:
            started = _TurnStart(enabled=bool(_resolve(enabled, state)), attempts=0)
        started = started._replace(attempts=started.attempts + 1)
        if task:
            _answer_turns[task] = started  # kept (and moved last) until the turn ends
            while len(_answer_turns) > _MAX_ANSWER_TURNS:
                del _answer_turns[next(iter(_answer_turns))]
        # When the attempt raises, the entry stays for the RetryPolicy's next attempt.
        result = await attempt(state, config, started, task or uuid4().hex[:_TURN_DIGITS])
        _answer_turns.pop(task, None)
        return result

    async def attempt(
        state: State, config: RunnableConfig, started: _TurnStart, task: str
    ) -> dict[str, Any]:
        on = started.enabled
        messages = list(state.get(messages_key) or [])
        turn_id = f"{surface_id_prefix}_{task}"
        # Unique per attempt, also after a resume in another process starts counting again: an
        # app that showed an earlier attempt takes this one as a new surface, not a late one.
        surface_id = f"{turn_id}.a{started.attempts % 100:02d}{uuid4().hex[:8]}"
        write = _stream_writer()
        turn: dict[str, Any] = {
            "enabled": on,
            "turn_id": turn_id,
            "surface_id": surface_id,
            "message_id": turn_id,
        }
        declared: list[AnswerAction] = []
        material: dict[str, Any] | None = None
        offered: list[str] = []
        declared_sources: list[AnswerSource] = []
        declared_entities: list[AnswerEntity] = []
        section: str | None = None
        if on:
            resolved = (
                _resolve(cast(Value[Sequence[Any] | None], actions), state)
                if actions is not None
                else None
            )
            declared = [
                item if isinstance(item, AnswerAction) else AnswerAction.model_validate(item)
                for item in resolved or []
            ]
            found = (
                _resolve(cast(Value[Mapping[str, Any] | None], data), state)
                if data is not None
                else None
            )
            material = dict(found) if found is not None else None
            offered = _export_paths(
                _resolve(cast(Value[Sequence[str] | None], exports), state)
                if exports is not None
                else None
            )
            resolved_sources = (
                _resolve(cast(Value[Sequence[Any] | None], sources), state)
                if sources is not None
                else None
            )
            declared_sources = [
                item if isinstance(item, AnswerSource) else AnswerSource.model_validate(item)
                for item in resolved_sources or []
            ]
            resolved_entities = (
                _resolve(cast(Value[Sequence[Any] | None], entities), state)
                if entities is not None
                else None
            )
            declared_entities = [
                item if isinstance(item, AnswerEntity) else AnswerEntity.model_validate(item)
                for item in resolved_entities or []
            ]
            told = (
                _resolve(cast(Value[str | None], instructions), state)
                if instructions is not None
                else None
            )
            try:
                section = answer_system_prompt(
                    await read_guide(),
                    instructions=told,
                    actions=declared,
                    data=material,
                    exports=offered,
                    sources=declared_sources,
                    entities=declared_entities,
                )
            except Exception as exc:  # the guide is not readable: answer as the Host would
                turn["error"] = {"code": "guide_unavailable", "message": str(exc)}
        lpmdx = section is not None
        prompt = _with_section(messages, section) if section is not None else messages
        stream: AnswerStream | None = None
        if lpmdx:
            stream = AnswerStream(
                compiler=compiler,
                surface_id=surface_id,
                locale=_resolve(locale, state),
                format="lp-mdx",
                actions=declared or None,
                data=material,
                exports=offered or None,
                sources=declared_sources or None,
                entities=declared_entities or None,
                min_interval=min_interval,
            )

            def snapshot(artifact: SurfaceArtifact) -> None:
                frame = artifact.model_dump(mode="json", exclude_none=True)
                write(
                    {
                        "type": ANSWER_FRAME,
                        "event": "snapshot",
                        "turn_id": turn_id,
                        "surface_id": surface_id,
                        "artifact": frame,
                    }
                )

            def update(change: SurfaceUpdate) -> None:
                frame = change.model_dump(mode="json", exclude_none=True)
                write(
                    {
                        "type": ANSWER_FRAME,
                        "event": "update",
                        "turn_id": turn_id,
                        "surface_id": surface_id,
                        "update": frame,
                    }
                )

            stream.on_snapshot(snapshot)
            stream.on_update(update)
        tagged = model.with_config(tags=[ANSWER_TAG, LPMDX_TAG if lpmdx else HOST_TAG])
        chunks: list[Any] = []
        try:
            async for chunk in tagged.astream(prompt, config):
                chunks.append(chunk)
                piece = _text(chunk)
                if stream is not None and piece:
                    stream.append(piece)
            message = _final_message(chunks)
            text = message.text
            artifact: SurfaceArtifact | None = None
            if stream is not None:
                try:
                    artifact = await stream.finish()
                except Exception as exc:  # compiling failed: the Host shows the text
                    turn["error"] = {"code": "compile_failed", "message": str(exc)}
        finally:
            # After finish() this only drops the listeners; on a model failure it stops compiling.
            if stream is not None:
                stream.cancel()
        turn["text"] = text
        if artifact is not None:
            turn["rendered_by"] = "littlepress"
            turn["artifact"] = artifact.model_dump(mode="json", exclude_none=True)
        else:
            turn["rendered_by"] = "host"
            write(
                {
                    "type": ANSWER_FRAME,
                    "event": "host_rendered",
                    "turn_id": turn_id,
                    "surface_id": surface_id,
                    "text": text,
                }
            )
        marker = {
            "turn_id": turn_id,
            "surface_id": surface_id,
            "enabled": on,
            "rendered_by": turn["rendered_by"],
        }
        reply = message.model_copy(
            update={
                "id": turn_id,
                "additional_kwargs": {**message.additional_kwargs, "littlepress_answer": marker},
            }
        )
        return {messages_key: [reply], key: cast(AnswerTurn, turn)}

    return answer


__all__ = [
    "ANSWER_FRAME",
    "MAX_ANSWER_PREFIX_LENGTH",
    "ANSWER_TAG",
    "HOST_TAG",
    "LPMDX_TAG",
    "REPORT_TOOL_DESCRIPTION",
    "AnswerTurn",
    "GenerationFailedError",
    "ReportState",
    "WidgetCard",
    "answer_node",
    "attach_card",
    "is_retryable",
    "pending_card",
    "report_node",
    "report_tool",
    "resume_with_action",
    "route_report",
    "tool_results",
    "wait_for_action",
    "widget_node",
]
