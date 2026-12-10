"""A Google ADK agent whose answers LittlePress draws, run against a LittlePress service.

    uv run --directory integrations/python --extra adk \\
      python examples/adk/run_adk_demo.py --base-url http://127.0.0.1:8080

The token is read from ``LITTLEPRESS_API_KEY`` (or ``--token``). ``ScriptedModel`` stands
where your Gemini model goes, so the demo needs no model key: it says what it is about to do,
calls a tool, then writes the answer word by word, in LP-MDX when its system instruction holds
the authoring guide and in Markdown when it does not.

The same question is asked twice in one session: with the switch on, LittlePress draws the
answer while it is written; with it off, the Host shows the text. The script prints what your
app would show and writes the drawn answer to ``--out``. With ``--check`` it exits non-zero
when a turn does not end the way it should.
"""

from __future__ import annotations

import argparse
import asyncio
from collections.abc import AsyncGenerator
import json
import os
from pathlib import Path
from typing import Any

from google.adk.agents import LlmAgent
from google.adk.agents.run_config import RunConfig, StreamingMode  # type: ignore[attr-defined]
from google.adk.apps import App
from google.adk.models.base_llm import BaseLlm
from google.adk.models.llm_request import LlmRequest
from google.adk.models.llm_response import LlmResponse
from google.adk.runners import Runner
from google.adk.sessions import InMemorySessionService
from google.genai import types

from littlepress_integrations import CloudAnswerCompiler
from littlepress_integrations.adk import AnswerTurn, answer_callback, stream_answer

# --- The team's own tool and data (made-up numbers) --------------------------------------------

CHANNELS = [
    {"channel": "Search ads", "spend": 12000, "leads": 340, "conversions": 41},
    {"channel": "Social", "spend": 8000, "leads": 210, "conversions": 18},
    {"channel": "Email", "spend": 1500, "leads": 95, "conversions": 12},
    {"channel": "Creators", "spend": 6000, "leads": 120, "conversions": 9},
]


def get_channel_metrics(date: str) -> dict[str, Any]:
    """Spend, leads and conversions per marketing channel for one day."""
    return {"date": date, "currency": "CNY", "channels": CHANNELS}


#: What an answer's buttons may do. The payload is written in the answer and checked against
#: the schema when the app sends the tap back.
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

# --- The model: scripted here ------------------------------------------------------------------

BEFORE_TOOL = "Let me look at yesterday's channel numbers."

LPMDX_ANSWER = """Search ads brought the most conversions yesterday (**41**), and Creators the fewest.

<chart type="bar" data="/data/channels" xAxis="channel" series="conversions" title="Conversions by channel"/>

<card padding="md" background="muted">
<title size="sm">Creator week</title>
<text color="muted">9 conversions on ¥6,000 of spend.</text>
<button action="campaign.pause" payload='{"campaign_id": "c-creator"}' variant="outline">Pause Creator week</button>
</card>
"""

PLAIN_ANSWER = """Search ads brought the most conversions yesterday (**41**), and Creators the fewest (9 on ¥6,000 of spend). Consider pausing Creator week.
"""


def _words(text: str) -> list[str]:
    pieces = text.split(" ")
    return [piece + " " for piece in pieces[:-1]] + [pieces[-1]]


class ScriptedModel(BaseLlm):
    """Stands for your model. Streams fragments, then the whole response, as Gemini does with
    ``StreamingMode.SSE``."""

    model: str = "scripted-demo"

    async def generate_content_async(
        self, llm_request: LlmRequest, stream: bool = False
    ) -> AsyncGenerator[LlmResponse, None]:
        last = llm_request.contents[-1] if llm_request.contents else None
        after_tool = any(part.function_response for part in (last.parts or [])) if last else False
        if not after_tool:
            call = types.Part(
                function_call=types.FunctionCall(
                    name="get_channel_metrics", args={"date": "2026-10-11"}
                )
            )
            for piece in _words(BEFORE_TOOL):
                yield _text(piece, partial=True)
            yield LlmResponse(
                content=types.Content(role="model", parts=[types.Part(text=BEFORE_TOOL), call]),
                usage_metadata=_NO_TOKENS,
            )
            return
        guided = "LP-MDX" in str(llm_request.config.system_instruction or "")
        answer = LPMDX_ANSWER if guided else PLAIN_ANSWER
        for piece in _words(answer):
            await asyncio.sleep(0.01)
            yield _text(piece, partial=True)
        yield _text(answer)


#: A real model reports its token use with each response; ADK logs a warning without it.
_NO_TOKENS = types.GenerateContentResponseUsageMetadata(
    prompt_token_count=0, candidates_token_count=0, total_token_count=0
)


def _text(value: str, *, partial: bool = False) -> LlmResponse:
    return LlmResponse(
        content=types.Content(role="model", parts=[types.Part(text=value)]),
        partial=True if partial else None,
        usage_metadata=_NO_TOKENS,
    )


# --- The Host ----------------------------------------------------------------------------------


def make_runner(compiler: CloudAnswerCompiler) -> Runner:
    agent = LlmAgent(
        name="marketing",
        model=ScriptedModel(),
        instruction="You answer the {team} team's questions about marketing channels.",
        tools=[get_channel_metrics],
        before_model_callback=answer_callback(compiler),
    )
    return Runner(
        app=App(name="littlepress_adk_demo", root_agent=agent),
        session_service=InMemorySessionService(),
        auto_create_session=True,
    )


def components(artifact: dict[str, Any]) -> list[str]:
    """The component types an artifact draws, in order."""
    create = artifact["messages"][0]["createSurface"]
    return [component["component"] for component in create["components"]]


async def answer_turn(
    runner: Runner, compiler: CloudAnswerCompiler, *, session_id: str, lpmdx: bool
) -> AnswerTurn:
    question = types.Content(role="user", parts=[types.Part(text="How did the channels do?")])
    events = runner.run_async(
        user_id="demo-user",
        session_id=session_id,
        new_message=question,
        state_delta={"team": "marketing"},
        run_config=RunConfig(streaming_mode=StreamingMode.SSE),
    )
    turn = stream_answer(
        events,
        compiler,
        locale="en",
        enabled=lpmdx,
        instructions="For the marketing team. Lead with the channel that needs a decision.",
        actions=ANSWER_ACTIONS,
        data={"channels": CHANNELS},
    )
    shown: dict[str, dict[str, Any]] = {}  # what the app shows, one entry per turn_id
    async for item in turn:
        if isinstance(item, dict):
            # An answer frame. In your app: store a snapshot's scripts, then forward it.
            shown[item["turn_id"]] = item
        else:
            # An ADK event: show tool progress as you like. The answering agent's text reaches
            # the app as frames, so do not also show it raw.
            for call in item.get_function_calls():
                print(f"   tool:    {call.name}({call.args})")
    result = turn.result
    events_seen = [frame["event"] for frame in shown.values()]
    print(
        f"   switch {'on ' if lpmdx else 'off'}: rendered by {result['rendered_by']}, "
        f"last frame {events_seen}"
    )
    return result


async def main(arguments: argparse.Namespace) -> int:
    token = arguments.token or os.environ.get("LITTLEPRESS_API_KEY", "")
    if not token:
        raise SystemExit("Set LITTLEPRESS_API_KEY or pass --token.")
    out = Path(arguments.out)
    out.mkdir(parents=True, exist_ok=True)
    compiler = CloudAnswerCompiler(base_url=arguments.base_url, api_token=token)
    runner = make_runner(compiler)

    print("\n== An answer LittlePress draws while the agent writes it, then a plain one")
    history: dict[str, AnswerTurn] = {}  # every turn by its ADK invocation id, for history
    for lpmdx in (True, False):
        turn = await answer_turn(runner, compiler, session_id="demo-session", lpmdx=lpmdx)
        history[turn["message_id"]] = turn
        if turn["rendered_by"] == "littlepress":
            artifact = turn["artifact"]
            print(f"   draws:   {components(artifact)}")
            print(f"   diagnostics: {artifact.get('diagnostics') or 'none'}")
            (out / "answer.json").write_text(
                json.dumps(artifact, ensure_ascii=False, indent=2), encoding="utf-8"
            )
            print(f"   saved:   {out / 'answer.json'}")
        else:
            print(f"   text:    {turn['text'][:80]!r}…")
    print(f"   history: {[turn['rendered_by'] for turn in history.values()]}")

    if arguments.check:
        drawn, plain = history.values()
        assert drawn["rendered_by"] == "littlepress", drawn.get("error")
        assert not drawn["artifact"].get("diagnostics"), drawn["artifact"]["diagnostics"]
        drawn_types = components(drawn["artifact"])
        assert "InsightChart_BarChart" in drawn_types and "LPButton_Default" in drawn_types
        assert drawn["text"].startswith(BEFORE_TOOL + "\n\n"), drawn["text"][:80]
        assert plain["rendered_by"] == "host" and not plain["enabled"] and plain["text"]
        print(
            "\n[check] the answer was drawn with its chart and button, the text before the "
            "tool call kept as its own paragraph, and shown as text when off."
        )
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--base-url", default="http://localhost:8080")
    parser.add_argument("--token")
    parser.add_argument("--out", default="tmp/adk-demo")
    parser.add_argument("--check", action="store_true")
    raise SystemExit(asyncio.run(main(parser.parse_args())))
