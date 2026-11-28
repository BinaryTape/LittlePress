"""Run the marketing agent's three flows against a LittlePress service.

    uv run --directory integrations/python --extra langchain \\
      python examples/langchain/run_demo.py --base-url http://127.0.0.1:8080 --engine offline

The token is read from ``LITTLEPRESS_API_KEY`` (or ``--token``). The script prints what your
Web app would show at each step and writes the report, the card and the answer to ``--out`` as JSON. A
browser would render them with the LittlePress Web renderer and send the tap to your
server; this script plays the browser by pressing a button the card really shows. With
``--check`` it exits non-zero when a flow does not end the way it should (the integration
gate runs it this way).
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from pathlib import Path
from collections.abc import Mapping
from typing import Any
from uuid import uuid4

import httpx
from langchain_core.messages import HumanMessage

from littlepress_integrations import (
    CloudAnswerCompiler,
    CloudGenerator,
    CloudReportClient,
    HostBridge,
)
from littlepress_integrations.langchain import pending_card, resume_with_action

sys.path.insert(0, str(Path(__file__).resolve().parent))
from marketing import answer_graph, daily_report_graph, follow_up_graph  # noqa: E402


def render_target(base_url: str, token: str) -> dict[str, Any]:
    """The catalog this service can render, from ``GET /v1/catalogs``."""
    response = httpx.get(
        f"{base_url.rstrip('/')}/v1/catalogs",
        headers={"Authorization": f"Bearer {token}"},
        timeout=30,
    )
    response.raise_for_status()
    catalog = response.json()["catalogs"][0]
    return {
        "protocol": "a2ui",
        "protocol_version": "1.0",
        "catalog": {"id": catalog["id"], "version": catalog["version"]},
        "capabilities": [],
    }


def buttons(card: Mapping[str, Any]) -> list[dict[str, Any]]:
    """The buttons on a card and the payload each would send, resolved as a renderer does:
    every ``{"path": ...}`` in the button's event context is read from the data model."""
    found: list[dict[str, Any]] = []
    for message in card["artifact"]["messages"]:
        surface = message.get("createSurface")
        if not surface:
            continue
        model = surface.get("dataModel", {})
        for component in surface.get("components", []):
            event = (component.get("tapAction") or component.get("action") or {}).get("event")
            if not event:
                continue
            payload = {
                key: _read(model, value["path"])
                if isinstance(value, dict) and "path" in value
                else value
                for key, value in (event.get("context") or {}).items()
                if not key.startswith("_")
            }
            found.append(
                {"action": event["name"], "label": component.get("label"), "payload": payload}
            )
    return found


def _read(model: Any, pointer: str) -> Any:
    node = model
    for part in pointer.strip("/").split("/"):
        part = part.replace("~1", "/").replace("~0", "~")
        node = node[int(part)] if isinstance(node, list) else node[part]
    return node


def press(card: Mapping[str, Any], action: str) -> dict[str, Any]:
    for button in buttons(card):
        if button["action"] == action:
            return button
    raise SystemExit(
        f"The card shows no {action} button; it shows {[b['action'] for b in buttons(card)]}."
    )


async def daily_report(reports: CloudReportClient, out: Path) -> dict[str, Any]:
    print("\n== 1. Daily report: three tool calls, one report")
    result: dict[str, Any] = await daily_report_graph(reports).ainvoke({"date": "2026-10-11"})
    report = result["report"]
    print(f"   outcome: {report['status']} ({result['delivered']})")
    if report["status"] == "ready":
        document = report["report"]
        print(f"   title:   {document['title']}")
        print(f"   answer:  {report['answer'][:160]}")
        print(f"   sections: {[section['title'] for section in document['sections']]}")
        print(f"   issues:  {[issue['message'] for issue in report['issues']] or 'none'}")
        (out / "report.json").write_text(
            json.dumps(document, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        print(f"   saved:   {out / 'report.json'}")
    return result


async def follow_up(widgets: CloudGenerator, target: dict[str, Any], out: Path) -> dict[str, Any]:
    print("\n== 2. Follow-up: a card with buttons, a tap, and the graph continues")
    graph = follow_up_graph(widgets, render_target=target)
    config = {"configurable": {"thread_id": f"chat-{uuid4().hex[:8]}"}}
    host = HostBridge()
    question = HumanMessage(content="Should we put more budget into the Autumn launch campaign?")
    await graph.ainvoke({"messages": [question]}, config)

    card = pending_card(await graph.aget_state(config))
    if card is None:
        state = await graph.aget_state(config)
        print(f"   no card: {state.values.get('card', {}).get('error')}")
        return dict(state.values)
    (out / "card.json").write_text(
        json.dumps(
            {"status": card["status"], "artifact": card["artifact"]}, ensure_ascii=False, indent=2
        ),
        encoding="utf-8",
    )
    print(f"   paused on card {card['artifact']['surface_id']} (saved to {out / 'card.json'})")
    for button in buttons(card):
        print(f"   button:  {button['label']!r} -> {button['action']} {button['payload']}")

    tap = press(card, "campaign.budget.raise")
    print(f"   tap:     {tap['label']!r}")
    result = await resume_with_action(
        graph,
        config,
        host=host,
        surface_id=card["artifact"]["surface_id"],
        action_name=tap["action"],
        payload=tap["payload"],
    )
    print(f"   reply:   {result['messages'][-1].content}")

    late = press(card, "campaign.pause")
    print(f"   later tap on the same card: {late['label']!r} (the flow had ended: a new turn)")
    result = await resume_with_action(
        graph,
        config,
        host=host,
        surface_id=card["artifact"]["surface_id"],
        action_name=late["action"],
        payload=late["payload"],
    )
    print(f"   reply:   {result['messages'][-1].content}")
    return dict(result)


def components(artifact: Mapping[str, Any]) -> list[str]:
    """The component types an artifact draws, in order."""
    create = artifact["messages"][0]["createSurface"]
    return [component["component"] for component in create["components"]]


async def answer(compiler: CloudAnswerCompiler, out: Path) -> list[dict[str, Any]]:
    print("\n== 3. An answer LittlePress draws while the model writes it, then a plain one")
    graph = answer_graph(compiler)
    config = {"configurable": {"thread_id": f"answers-{uuid4().hex[:8]}"}}
    for lpmdx in (True, False):
        values = {
            "messages": [HumanMessage(content="How did the channels do yesterday?")],
            "lpmdx": lpmdx,
        }
        shown: dict[str, dict[str, Any]] = {}  # what the app shows, one entry per turn_id
        result: dict[str, Any] = {}
        async for mode, chunk in graph.astream(values, config, stream_mode=["custom", "values"]):
            if mode == "custom":
                # In your app: store a snapshot's scripts, then forward the frame. A later
                # attempt of the same turn replaces the earlier one in place.
                shown[chunk["turn_id"]] = chunk
            else:
                result = chunk
        turn = result["answer"]
        events = [frame["event"] for frame in shown.values()]
        print(
            f"   switch {'on ' if lpmdx else 'off'}: rendered by {turn['rendered_by']}, last frame {events}"
        )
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
    # History: each AIMessage the node added names its turn; `answers` holds the turn.
    state = (await graph.aget_state(config)).values
    history = [
        state["answers"][message.id]
        for message in state["messages"]
        if "littlepress_answer" in message.additional_kwargs
    ]
    print(f"   history: {[turn['rendered_by'] for turn in history]}")
    return history


async def main(arguments: argparse.Namespace) -> int:
    token = arguments.token or os.environ.get("LITTLEPRESS_API_KEY", "")
    if not token:
        raise SystemExit("Set LITTLEPRESS_API_KEY or pass --token.")
    out = Path(arguments.out)
    out.mkdir(parents=True, exist_ok=True)
    reports = CloudReportClient(
        base_url=arguments.base_url, api_token=token, engine=arguments.engine
    )
    widgets = CloudGenerator(base_url=arguments.base_url, api_token=token, engine=arguments.engine)

    daily = await daily_report(reports, out)
    chat = await follow_up(widgets, render_target(arguments.base_url, token), out)
    turns = await answer(CloudAnswerCompiler(base_url=arguments.base_url, api_token=token), out)

    if arguments.check:
        report = daily["report"]
        assert report["status"] == "ready", report
        assert report["report"]["sections"] and report["answer"], report
        assert len(daily["messages"][0].tool_calls) == 3, "three tool results went into the report"
        assert chat.get("ads_log") == [
            "campaign.budget.raise:c-autumn",
            "campaign.pause:c-autumn",
        ], chat.get("ads_log")
        drawn, plain = turns
        assert drawn["rendered_by"] == "littlepress" and not drawn["artifact"].get("diagnostics")
        drawn_types = components(drawn["artifact"])
        assert "InsightChart_BarChart" in drawn_types and "LPButton_Default" in drawn_types
        assert plain["rendered_by"] == "host" and not plain["enabled"] and plain["text"]
        print(
            "\n[check] daily report ready; card tap resumed the graph; late tap started a new "
            "turn; the answer was drawn with its chart and button, and shown as text when off."
        )
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--base-url", default="http://localhost:8080")
    parser.add_argument("--token")
    parser.add_argument("--engine", choices=["live", "offline"], default=None)
    parser.add_argument("--out", default="tmp/langchain-demo")
    parser.add_argument("--check", action="store_true")
    raise SystemExit(asyncio.run(main(parser.parse_args())))
