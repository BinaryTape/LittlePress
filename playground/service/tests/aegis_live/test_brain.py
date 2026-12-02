from __future__ import annotations

import json
from typing import Any

from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, BaseMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langchain_core.runnables import Runnable
import pytest

from littlepress_playground.aegis_live.brain import Brain, calculate_mortgage_data, lookup_weather_data
from littlepress_playground.aegis_live.config import ChatModel
from littlepress_playground.aegis_live.profiles import Profile, load_profiles
from littlepress_playground.aegis_live.search import SearchResult
from littlepress_playground.aegis_live.session import Session, TurnContext


class ScriptedChatModel(BaseChatModel):
    """Deterministic fake chat model returning pre-scripted AIMessages (or raising)."""

    responses: list[Any]
    seen_messages: list[list[BaseMessage]] = []
    bound_tool_names: list[str] = []

    @property
    def _llm_type(self) -> str:
        return "scripted"

    def _generate(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: Any = None,
        **kwargs: Any,
    ) -> ChatResult:
        self.seen_messages.append(list(messages))
        if not self.responses:
            raise AssertionError("ScriptedChatModel ran out of responses")
        item = self.responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return ChatResult(generations=[ChatGeneration(message=item)])

    def bind_tools(
        self,
        tools: Any,
        *,
        tool_choice: Any = None,
        **kwargs: Any,
    ) -> Runnable[Any, AIMessage]:
        self.bound_tool_names = [getattr(t, "name", str(t)) for t in tools]
        return self


PRIMARY = ChatModel(
    base_url="https://inference.baseten.co/v1",
    api_key="test-primary",
    model="deepseek-fast",
    extra_body={"reasoning_effort": "none"},
)
FALLBACK = ChatModel(
    base_url="https://api.deepseek.com",
    api_key="test-fallback",
    model="deepseek-flash",
    extra_body={"thinking": {"type": "disabled"}},
)


def _make_ctx(session: Session | None = None) -> tuple[TurnContext, list[tuple[str, str]]]:
    sess = session or Session(id="s1")
    started: list[tuple[str, str]] = []

    async def start_ui(_ctx: TurnContext, request: str, context: str) -> str:
        started.append((request, context))
        return f"job-{len(started)}"

    return TurnContext(session=sess, _start_ui=start_ui), started


async def test_turn_direct_answer_emits_transcript_and_agent_say() -> None:
    fake = ScriptedChatModel(responses=[AIMessage(content="Earth orbits the Sun in about 365.25 days.")], seen_messages=[])
    brain = Brain(PRIMARY, None, model_factory=lambda _cfg: fake)
    ctx, started = _make_ctx()
    ctx.session.history.append({"role": "user", "content": "How long is an Earth year?"})

    await brain.turn(ctx, "How long is an Earth year?")

    assert started == []
    assert fake.bound_tool_names == ["generate_ui", "lookup_weather", "calculate_mortgage", "look_up"]
    assert [e["type"] for e in ctx.session._backlog] == ["transcript", "say"]
    assert ctx.session._backlog[0]["text"] == "Earth orbits the Sun in about 365.25 days."
    assert ctx.session._backlog[1]["text"] == "[Agent] Earth orbits the Sun in about 365.25 days. (Reply in English.)"
    user_msgs = [m for m in fake.seen_messages[0] if m.type == "human"]
    assert len(user_msgs) == 1


async def test_turn_pure_ui_starts_once_and_avoids_redundant_say() -> None:
    fake = ScriptedChatModel(
        responses=[
            AIMessage(
                content="",
                tool_calls=[
                    {"name": "generate_ui", "args": {"request": "Pendulum physics simulation", "context": "length, angle"}, "id": "c1"},
                    {"name": "generate_ui", "args": {"request": "Duplicate call"}, "id": "c2"},
                ],
            ),
            AIMessage(content="Sure, building a pendulum simulation for you now."),
        ],
        seen_messages=[],
    )
    brain = Brain(PRIMARY, None, model_factory=lambda _cfg: fake)
    ctx, started = _make_ctx()

    await brain.turn(ctx, "Build me a pendulum simulation")

    assert started == [("Pendulum physics simulation", "length, angle")]
    assert [e["type"] for e in ctx.session._backlog] == ["transcript"]
    assert ctx.session._backlog[0]["text"] == "Sure, building a pendulum simulation for you now."


async def test_turn_parallel_business_tool_and_ui_in_first_round() -> None:
    fake = ScriptedChatModel(
        responses=[
            AIMessage(
                content="",
                tool_calls=[
                    {
                        "name": "calculate_mortgage",
                        "args": {"principal_wan": 200, "annual_rate_pct": 3.5, "years": 30},
                        "id": "m1",
                    },
                    {
                        "name": "generate_ui",
                        "args": {"request": "Mortgage calculator", "context": "principal_wan=200, annual_rate_pct=3.5, years=30"},
                        "id": "u1",
                    },
                ],
            ),
            AIMessage(content="A 2,000,000 loan over 30 years at 3.5% comes to about 8,981 per month, and the calculator is generating now."),
        ],
        seen_messages=[],
    )
    brain = Brain(PRIMARY, None, model_factory=lambda _cfg: fake)
    ctx, started = _make_ctx()

    await brain.turn(ctx, "Calculate a 2,000,000 mortgage over 30 years at 3.5% and build a calculator")

    assert len(started) == 1
    assert started[0][0] == "Mortgage calculator"
    assert [e["type"] for e in ctx.session._backlog] == ["transcript", "say"]
    assert ctx.session._backlog[1]["job_id"] == "job-1"
    assert ctx.session._backlog[1]["text"].startswith("[Agent] ")
    tool_msgs = [m for m in fake.seen_messages[1] if m.type == "tool"]
    assert len(tool_msgs) == 2
    payload = json.loads(str(tool_msgs[0].content))
    assert payload["monthly_payment_yuan"] == pytest.approx(8980.89, abs=0.05)


async def test_turn_falls_back_when_primary_fails() -> None:
    broken = ScriptedChatModel(responses=[RuntimeError("baseten 503")], seen_messages=[])
    backup = ScriptedChatModel(responses=[AIMessage(content="Fallback answered.")], seen_messages=[])

    def factory(cfg: ChatModel) -> BaseChatModel:
        return broken if cfg.model == PRIMARY.model else backup

    brain = Brain(PRIMARY, FALLBACK, model_factory=factory)
    ctx, _ = _make_ctx()
    await brain.turn(ctx, "Hello")

    assert ctx.session._backlog[-1]["text"] == "[Agent] Fallback answered. (Reply in English.)"


async def test_ui_event_ignores_set_and_respects_skip_and_cooldown() -> None:
    now = [100.0]
    fake = ScriptedChatModel(
        responses=[
            AIMessage(content="Nice shot! Try raising the launch speed next."),
            AIMessage(content="SKIP"),
        ],
        seen_messages=[],
    )
    brain = Brain(PRIMARY, None, model_factory=lambda _cfg: fake, ui_event_cooldown_s=3.0, clock=lambda: now[0])
    ctx, _ = _make_ctx()
    ctx.session.inputs["job-1"] = [{"name": "angle", "type": "number", "value": 45}]

    await brain.ui_event(ctx, {"kind": "set", "job_id": "job-1", "name": "angle", "data": 45})
    assert fake.seen_messages == []

    await brain.ui_event(ctx, {"kind": "report", "job_id": "job-1", "name": "hit", "data": {"distance": 42}})
    assert [e["type"] for e in ctx.session._backlog] == ["transcript", "say"]
    assert ctx.session._backlog[1]["job_id"] == "job-1"
    assert ctx.session._backlog[1]["text"].startswith("[Agent] ")
    assert "angle=45" in str(fake.seen_messages[0][0].content)

    now[0] = 101.0
    await brain.ui_event(ctx, {"kind": "report", "job_id": "job-1", "name": "hit", "data": {"distance": 43}})
    assert len(fake.seen_messages) == 1

    now[0] = 105.0
    await brain.ui_event(ctx, {"kind": "output", "job_id": "job-1", "name": "draft", "data": 1})
    assert len(fake.seen_messages) == 2
    assert len(ctx.session._backlog) == 2


def test_deterministic_business_tools() -> None:
    zero = calculate_mortgage_data(120, 0.0, 10)
    assert zero["monthly_payment_yuan"] == 10000.0
    assert zero["total_interest_wan"] == 0.0
    assert lookup_weather_data("新加坡")["city"] == "Singapore"
    assert lookup_weather_data("Shanghai")["city"] == "Shanghai"


async def test_turn_injects_profile_and_serves_customer_data_tool() -> None:
    profile = Profile(
        id="credit-card-bill",
        name="Credit card",
        user={"name": "Mr. Lin", "card": "ending 4821"},
        agent="Call get_customer_data before quoting bill figures.",
        knowledge="Full payment before due date incurs 0 interest.",
        data={
            "statement": {"total_balance": 14860.0, "minimum_payment": 1486.0},
            "categories": [{"name": "Travel", "amount": 5460.0}],
        },
    )
    fake = ScriptedChatModel(
        responses=[
            AIMessage(
                content="",
                tool_calls=[
                    {"name": "get_customer_data", "args": {"section": "statement"}, "id": "d1"},
                    {"name": "get_customer_data", "args": {"section": "missing"}, "id": "d2"},
                ],
            ),
            AIMessage(
                content="",
                tool_calls=[
                    {"name": "generate_ui", "args": {"request": "Credit card statement breakdown", "context": "total_balance=14860"}, "id": "u1"},
                ],
            ),
            AIMessage(content="Mr. Lin, your statement balance is 14,860 and the minimum payment is 1,486."),
        ],
        seen_messages=[],
    )
    brain = Brain(PRIMARY, None, model_factory=lambda _cfg: fake)
    ctx, started = _make_ctx(Session(id="s-bill", profile=profile))

    await brain.turn(ctx, "Check my statement for this month")

    assert fake.bound_tool_names == ["generate_ui", "lookup_weather", "calculate_mortgage", "look_up", "get_customer_data"]
    sys_prompt = str(fake.seen_messages[0][0].content)
    assert "Mr. Lin" in sys_prompt
    assert "Call get_customer_data before quoting bill figures." in sys_prompt
    assert "Full payment before due date incurs 0 interest." in sys_prompt
    assert "categories, statement" in sys_prompt

    tool_msgs = [m for m in fake.seen_messages[1] if m.type == "tool"]
    assert json.loads(str(tool_msgs[0].content)) == {"statement": {"total_balance": 14860.0, "minimum_payment": 1486.0}}
    err_payload = json.loads(str(tool_msgs[1].content))
    assert err_payload["available_sections"] == ["categories", "statement"]

    assert started == [("Credit card statement breakdown", "total_balance=14860")]
    # Because `get_customer_data` is a business tool, `[Agent]` speaks immediately even when UI also starts.
    assert [e["type"] for e in ctx.session._backlog] == ["transcript", "say"]
    assert ctx.session._backlog[1]["job_id"] == "job-1"


async def test_ui_event_suppresses_voice_step_echo_and_prioritizes_result() -> None:
    now = [200.0]
    profile = Profile(
        id="elder-iphone",
        name="Elder iPhone",
        user={"name": "Mrs. Wang", "phone": "iPhone 13"},
        agent="Follow up warmly when result is reported.",
        knowledge="Cause B: Settings > Sounds & Haptics > Ringtone and Alerts.",
    )
    fake = ScriptedChatModel(
        responses=[
            AIMessage(content="Okay Mrs. Wang, let's check step 3 for the ringtone volume."),
            AIMessage(content="No worries Mrs. Wang, let's check if Do Not Disturb is turned on."),
        ],
        seen_messages=[],
    )
    brain = Brain(PRIMARY, None, model_factory=lambda _cfg: fake, ui_event_cooldown_s=5.0, clock=lambda: now[0])
    ctx, _ = _make_ctx(Session(id="s-elder", profile=profile))

    # Initial mount-time report (`step: 1`) is ignored because the user has not moved yet.
    ctx.session.inputs["j1"] = [{"name": "step", "type": "number", "value": 1}]
    await brain.ui_event(ctx, {"kind": "report", "job_id": "j1", "name": "step", "data": {"step": 1}})
    assert fake.seen_messages == []

    # Voice moved step to 2 -> immediate report step=2 echo is suppressed without calling the model.
    await brain.ui_event(ctx, {"kind": "set", "job_id": "j1", "name": "step", "data": 2})
    now[0] = 200.5
    await brain.ui_event(ctx, {"kind": "report", "job_id": "j1", "name": "step", "data": {"step": 2}})
    assert fake.seen_messages == []

    # Duplicate report of the same step (step=2 again) is also ignored.
    now[0] = 200.8
    await brain.ui_event(ctx, {"kind": "report", "job_id": "j1", "name": "step", "data": {"step": 2}})
    assert fake.seen_messages == []

    # User tapped Next directly to step 3 -> model responds with profile context.
    now[0] = 201.0
    await brain.ui_event(ctx, {"kind": "report", "job_id": "j1", "name": "step", "data": {"step": 3}})
    assert len(fake.seen_messages) == 1
    assert "Mrs. Wang" in str(fake.seen_messages[0][0].content)
    assert "Sounds & Haptics" in str(fake.seen_messages[0][0].content)

    # User tapped "It did not work" 0.5s later -> bypasses the 5s cooldown!
    now[0] = 201.5
    await brain.ui_event(ctx, {"kind": "report", "job_id": "j1", "name": "result", "data": {"ok": False}})
    assert len(fake.seen_messages) == 2
    assert len(ctx.session._backlog) == 4
    assert ctx.session._backlog[-1]["text"].startswith("[Agent] No worries Mrs. Wang")


def test_shipped_profiles_knowledge_and_credit_card_totals() -> None:
    found = load_profiles()
    assert {"default", "elder-iphone", "elder-huawei", "credit-card-bill"} <= set(found)

    # Public facts come from web search now, and private business rules live in [data].
    assert not found["elder-iphone"].knowledge
    assert not found["elder-huawei"].knowledge
    assert not found["credit-card-bill"].knowledge

    bill = found["credit-card-bill"]
    assert "rules" in bill.data
    stmt = bill.data["statement"]
    cat_sum = sum(float(item["amount"]) for item in bill.data["categories"])
    tx_sum = sum(float(item["amount"]) for item in bill.data["transactions"])
    assert cat_sum == pytest.approx(float(stmt["total_balance"]), abs=0.01)
    assert tx_sum == pytest.approx(float(stmt["total_balance"]), abs=0.01)


async def test_turn_look_up_caches_per_session_and_stays_silent_when_launching_ui() -> None:
    calls: list[str] = []

    async def fake_search(question: str) -> SearchResult:
        calls.append(question)
        return SearchResult(
            answer="1. Flip the left-side Ring/Silent switch toward the screen so no orange shows.",
            sources=[{"title": "support.apple.com", "url": "https://support.apple.com/en-us/118294"}],
            ms=120,
        )

    fake = ScriptedChatModel(
        responses=[
            AIMessage(content="", tool_calls=[{"name": "look_up", "args": {"question": "iPhone 13 iOS 18 silent switch"}, "id": "s1"}]),
            AIMessage(
                content="",
                tool_calls=[
                    {"name": "look_up", "args": {"question": "  iPhone 13   iOS 18 silent switch "}, "id": "s2"},
                    {"name": "generate_ui", "args": {"request": "iPhone 13 silent guide", "context": "Source: support.apple.com"}, "id": "u1"},
                ],
            ),
            AIMessage(content="I found the official Apple steps and put the guide on screen."),
        ],
        seen_messages=[],
    )
    brain = Brain(PRIMARY, None, model_factory=lambda _cfg: fake, search_fn=fake_search)
    ctx, started = _make_ctx(Session(id="s-search"))

    await brain.turn(ctx, "Why is my phone silent?")

    assert calls == ["iPhone 13 iOS 18 silent switch"]
    assert started == [("iPhone 13 silent guide", "Source: support.apple.com")]
    # Voice already said "let me look that up" and [UI] will announce the mounted screen; do not emit [Agent] say.
    assert [e["type"] for e in ctx.session._backlog] == ["transcript"]
    tool_msgs = [m for m in fake.seen_messages[2] if m.type == "tool"]
    cached_payload = json.loads(str(tool_msgs[1].content))
    assert cached_payload["cached"] is True
    assert cached_payload["sources"] == ["support.apple.com"]


async def test_turn_look_up_without_ui_speaks_answer() -> None:
    async def fake_search(_question: str) -> SearchResult:
        return SearchResult(answer="Boil for 8 minutes.", sources=[{"title": "example.com", "url": "https://example.com"}], ms=50)

    fake = ScriptedChatModel(
        responses=[
            AIMessage(content="", tool_calls=[{"name": "look_up", "args": {"question": "soft boiled egg time"}, "id": "s1"}]),
            AIMessage(content="About 6 to 8 minutes depending on how runny you like the yolk."),
        ],
        seen_messages=[],
    )
    brain = Brain(PRIMARY, None, model_factory=lambda _cfg: fake, search_fn=fake_search)
    ctx, started = _make_ctx(Session(id="s-search-only"))

    await brain.turn(ctx, "How long to boil an egg?")

    assert started == []
    assert [e["type"] for e in ctx.session._backlog] == ["transcript", "say"]
    assert ctx.session._backlog[1]["text"].startswith("[Agent] About 6 to 8 minutes")


async def test_turn_parallel_weather_attaches_raw_weather_to_ui_context() -> None:
    fake = ScriptedChatModel(
        responses=[
            AIMessage(
                content="",
                tool_calls=[
                    {"name": "generate_ui", "args": {"request": "3-day Beijing packing checklist", "context": "days=3"}, "id": "u1"},
                    {"name": "lookup_weather", "args": {"city": "Beijing"}, "id": "w1"},
                ],
            ),
            AIMessage(content="Sample Beijing weather is around 9 C and partly cloudy; building your packing list now."),
        ],
        seen_messages=[],
    )
    brain = Brain(PRIMARY, None, model_factory=lambda _cfg: fake)
    ctx, started = _make_ctx(Session(id="s-trip"))

    await brain.turn(ctx, "I'm going to Beijing for 3 days next week, make me a packing list")

    assert len(started) == 1
    assert started[0][0] == "3-day Beijing packing checklist"
    # Even when `generate_ui` appeared before `lookup_weather` in the same round,
    # `lookup_weather` runs first and its raw JSON is appended to `generate_ui.context`.
    assert '"city": "Beijing"' in started[0][1]
    assert '"temp_c": 9' in started[0][1]
    assert '"condition": "partly cloudy"' in started[0][1]


async def test_turn_omits_look_up_when_search_disabled() -> None:
    fake = ScriptedChatModel(responses=[AIMessage(content="Check the mute switch on the left side of the iPhone first.")], seen_messages=[])
    brain = Brain(PRIMARY, None, model_factory=lambda _cfg: fake)
    ctx, _ = _make_ctx(Session(id="s-no-search", search=False))

    await brain.turn(ctx, "Why is my phone muted?")

    assert fake.bound_tool_names == ["generate_ui", "lookup_weather", "calculate_mortgage"]
    sys_prompt = str(fake.seen_messages[0][0].content)
    assert "Both local knowledge base and web search are OFF" in sys_prompt
    assert "Never write a website name" in sys_prompt


async def test_turn_local_rag_binds_search_local_and_retrieves_paragraph() -> None:
    local_doc = "The community senior center is on the first floor of Building 2 by the East Gate.\n\nFree senior phone help hotline: 400-800-1234, daily 9 AM to 5 PM, with volunteer home visits every Wednesday afternoon."
    fake = ScriptedChatModel(
        responses=[
            AIMessage(content="", tool_calls=[{"name": "search_local", "args": {"question": "hotline and volunteer visit schedule"}, "id": "l1"}]),
            AIMessage(content="The free senior phone help hotline is 400-800-1234, and volunteers visit on Wednesday afternoons."),
        ],
        seen_messages=[],
    )
    brain = Brain(PRIMARY, None, model_factory=lambda _cfg: fake)
    ctx, started = _make_ctx(Session(id="s-local-both", search=True, local=True, local_text=local_doc))

    await brain.turn(ctx, "When do community volunteers visit to help with phone settings?")

    assert started == []
    assert fake.bound_tool_names == ["generate_ui", "lookup_weather", "calculate_mortgage", "search_local", "look_up"]
    sys_prompt = str(fake.seen_messages[0][0].content)
    assert "ALWAYS check the customer's local knowledge base FIRST" in sys_prompt
    tool_msgs = [m for m in fake.seen_messages[1] if m.type == "tool"]
    payload = json.loads(str(tool_msgs[0].content))
    assert payload["found"] is True
    assert "[Local knowledge base, paragraph 2]" in payload["text"]
    assert "400-800-1234" in payload["text"]
    assert [e["type"] for e in ctx.session._backlog] == ["transcript", "say"]


async def test_turn_local_only_omits_look_up() -> None:
    local_doc = "Property maintenance hotline: 021-55556666."
    fake = ScriptedChatModel(responses=[AIMessage(content="The property maintenance hotline is 021-55556666.")], seen_messages=[])
    brain = Brain(PRIMARY, None, model_factory=lambda _cfg: fake)
    ctx, _ = _make_ctx(Session(id="s-local-only", search=False, local=True, local_text=local_doc))

    await brain.turn(ctx, "What is the maintenance hotline?")

    assert fake.bound_tool_names == ["generate_ui", "lookup_weather", "calculate_mortgage", "search_local"]
    sys_prompt = str(fake.seen_messages[0][0].content)
    assert "Local knowledge base ONLY; web search is OFF" in sys_prompt


async def test_turn_attaches_raw_speech_transcript_without_duplicating_user_message() -> None:
    fake = ScriptedChatModel(
        responses=[
            AIMessage(content="Sure, building a pendulum demo for you now."),
            AIMessage(content="Okay."),
        ],
        seen_messages=[],
    )
    brain = Brain(PRIMARY, None, model_factory=lambda _cfg: fake)
    ctx, _ = _make_ctx(Session(id="s-asr"))

    # Simulate router appending `body.request` to history before calling `brain.turn`.
    ctx.session.history.append({"role": "user", "content": "Show a pendant demo"})
    await brain.turn(ctx, "Show a pendant demo", transcript="Show a pendulum demo")

    human_msgs = [m for m in fake.seen_messages[0] if m.type == "human"]
    assert len(human_msgs) == 1
    content = str(human_msgs[0].content)
    assert content.startswith("Show a pendant demo")
    assert "Raw user speech transcription: Show a pendulum demo" in content

    # When transcript matches request, no extra note is added.
    ctx2, _ = _make_ctx(Session(id="s-asr-same"))
    ctx2.session.history.append({"role": "user", "content": "Show a pendulum demo"})
    await brain.turn(ctx2, "Show a pendulum demo", transcript="Show a pendulum demo")
    human_msgs2 = [m for m in fake.seen_messages[1] if m.type == "human"]
    assert len(human_msgs2) == 1
    assert str(human_msgs2[0].content) == "Show a pendulum demo"


async def test_a_change_to_the_screen_on_display_revises_it() -> None:
    from littlepress_playground.aegis_live.session import Artifact

    fake = ScriptedChatModel(
        responses=[
            AIMessage(content="", tool_calls=[{"name": "revise_ui", "args": {"request": "Add a 6-hour forecast line"}, "id": "r1"}]),
            AIMessage(content="Adding it now."),
        ],
        seen_messages=[],
    )
    brain = Brain(PRIMARY, None, model_factory=lambda _cfg: fake)
    session = Session(id="s1")
    session.keep_program(Artifact(job_id="weather", program="p", sha256="x", host_meta=None, source="function App(){}"), [])
    revised: list[tuple[str, str | None]] = []

    async def start_ui(_ctx: TurnContext, request: str, context: str, *, base: str | None = None) -> str:
        revised.append((request, base))
        return "job-2"

    await brain.turn(TurnContext(session=session, _start_ui=start_ui), "Add a 6-hour forecast")

    assert "revise_ui" in fake.bound_tool_names
    assert revised == [("Add a 6-hour forecast line", "weather")]


async def test_revise_ui_is_offered_only_with_a_screen_on_display() -> None:
    fake = ScriptedChatModel(responses=[AIMessage(content="Hi.")], seen_messages=[])
    ctx, _ = _make_ctx()
    await Brain(PRIMARY, None, model_factory=lambda _cfg: fake).turn(ctx, "Hello")
    assert "revise_ui" not in fake.bound_tool_names


async def test_setting_a_value_changes_the_running_screen_without_a_new_version() -> None:
    from littlepress_playground.aegis_live.session import Artifact

    fake = ScriptedChatModel(
        responses=[
            AIMessage(content="", tool_calls=[
                {"name": "set_ui_value", "args": {"name": "length_m", "value": "2"}, "id": "s1"},
                {"name": "set_ui_value", "args": {"name": "length_m", "value": 9}, "id": "s2"},
                {"name": "set_ui_value", "args": {"name": "speed", "value": 1}, "id": "s3"},
            ]),
            AIMessage(content="摆长已经调到 2 米。"),
        ],
        seen_messages=[],
    )
    session = Session(id="s1")
    session.keep_program(Artifact(job_id="pendulum", program="p", sha256="x", host_meta=None, source="function App(){}"),
                         [{"name": "length_m", "type": "number", "value": 1, "min": 0.5, "max": 3}])
    ctx, started = _make_ctx(session)

    await Brain(PRIMARY, None, model_factory=lambda _cfg: fake).turn(ctx, "把摆长调到 2 米")

    assert "set_ui_value" in fake.bound_tool_names and started == []
    sets = [event for event in session._backlog if event["type"] == "set"]
    assert sets == [{"type": "set", "job_id": "pendulum", "name": "length_m", "value": 2}]  # 9 is out of range, speed unknown
    assert session.inputs["pendulum"][0]["value"] == 2
    answers = [m.content for m in fake.seen_messages[1] if m.type == "tool"]
    assert '"status": "ok"' in answers[0] and "out of range" in answers[1] and "no adjustable value" in answers[2]


def test_values_are_read_as_the_declared_type() -> None:
    from littlepress_playground.aegis_live.brain import coerce_input_value

    assert coerce_input_value({"type": "number", "min": 0, "max": 10}, "2.5") == (True, 2.5)
    assert coerce_input_value({"type": "number"}, "two")[0] is False
    assert coerce_input_value({"type": "boolean"}, "开") == (True, True)
    assert coerce_input_value({"type": "enum", "options": ["C", "F"]}, "F") == (True, "F")
    assert coerce_input_value({"type": "enum", "options": ["C", "F"]}, "K")[0] is False


def test_values_keep_their_json_type_and_stay_finite_and_short() -> None:
    from littlepress_playground.aegis_live.brain import _SetUiValueInput, coerce_input_value

    assert _SetUiValueInput.model_validate({"name": "zip", "value": 12345}).value == 12345
    assert coerce_input_value({"type": "string"}, _SetUiValueInput.model_validate({"name": "zip", "value": 12345}).value) == (True, "12345")
    assert coerce_input_value({"type": "enum", "options": ["1", "2"]}, 2) == (True, "2")
    assert coerce_input_value({"type": "boolean"}, 1) == (True, True)
    for raw in ("inf", "1e999", float("nan")):
        assert coerce_input_value({"type": "number"}, raw)[0] is False
    assert coerce_input_value({"type": "string"}, "x" * 201)[0] is False


async def test_a_value_is_not_set_on_a_screen_replaced_this_turn() -> None:
    from littlepress_playground.aegis_live.session import Artifact

    fake = ScriptedChatModel(
        responses=[
            AIMessage(content="", tool_calls=[
                {"name": "generate_ui", "args": {"request": "A pendulum on the Moon"}, "id": "g1"},
                {"name": "set_ui_value", "args": {"name": "length_m", "value": 2}, "id": "s1"},
            ]),
            AIMessage(content="正在做月球上的单摆。"),
        ],
        seen_messages=[],
    )
    session = Session(id="s1")
    session.keep_program(Artifact(job_id="old", program="p", sha256="x", host_meta=None, source="function App(){}"),
                         [{"name": "length_m", "type": "number", "value": 1, "min": 0.5, "max": 3}])
    ctx, started = _make_ctx(session)

    await Brain(PRIMARY, None, model_factory=lambda _cfg: fake).turn(ctx, "做一个月球上的单摆，摆长 2 米")

    assert started and not [e for e in session._backlog if e["type"] == "set"]
    assert session.inputs["old"][0]["value"] == 1
