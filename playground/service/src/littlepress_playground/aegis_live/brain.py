"""LangGraph text agent ("brain") behind the realtime voice frontend.

The server constructs ``Brain(primary, fallback)`` from ``config.Settings`` and invokes
``turn()`` / ``ui_event()`` under a per-session lock. This module never reads ``.env``.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Sequence
import json
import math
import time
from typing import Annotated, Any, TypedDict

from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, AnyMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_core.tools import BaseTool, StructuredTool
from langchain_openai import ChatOpenAI
from langgraph.graph import END, START, StateGraph
from langgraph.graph.message import add_messages
from pydantic import BaseModel, Field, SecretStr

from littlepress_playground.aegis_live.config import CHAT_SECONDS, ChatModel, chat_models
from littlepress_playground.aegis_live.profiles import Profile
from littlepress_playground.aegis_live.search import SearchResult, web_search
from littlepress_playground.aegis_live.session import MAX_VALUE_CHARS, TurnContext

MAX_HISTORY_ITEMS = 24
# Web searches one turn may make (each is a paid call), and answers remembered across sessions.
MAX_LOOKUPS_PER_TURN = 3
MAX_SEARCH_CACHE = 256
MAX_TOOL_ROUNDS = 4
DEFAULT_UI_EVENT_COOLDOWN_S = 2.5
STEP_ECHO_WINDOW_S = 2.0

TURN_SYSTEM_PROMPT = """You are the text agent ("brain") behind a realtime voice frontend. The user talks to the voice frontend; you think, look up data, compute exact numbers, and launch interactive Aegis UIs when helpful.

Rules:
1. Language: automatically detect the language of the user's latest request (English or Chinese) and reply in that exact language. When calling `generate_ui`, write `request` in the user's language and state that all visible UI text and labels must use that language.
2. Brevity: your reply will be spoken aloud by the voice frontend, so keep it natural and concise (1–3 short sentences, no Markdown headings or bullet lists).
3. Screens first: the user is looking at a screen next to the conversation. Call `generate_ui` for every request where a picture, diagram, steps, numbers, a comparison or something to tap would help, which is most requests: not only "build / show / draw / simulate / visualize / play" (a calculator, simulation, chart, explainer, game, etc.) but also plain questions such as "why is my phone silent?" or "how do I ...", even when the user did not ask to see anything. Answer in words only for small talk, a simple yes/no, a follow-up about the screen already shown, or when the user asks for words only ("just tell me", "不用画"); turning the page or changing a value on the screen already shown is done on that screen, not with a new one. When you call `generate_ui`:
   - Put clear interaction goals, visual details, and which quantities should be adjustable (described in plain words) in `request`.
   - Put key starting numbers or fetched/computed data in `context`. Do NOT invent or prescribe input variable names (especially never non-ASCII/Chinese variable names) — the UI generator chooses English identifiers itself.
   - IMPORTANT FOR LATENCY: if the user asks for BOTH a lookup/calculation (`lookup_weather` or `calculate_mortgage`) AND an interactive UI, emit `generate_ui` IN PARALLEL in the very first tool-calling turn alongside the calculation/lookup tool (the host runs local tools first and attaches their exact outputs to `generate_ui.context`).
   - When a screen is shown and the user wants something on it changed, added, removed or restyled ("add a 6-hour forecast", "make it blue", "also show the total"), call `revise_ui` instead: it changes that screen and keeps the rest. To set one of its adjustable inputs ("make the length 2 m", "switch to °F"), call `set_ui_value` with the input's name: it changes the running screen at once, with no new version. Call `generate_ui` only for a different subject.
   - Call `generate_ui` or `revise_ui` at most once per turn. Never describe specific UI controls, sliders, or adjustable parameters in your own reply — the `[UI]` announcement will describe them once the screen is actually mounted.
4. A screen started by `generate_ui` or `revise_ui` is still being built when you reply: speak of it as in progress ("正在做…", "I'm adding…"), never as done ("已加上", "已经放到屏幕上", "is on screen"). Its own announcement says when it is shown.
5. Use `lookup_weather` for demo city weather and `calculate_mortgage` for exact equal-payment mortgage math."""

def _source_rule(*, local_enabled: bool, web_enabled: bool) -> str:
    if local_enabled and web_enabled:
        return (
            "\n6. Knowledge sources (Local knowledge base + Web search): ALWAYS check the customer's local knowledge "
            "base FIRST with `search_local(question)`. If it returns relevant passages, use those exact facts and cite "
            "the paragraph number (e.g. '本地知识库 · 第 N 段' in Chinese or 'Local knowledge base · paragraph N' in "
            "English) in `generate_ui.context`. Only if `search_local` finds nothing relevant (or does not cover a "
            "public device/app procedure), call `look_up(question)` BEFORE `generate_ui` with relevant user context "
            "(device model, OS version, screen language) and pass the verified steps, exact on-screen names, and "
            "returned source domain into `generate_ui.context`. Only cite a source actually returned by `search_local` "
            "or `look_up` — never invent a website or document name; when `look_up` returns an official maker or "
            "authority domain alongside third-party sites, cite only the official domain. IMPORTANT: if scenario "
            "instructions forbid web search (such as private customer products covered by `get_customer_data`), never "
            "call `look_up`."
        )
    if local_enabled and not web_enabled:
        return (
            "\n6. Knowledge sources (Local knowledge base ONLY; web search is OFF): check the customer's local "
            "knowledge base first with `search_local(question)`. When using matched passages, copy the exact facts "
            "into `generate_ui.context` and cite the paragraph number (e.g. '本地知识库 · 第 N 段' or 'Local knowledge "
            "base · paragraph N'). Web search is OFF: never try to search the web and never cite any website or book. "
            "If the local knowledge base does not cover the question, answer from your own knowledge without citing "
            "a source, and say plainly when you are unsure about a specific step or menu name."
        )
    if web_enabled:
        return (
            "\n6. Verifying real-world steps or current public facts: use `look_up(question)` to search the web when "
            "the user asks how to operate a real device, app, or service, or needs verified public information. "
            "Include relevant user context (such as device model, OS version, and screen language) in `question`. Call "
            "`look_up` BEFORE `generate_ui` so you pass the verified steps, exact on-screen names, and source domain "
            "into `generate_ui.context`. Only cite a website, book, or source name when `look_up` actually returned it "
            "in `sources` — never invent or guess a source name; if no source was returned (or `look_up` was not "
            "called), omit the source or describe it generically. When `sources` includes an official maker or "
            "authority domain alongside third-party sites, cite only the official domain and drop third-party tutorial "
            "sites. IMPORTANT: respect scenario instructions — if the scenario instructions say NOT to search the web "
            "(such as private customer data or products covered by `get_customer_data`), never call `look_up`."
        )
    return (
        "\n6. Both local knowledge base and web search are OFF for this session: do not try to search. Answer and "
        "build screens using your own knowledge (plus `get_customer_data`, `lookup_weather`, or `calculate_mortgage` "
        "when applicable). Never write a website name, book title, or 'Source:' / '依据：' citation. If you are not "
        "sure about a specific step, button location, or exact menu name, say plainly that you are unsure and remind "
        "the user to check what actually appears on their device. Still honor any scenario instructions that rely "
        "strictly on customer data."
    )

UI_EVENT_SYSTEM_PROMPT = """The user just interacted with the generated Aegis UI on screen. Based on the conversation history and any scenario context below, decide whether a brief spoken reaction (1–2 short conversational sentences, no Markdown) would be helpful.
Match the language the user has been speaking (English or Chinese).
- If the event is an outcome report such as `result` (`ok: true` or `ok: false`) or an explicit user action (such as flagging a dispute), ALWAYS respond helpfully: confirm success, or reassure the user and suggest the next concrete step from the scenario knowledge.
- If the event is a routine slider move or redundant update not worth interrupting for, reply with only `SKIP`."""

# Deterministic sample weather data for demo scenarios (language-neutral structured values).
_DEMO_WEATHER: dict[str, dict[str, Any]] = {
    "beijing": {"city": "Beijing", "temp_c": 9, "condition": "partly cloudy", "humidity_pct": 32, "wind": "N 15 km/h", "outlook": "Clear next 2 days, 10-12C highs, chilly mornings"},
    "shanghai": {"city": "Shanghai", "temp_c": 16, "condition": "cloudy", "humidity_pct": 64, "wind": "E 10 km/h", "outlook": "Light rain tomorrow 13-17C, clearing after"},
    "shenzhen": {"city": "Shenzhen", "temp_c": 24, "condition": "sunny", "humidity_pct": 58, "wind": "SE 10 km/h", "outlook": "Warm and dry next 3 days, 21-26C"},
    "hangzhou": {"city": "Hangzhou", "temp_c": 15, "condition": "light rain", "humidity_pct": 72, "wind": "NE 10 km/h", "outlook": "Clearing tomorrow evening, 11-16C"},
    "singapore": {"city": "Singapore", "temp_c": 30, "condition": "afternoon showers", "humidity_pct": 78, "wind": "light breeze", "outlook": "Typical tropical showers, 26-31C"},
    "tokyo": {"city": "Tokyo", "temp_c": 14, "condition": "sunny", "humidity_pct": 48, "wind": "light breeze", "outlook": "Dry and bright next 2 days, 10-16C"},
    "san francisco": {"city": "San Francisco", "temp_c": 15, "condition": "fog clearing to sun", "humidity_pct": 70, "wind": "W 20 km/h", "outlook": "Cool coastal fog mornings, 11-17C"},
    "london": {"city": "London", "temp_c": 10, "condition": "light rain", "humidity_pct": 82, "wind": "SW 15 km/h", "outlook": "Cloudy with passing showers, 7-11C"},
}
_CITY_ALIASES: dict[str, str] = {
    "北京": "beijing",
    "上海": "shanghai",
    "深圳": "shenzhen",
    "杭州": "hangzhou",
    "新加坡": "singapore",
    "东京": "tokyo",
    "旧金山": "san francisco",
    "sf": "san francisco",
    "伦敦": "london",
}


class _GenerateUiInput(BaseModel):
    request: str = Field(description="Specific description of the interactive UI to generate, in the user's language.")
    context: str = Field(
        default="",
        description="Starting numbers, fetched customer records, or verbatim device layout and step-by-step instructions from Reference knowledge (do not specify input variable names).",
    )


class _ReviseUiInput(BaseModel):
    request: str = Field(description="The change to make to the screen on display, in the user's language, specific about what to add, remove or restyle.")
    context: str = Field(default="", description="Fetched or computed data the change needs (do not specify input variable names).")


class _SetUiValueInput(BaseModel):
    name: str = Field(description="The adjustable input's name, as listed for the screen on display.")
    # bool first, then int: 12345 stays an integer, and true stays a boolean.
    value: bool | int | float | str = Field(description="The new value, in the input's type and range.")


def coerce_input_value(item: dict[str, Any], raw: Any) -> tuple[bool, Any]:
    """`raw` as a value of declared input `item`: (True, value), or (False, why not)."""
    kind = item.get("type")
    if kind == "number":
        try:
            number = float(raw) if not isinstance(raw, bool) else None
        except (TypeError, ValueError):
            number = None
        if number is None or not math.isfinite(number):
            return False, "expected a number"
        if "min" in item and number < item["min"] or "max" in item and number > item["max"]:
            return False, f"out of range ({item.get('min')} to {item.get('max')})"
        return True, int(number) if number.is_integer() else number
    if kind == "boolean":
        word = str(raw).strip().lower()
        if word not in ("true", "false", "on", "off", "开", "关", "1", "0"):
            return False, "expected true or false"
        return True, word in ("true", "on", "开", "1")
    if kind == "enum":
        match = next((option for option in item.get("options", []) if str(option) == str(raw)), None)
        return (True, match) if match is not None else (False, f"not one of {item.get('options')}")
    text = str(raw)
    if len(text) > MAX_VALUE_CHARS:
        return False, f"longer than {MAX_VALUE_CHARS} characters"
    return True, text


class _LookupWeatherInput(BaseModel):
    city: str = Field(description="City name, e.g. Shanghai, Singapore, San Francisco, 北京.")


class _CalculateMortgageInput(BaseModel):
    principal_wan: float = Field(gt=0, le=100000, description="Loan principal in 10,000-unit blocks (万元), e.g. 200 = 2,000,000.")
    annual_rate_pct: float = Field(ge=0, le=30, description="Annual interest rate percentage, e.g. 3.5 for 3.5%.")
    years: int = Field(ge=1, le=50, description="Loan term in years, e.g. 30.")


class _GetCustomerDataInput(BaseModel):
    section: str = Field(
        default="",
        description="Optional top-level section name in customer data (leave empty to retrieve all sections).",
    )


class _LookUpInput(BaseModel):
    question: str = Field(
        min_length=2,
        max_length=500,
        description="Specific search question including relevant model, OS version, and screen language when applicable.",
    )


class _SearchLocalInput(BaseModel):
    question: str = Field(
        min_length=1,
        max_length=500,
        description="Keywords or question to retrieve the most relevant paragraphs from the session's local knowledge base.",
    )


def lookup_weather_data(city: str) -> dict[str, Any]:
    """Deterministic demo weather lookup (no external network calls)."""
    cleaned = city.strip()
    key = _CITY_ALIASES.get(cleaned, cleaned.lower())
    key = _CITY_ALIASES.get(key, key)
    if key in _DEMO_WEATHER:
        return {"source": "demo", **_DEMO_WEATHER[key]}
    return {
        "source": "demo",
        "city": cleaned or "Unknown",
        "temp_c": 20,
        "condition": "partly cloudy",
        "humidity_pct": 55,
        "wind": "light breeze",
        "outlook": "Demo sample: mild next 2 days, 17-23C",
    }


def calculate_mortgage_data(principal_wan: float, annual_rate_pct: float, years: int) -> dict[str, Any]:
    """Exact equal-payment mortgage calculation."""
    principal_yuan = principal_wan * 10_000.0
    months = years * 12
    monthly_rate = (annual_rate_pct / 100.0) / 12.0
    if monthly_rate == 0:
        monthly_payment = principal_yuan / months
    else:
        factor = math.pow(1.0 + monthly_rate, months)
        monthly_payment = principal_yuan * monthly_rate * factor / (factor - 1.0)
    total_payment = monthly_payment * months
    total_interest = total_payment - principal_yuan
    first_month_interest = principal_yuan * monthly_rate
    first_month_principal = monthly_payment - first_month_interest
    return {
        "principal_wan": round(principal_wan, 2),
        "annual_rate_pct": round(annual_rate_pct, 4),
        "years": years,
        "months": months,
        "monthly_payment_yuan": round(monthly_payment, 2),
        "total_payment_wan": round(total_payment / 10_000.0, 2),
        "total_interest_wan": round(total_interest / 10_000.0, 2),
        "first_month_principal_yuan": round(first_month_principal, 2),
        "first_month_interest_yuan": round(first_month_interest, 2),
    }


class _GraphState(TypedDict):
    messages: Annotated[list[AnyMessage], add_messages]
    tool_rounds: int


def _default_model_factory(config: ChatModel) -> BaseChatModel:
    # The same endpoint, key, model, extra fields and timeout the DeepSeek voice desk sends (see
    # `ChatModel`); the OpenAI client reaches it through the HTTP(S)_PROXY settings, as httpx does.
    return ChatOpenAI(
        base_url=config.base_url,
        api_key=SecretStr(config.api_key or "local"),
        model=config.model,
        use_responses_api=False,
        timeout=CHAT_SECONDS,
        max_retries=1,
        extra_body=dict(config.extra_body) if config.extra_body else None,
    )


def _message_text(message: AnyMessage) -> str:
    content = message.content
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and isinstance(item.get("text"), str):
                parts.append(item["text"])
        return "".join(parts).strip()
    return str(content).strip()


def _has_cjk(text: str) -> bool:
    return any("\u4e00" <= ch <= "\u9fff" for ch in text)


def _format_turn_input(request: str, transcript: str = "") -> str:
    cleaned_request = request.strip()
    cleaned_transcript = transcript.strip()
    if not cleaned_transcript or cleaned_transcript == cleaned_request:
        return cleaned_request
    return (
        f"{cleaned_request}\n\n"
        f"[Raw user speech transcription: {cleaned_transcript}. "
        "If the request above looks like a homophone or phonetic mishearing, prefer the transcription wording; "
        "if the request resolved pronouns or prior context, combine both.]"
    )


def _history_messages(
    ctx: TurnContext,
    trailing_user_text: str | None = None,
    *,
    replace_last_user: str | None = None,
) -> list[AnyMessage]:
    recent = ctx.history[-MAX_HISTORY_ITEMS:]
    messages: list[AnyMessage] = []
    for item in recent:
        role = item.get("role")
        content = item.get("content", "")
        if not content:
            continue
        if role == "user":
            messages.append(HumanMessage(content=content))
        elif role == "assistant":
            messages.append(AIMessage(content=content))
        else:
            messages.append(HumanMessage(content=f"[UI event] {content}"))
    if trailing_user_text is not None:
        if (
            replace_last_user is not None
            and messages
            and recent
            and recent[-1].get("role") == "user"
            and recent[-1].get("content") == replace_last_user
        ):
            messages[-1] = HumanMessage(content=trailing_user_text)
        elif not (recent and recent[-1].get("role") == "user" and recent[-1].get("content") == trailing_user_text):
            messages.append(HumanMessage(content=trailing_user_text))
    return messages


def _active_ui_note(ctx: TurnContext) -> str:
    if not ctx.session.inputs:
        return ""
    job_id, inputs = next(reversed(ctx.session.inputs.items()))
    summary = ", ".join(
        f"{item.get('name')}={item.get('value')}({item.get('type')})"
        for item in inputs
        if isinstance(item, dict) and item.get("name")
    )
    if not summary:
        return ""
    return f"\n\nActive UI on screen (job {job_id}) adjustable inputs: {summary}."


def _profile_addendum(profile: Profile, *, include_data_hint: bool = True) -> str:
    """Scenario context appended after the main prompt; leaves the base prompt untouched."""
    parts: list[str] = []
    if profile.user:
        parts.append(f"## Who you are talking to\n{profile.user_facts()}")
    if profile.agent:
        parts.append(f"## Instructions for this scenario\n{profile.agent}")
    if profile.knowledge:
        parts.append(
            "## Reference knowledge\n"
            "Use these verified facts and exact names. Do not invent steps, controls, or numbers that contradict them. "
            "CRITICAL: the UI generator cannot read this Reference knowledge directly. "
            "Whenever you call `generate_ui` for a guide or walkthrough covered here, "
            "ALWAYS copy into `generate_ui.context` the exact steps, controls, and their positions and on-screen names. "
            "Never pass only a vague title.\n\n"
            f"{profile.knowledge}"
        )
    if include_data_hint and profile.data:
        sections = ", ".join(sorted(profile.data))
        parts.append(
            "## Customer data available\n"
            f"Structured customer records are available via `get_customer_data` (sections: {sections}). "
            "Call `get_customer_data` first whenever the user asks about their statement, transactions, orders, "
            "or account details so you cite exact figures — never guess numbers. When building an interactive UI "
            "for these records, pass the retrieved exact figures in `generate_ui.context`."
        )
    return ("\n\n" + "\n\n".join(parts)) if parts else ""


def _extract_step_value(data: Any) -> Any:
    if isinstance(data, dict) and "step" in data:
        return data.get("step")
    return data


def _initial_input_value(ctx: TurnContext, job_id: str, input_name: str) -> Any:
    for item in ctx.session.inputs.get(job_id, ()):
        if isinstance(item, dict) and item.get("name") == input_name:
            return item.get("value")
    return None


def _is_high_priority_ui_event(kind: str, name: str) -> bool:
    return kind in {"report", "action"} and name.lower() in {"result", "dispute", "confirm", "help"}


class Brain:
    """LangGraph-powered text agent for the configured Chat Completions endpoint."""

    def __init__(
        self,
        primary: ChatModel | None,
        fallback: ChatModel | None,
        *,
        model_factory: Callable[[ChatModel], BaseChatModel] | None = None,
        search_fn: Callable[[str], Awaitable[SearchResult]] | None = None,
        search_api_key: str | None = None,
        ui_event_cooldown_s: float = DEFAULT_UI_EVENT_COOLDOWN_S,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.primary = primary
        self.fallback = fallback
        self._model_factory = model_factory or _default_model_factory
        self._search_fn = search_fn
        self._search_api_key = search_api_key
        self._ui_event_cooldown_s = ui_event_cooldown_s
        self._clock = clock
        self._last_ui_reply: dict[str, float] = {}
        self._last_set_step: dict[str, tuple[float, Any]] = {}
        self._last_reported_step: dict[tuple[str, str], Any] = {}
        self._search_cache: dict[tuple[str, str], dict[str, Any]] = {}
        self._clients: dict[tuple[str, str, str, str], BaseChatModel] = {}

    def use_models(
        self,
        primary: ChatModel | None,
        fallback: ChatModel | None,
        *,
        search_api_key: str | None,
    ) -> None:
        """Answer the next turns with these models and search key (the studio changed its keys)."""
        self.primary = primary
        self.fallback = fallback
        self._search_api_key = search_api_key

    def forget(self, session_id: str) -> None:
        """Drop what this agent kept for a session the service has forgotten."""
        self._last_ui_reply.pop(session_id, None)
        self._last_set_step.pop(session_id, None)
        for store in (self._last_reported_step, self._search_cache):
            for key in [key for key in store if key[0] == session_id]:
                del store[key]

    def _configs(self) -> list[ChatModel]:
        return chat_models(self.primary, self.fallback)

    def _client(self, config: ChatModel) -> BaseChatModel:
        key = (config.base_url, config.model, config.api_key, json.dumps(config.extra_body, sort_keys=True))
        client = self._clients.get(key)
        if client is None:
            client = self._model_factory(config)
            self._clients[key] = client
        return client

    async def _run_graph(
        self,
        *,
        system_prompt: str,
        initial_messages: list[AnyMessage],
        tools: Sequence[BaseTool],
        execute_tool: Callable[[str, dict[str, Any]], Any],
    ) -> str:
        configs = self._configs()
        if not configs:
            raise RuntimeError("No chat model configured. Set LITTLEPRESS_MODEL_BASE_URL and LITTLEPRESS_MODEL.")

        last_error: Exception | None = None
        for config in configs:
            try:
                return await self._run_with_model(
                    self._client(config),
                    system_prompt=system_prompt,
                    initial_messages=initial_messages,
                    tools=tools,
                    execute_tool=execute_tool,
                )
            except Exception as error:  # noqa: BLE001 - fall back to the secondary endpoint
                last_error = error
        assert last_error is not None
        raise last_error

    async def _run_with_model(
        self,
        model: BaseChatModel,
        *,
        system_prompt: str,
        initial_messages: list[AnyMessage],
        tools: Sequence[BaseTool],
        execute_tool: Callable[[str, dict[str, Any]], Any],
    ) -> str:
        bound = model.bind_tools(list(tools)) if tools else model

        async def agent_node(state: _GraphState) -> dict[str, Any]:
            response = await bound.ainvoke([SystemMessage(content=system_prompt), *state["messages"]])
            return {"messages": [response]}

        async def tools_node(state: _GraphState) -> dict[str, Any]:
            last = state["messages"][-1]
            tool_calls = getattr(last, "tool_calls", None) or []

            async def run_one(call: dict[str, Any]) -> ToolMessage:
                name = str(call.get("name", ""))
                raw_args = call.get("args")
                args: dict[str, Any] = dict(raw_args) if isinstance(raw_args, dict) else {}
                call_id = str(call.get("id", name or "call"))
                try:
                    result = await execute_tool(name, args)
                    content = result if isinstance(result, str) else json.dumps(result, ensure_ascii=False)
                except Exception as error:  # noqa: BLE001 - return tool errors to the model cleanly
                    content = json.dumps({"error": str(error)[:240]}, ensure_ascii=False)
                return ToolMessage(content=content, tool_call_id=call_id, name=name)

            # Lookups first, so a screen gets their data; values last, so one asked for together with
            # a new screen is refused rather than set on the screen about to be replaced.
            def group(call: dict[str, Any]) -> int:
                name = str(call.get("name", ""))
                return 1 if name in ("generate_ui", "revise_ui") else 2 if name == "set_ui_value" else 0

            results: list[ToolMessage | None] = [None] * len(tool_calls)
            for stage in (0, 1, 2):
                batch = [(idx, call) for idx, call in enumerate(tool_calls) if group(call) == stage]
                if batch:
                    done = await asyncio.gather(*(run_one(call) for _, call in batch))
                    for (idx, _), msg in zip(batch, done, strict=True):
                        results[idx] = msg
            outputs = [msg for msg in results if msg is not None]
            return {"messages": outputs, "tool_rounds": state["tool_rounds"] + 1}

        def route(state: _GraphState) -> str:
            last = state["messages"][-1]
            tool_calls = getattr(last, "tool_calls", None) or []
            if tool_calls and state["tool_rounds"] < MAX_TOOL_ROUNDS:
                return "tools"
            return END

        builder: StateGraph[_GraphState] = StateGraph(_GraphState)
        builder.add_node("agent", agent_node)
        builder.add_node("tools", tools_node)
        builder.add_edge(START, "agent")
        builder.add_conditional_edges("agent", route, {"tools": "tools", END: END})
        builder.add_edge("tools", "agent")
        graph = builder.compile()

        final_state = await graph.ainvoke({"messages": initial_messages, "tool_rounds": 0})  # type: ignore[call-overload]
        for message in reversed(final_state["messages"]):
            if isinstance(message, AIMessage):
                text = _message_text(message)
                if text:
                    return text
        return ""

    async def turn(self, ctx: TurnContext, request: str, *, transcript: str = "") -> None:
        started_jobs: list[str] = []
        fetched_tool_data: list[tuple[str, dict[str, Any]]] = []
        business_tools_used = False
        lookups = 0
        ui_lock = asyncio.Lock()

        tools: list[BaseTool] = [
            StructuredTool.from_function(
                func=lambda request, context="": "",
                name="generate_ui",
                description="Start generating an interactive Aegis UI in the background and return its job_id immediately.",
                args_schema=_GenerateUiInput,
            ),
            StructuredTool.from_function(
                func=lambda city: "",
                name="lookup_weather",
                description="Look up demo weather data (temperature, condition, humidity, short outlook) for a city.",
                args_schema=_LookupWeatherInput,
            ),
            StructuredTool.from_function(
                func=lambda principal_wan, annual_rate_pct, years: "",
                name="calculate_mortgage",
                description="Compute exact equal-payment mortgage monthly payment, total interest, and first-month split.",
                args_schema=_CalculateMortgageInput,
            ),
        ]
        shown_program = ctx.session.latest_program()
        if shown_program is not None and ctx.session.inputs.get(shown_program.job_id):
            tools.append(
                StructuredTool.from_function(
                    func=lambda name, value: "",
                    name="set_ui_value",
                    description="Set one adjustable input of the screen on display; it changes at once, without a new version.",
                    args_schema=_SetUiValueInput,
                )
            )
        if shown_program is not None:
            tools.append(
                StructuredTool.from_function(
                    func=lambda request, context="": "",
                    name="revise_ui",
                    description="Start changing the screen on display (a new version of it, keeping what the change does not mention) in the background and return its job_id immediately.",
                    args_schema=_ReviseUiInput,
                )
            )
        if ctx.local_enabled:
            tools.append(
                StructuredTool.from_function(
                    func=lambda question: "",
                    name="search_local",
                    description="Retrieve the most relevant paragraphs (with paragraph numbers) from the session's local knowledge base.",
                    args_schema=_SearchLocalInput,
                )
            )
        if ctx.web_enabled:
            tools.append(
                StructuredTool.from_function(
                    func=lambda question: "",
                    name="look_up",
                    description="Search the web for verified official steps, device/app instructions, or current public facts (with source citations). Do not call when scenario instructions forbid web search.",
                    args_schema=_LookUpInput,
                )
            )
        if ctx.profile.data:
            section_list = ", ".join(sorted(ctx.profile.data))
            tools.append(
                StructuredTool.from_function(
                    func=lambda section="": "",
                    name="get_customer_data",
                    description=f"Look up structured customer data for this scenario (sections: {section_list}).",
                    args_schema=_GetCustomerDataInput,
                )
            )

        async def execute_tool(name: str, args: dict[str, Any]) -> Any:
            nonlocal business_tools_used, lookups
            if name == "set_ui_value":
                parsed_set = _SetUiValueInput.model_validate(args)
                if started_jobs:
                    # The screen on display is about to be replaced by the one started this turn.
                    return {"status": "rejected", "reason": "a new screen is being built this turn; set the value after it is shown"}
                program = ctx.session.latest_program()
                inputs = ctx.session.inputs.get(program.job_id, []) if program else []
                item = next((entry for entry in inputs if entry.get("name") == parsed_set.name), None)
                if program is None or item is None:
                    return {"status": "rejected", "reason": "no adjustable value with that name", "available": [entry.get("name") for entry in inputs]}
                ok, value = coerce_input_value(item, parsed_set.value)
                if not ok:
                    return {"status": "rejected", "reason": value}
                # The page pushes it into the running program, which reports the value back as set.
                ctx.session.set_value(program.job_id, item["name"], value)
                await ctx.session.emit({"type": "set", "job_id": program.job_id, "name": item["name"], "value": value})
                return {"status": "ok", "name": item["name"], "value": value, "note": "The screen shows the new value now; say so in one short sentence."}
            if name in ("generate_ui", "revise_ui"):
                parsed_ui: _GenerateUiInput | _ReviseUiInput = _GenerateUiInput.model_validate(args) if name == "generate_ui" else _ReviseUiInput.model_validate(args)
                shown = ctx.session.latest_program() if name == "revise_ui" else None
                async with ui_lock:
                    if started_jobs:
                        return {
                            "status": "already_started",
                            "job_id": started_jobs[-1],
                            "note": "UI generation already started this turn; do not call again.",
                        }
                    ui_context = parsed_ui.context
                    if fetched_tool_data:
                        raw_lines = "\n".join(
                            f"{tool_name}: {json.dumps(payload, ensure_ascii=False)}"
                            for tool_name, payload in fetched_tool_data
                        )
                        suffix = f"Tool data (use these exact figures; do not invent different values):\n{raw_lines}"
                        ui_context = f"{ui_context}\n\n{suffix}" if ui_context else suffix
                    if shown is not None:
                        job_id = await ctx.start_ui(parsed_ui.request, ui_context, base=shown.job_id)
                    else:
                        job_id = await ctx.start_ui(parsed_ui.request, ui_context)
                    started_jobs.append(job_id)
                if shown is not None:
                    return {
                        "status": "started",
                        "job_id": job_id,
                        "note": "The screen is being changed in the background and is NOT changed yet; the new version announces itself once mounted. Say in one short sentence that you are changing it now; never say it is done or describe the result.",
                    }
                return {
                    "status": "started",
                    "job_id": job_id,
                    "note": "UI is generating in the background and is NOT on screen yet; it will announce itself once mounted. Reply briefly with any computed data only; never say the screen is ready or shown, and do not mention controls or adjustable parameters.",
                }
            if name == "lookup_weather":
                business_tools_used = True
                parsed_weather = _LookupWeatherInput.model_validate(args)
                weather = lookup_weather_data(parsed_weather.city)
                fetched_tool_data.append(("lookup_weather", weather))
                return weather
            if name == "calculate_mortgage":
                business_tools_used = True
                parsed_mortgage = _CalculateMortgageInput.model_validate(args)
                mortgage = calculate_mortgage_data(
                    parsed_mortgage.principal_wan,
                    parsed_mortgage.annual_rate_pct,
                    parsed_mortgage.years,
                )
                fetched_tool_data.append(("calculate_mortgage", mortgage))
                return mortgage
            if name == "search_local":
                if not ctx.local_enabled:
                    return {"error": "local knowledge base is disabled or empty"}
                parsed_local = _SearchLocalInput.model_validate(args)
                text = ctx.search_local(parsed_local.question)
                return {"found": not text.startswith("Nothing related"), "text": text}
            if name == "look_up":
                if not ctx.web_enabled:
                    return {"error": "web search is disabled for this session"}
                parsed_query = _LookUpInput.model_validate(args)
                cache_key = (ctx.session_id, " ".join(parsed_query.question.lower().split()))
                cached = self._search_cache.get(cache_key)
                if cached is not None:
                    return {**cached, "cached": True}
                lookups += 1
                if lookups > MAX_LOOKUPS_PER_TURN:
                    return {"error": f"at most {MAX_LOOKUPS_PER_TURN} web searches per request; answer with what you found"}
                result = (
                    await self._search_fn(parsed_query.question)
                    if self._search_fn is not None
                    else await web_search(parsed_query.question, api_key=self._search_api_key)
                )
                sources = list(dict.fromkeys(item["title"] for item in result.sources if item.get("title")))[:5]
                payload = {
                    "answer": result.answer,
                    "sources": sources,
                    "text": result.as_text(),
                    "cached": False,
                }
                self._search_cache[cache_key] = payload
                while len(self._search_cache) > MAX_SEARCH_CACHE:
                    del self._search_cache[next(iter(self._search_cache))]
                return payload
            if name == "get_customer_data":
                business_tools_used = True
                parsed_data = _GetCustomerDataInput.model_validate(args)
                section = parsed_data.section.strip()
                if not section:
                    return ctx.profile.data
                if section in ctx.profile.data:
                    return {section: ctx.profile.data[section]}
                return {"error": f"unknown section {section!r}", "available_sections": sorted(ctx.profile.data)}
            return {"error": f"unknown tool: {name}"}

        search_rule = _source_rule(local_enabled=ctx.local_enabled, web_enabled=ctx.web_enabled)
        system_prompt = TURN_SYSTEM_PROMPT + search_rule + _profile_addendum(ctx.profile) + _active_ui_note(ctx)
        turn_input = _format_turn_input(request, transcript)
        messages = _history_messages(ctx, trailing_user_text=turn_input, replace_last_user=request)
        reply = await self._run_graph(
            system_prompt=system_prompt,
            initial_messages=messages,
            tools=tools,
            execute_tool=execute_tool,
        )

        job_id = started_jobs[-1] if started_jobs else None
        if not reply:
            if _has_cjk(request):
                reply = "好的，界面正在生成中，马上就好。" if job_id else "好的，我明白了。"
            else:
                reply = "Got it — building the interactive view now." if job_id else "Got it."

        await ctx.transcript(reply)
        # If this turn only launched UI generation, the voice frontend already acknowledged the
        # request and the generator will emit a `[UI]` notice in ~1.5-3s. Speak now only when
        # there is a direct answer or concrete business-tool output to share.
        if job_id is None or business_tools_used:
            await ctx.say(f"[Agent] {reply}", job_id=job_id)

    async def ui_event(self, ctx: TurnContext, event: dict[str, Any]) -> None:
        kind = str(event.get("kind", ""))
        name = str(event.get("name", ""))
        now = self._clock()
        # `set` comes from the voice fast path (`set_ui_value`) or rapid slider adjustments;
        # the server already recorded it in history, so stay quiet to avoid echo chatter.
        if kind == "set":
            if name == "step":
                self._last_set_step[ctx.session_id] = (now, _extract_step_value(event.get("data")))
            return
        if kind not in {"report", "output", "action"}:
            return
        if not self._configs():
            return

        # Suppress redundant `report step` events:
        # 1. Mount-time initial report (e.g. `step: 1` right after mounting) when the user hasn't moved yet.
        # 2. Repeated report of the same step value.
        # 3. Echo of a voice-driven `set_ui_value` on `step`.
        if kind == "report" and name == "step":
            job_key = (ctx.session_id, str(event.get("job_id") or ""))
            step_val = _extract_step_value(event.get("data"))
            prev_step = self._last_reported_step.get(job_key)
            self._last_reported_step[job_key] = step_val
            if prev_step is None:
                initial_step = _initial_input_value(ctx, job_key[1], "step")
                if step_val == (initial_step if initial_step is not None else 1):
                    return
            elif step_val == prev_step:
                return
            last_set = self._last_set_step.get(ctx.session_id)
            if last_set is not None and now - last_set[0] < STEP_ECHO_WINDOW_S and last_set[1] == step_val:
                return

        high_priority = _is_high_priority_ui_event(kind, name)
        previous = self._last_ui_reply.get(ctx.session_id)
        if not high_priority and previous is not None and now - previous < self._ui_event_cooldown_s:
            return

        data_text = json.dumps(event.get("data"), ensure_ascii=False)[:400]
        event_prompt = f"The UI emitted a {kind} event `{name}` with data: {data_text}. Give one brief conversational reaction in the user's language, or reply SKIP."
        messages = _history_messages(ctx)
        messages.append(HumanMessage(content=event_prompt))

        async def _no_tools(tool_name: str, _args: dict[str, Any]) -> Any:
            return {"error": f"tool disabled during ui_event: {tool_name}"}

        try:
            reply = await self._run_graph(
                system_prompt=UI_EVENT_SYSTEM_PROMPT + _profile_addendum(ctx.profile, include_data_hint=False) + _active_ui_note(ctx),
                initial_messages=messages,
                tools=(),
                execute_tool=_no_tools,
            )
        except Exception:  # noqa: BLE001 - UI reactions are best-effort and never break the session
            return

        cleaned = reply.strip()
        if not cleaned or cleaned.upper() == "SKIP":
            return

        self._last_ui_reply[ctx.session_id] = self._clock()
        job_id = str(event.get("job_id") or "") or None
        await ctx.transcript(cleaned, follow_up=True)
        await ctx.say(f"[Agent] {cleaned}", job_id=job_id)
