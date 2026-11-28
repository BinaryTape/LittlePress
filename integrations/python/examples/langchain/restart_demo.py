"""Pause a marketing card, exit, and resume it in another process using SQLite.

Run ``start``, then ``show`` or ``tap`` with the same --db and --thread-id.
After restoring storage for an interrupted tap, use ``recover`` before retrying its ID.
Only ``start`` calls LittlePress; saved cards and taps use the local checkpoint.
SQLite is a Host-selected example backend, not a required SDK dependency.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
from pathlib import Path
import sqlite3
import sys
from typing import Any

from langchain_core.messages import HumanMessage
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver

from littlepress_integrations import CloudGenerator, HostActionError, HostBridge
from littlepress_integrations.langchain import pending_card, resume_with_action

sys.path.insert(0, str(Path(__file__).resolve().parent))
from marketing import follow_up_graph  # noqa: E402
from run_demo import render_target  # noqa: E402


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description=__doc__)
    result.add_argument("step", choices=["start", "show", "tap", "recover"])
    result.add_argument("--db", type=Path, required=True)
    result.add_argument("--thread-id", required=True)
    result.add_argument("--base-url", default="http://localhost:8080")
    result.add_argument("--engine", choices=["live", "offline"], default="offline")
    result.add_argument("--surface-id")
    result.add_argument("--action", default="campaign.budget.raise")
    result.add_argument("--payload", default='{"campaign_id":"c-autumn"}')
    result.add_argument("--invocation-id")
    return result


async def run(arguments: argparse.Namespace) -> dict[str, Any]:
    """Use the same graph and persistent thread in each independent process."""
    if arguments.step != "start" and not arguments.db.is_file():
        raise ValueError("Checkpoint file is missing; restore it before retrying this operation.")
    if arguments.step == "tap" and (not arguments.surface_id or not arguments.invocation_id):
        raise ValueError("A tap needs --surface-id and a stable --invocation-id.")
    payload = json.loads(arguments.payload)
    if not isinstance(payload, dict):
        raise ValueError("The tap payload must be a JSON object.")
    config = {"configurable": {"thread_id": arguments.thread_id}}
    token = os.environ.get("LITTLEPRESS_API_KEY", "")
    async with AsyncSqliteSaver.from_conn_string(str(arguments.db)) as saver:
        checkpoint = await saver.aget_tuple(config)
        if arguments.step == "start":
            if checkpoint is not None:
                raise ValueError("This thread already exists; use show or tap, or a new thread ID.")
            if not token:
                raise ValueError("Set LITTLEPRESS_API_KEY before starting a new card.")
            target = render_target(arguments.base_url, token)
        else:
            if checkpoint is None:
                raise ValueError("No saved conversation for this thread ID.")
            card = checkpoint.checkpoint["channel_values"].get("card")
            if not isinstance(card, dict) or card.get("status") != "ready":
                raise ValueError("This conversation has no ready card to restore.")
            target = {
                "protocol": "a2ui",
                "protocol_version": "1.0",
                "catalog": card["catalog"],
                "capabilities": [],
            }
        widgets = CloudGenerator(
            base_url=arguments.base_url, api_token=token, engine=arguments.engine
        )
        graph = follow_up_graph(widgets, render_target=target, checkpointer=saver)
        if arguments.step == "start":
            await graph.ainvoke(
                {"messages": [HumanMessage(content="Should we raise the Autumn launch budget?")]},
                config,
            )
        elif arguments.step == "recover":
            snapshot = await graph.aget_state(config)
            if snapshot.interrupts:
                raise ValueError("This card is waiting for a tap; use tap to make a choice.")
            if (snapshot.next and not snapshot.tasks) or any(
                task.name not in {"act", "act_on_late_tap"} for task in snapshot.tasks
            ):
                raise ValueError("Recovery only continues unfinished campaign actions.")
            if snapshot.tasks:
                # Resume persisted work without providing a new input or bypassing the SDK
                # tap guard. LangGraph reuses completed pending writes when available.
                await graph.ainvoke(None, config)
        elif arguments.step == "tap":
            await resume_with_action(
                graph,
                config,
                host=HostBridge(),
                surface_id=arguments.surface_id,
                action_name=arguments.action,
                payload=payload,
                invocation_id=arguments.invocation_id,
            )
        snapshot = await graph.aget_state(config)
        card = pending_card(snapshot) or snapshot.values.get("card")
        if not card or card.get("status") != "ready":
            raise ValueError(
                "Card generation failed; inspect the service before starting a new thread."
            )
        return {
            "thread_id": arguments.thread_id,
            "waiting": bool(snapshot.interrupts),
            "recovery_required": bool(snapshot.tasks) and not snapshot.interrupts,
            "card": {"status": card["status"], "artifact": card["artifact"]},
            "ads_log": snapshot.values.get("ads_log", []),
        }


def main(arguments: argparse.Namespace) -> int:
    try:
        result = asyncio.run(run(arguments))
    except sqlite3.Error:
        print(
            json.dumps(
                {
                    "error": "Checkpoint storage is unavailable or invalid. Restore it first; "
                    "if a tap was interrupted, run recover before retrying its original ID."
                }
            )
        )
        return 2
    except (HostActionError, ValueError) as exc:
        print(json.dumps({"error": str(exc)}))
        return 2
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(parser().parse_args()))
