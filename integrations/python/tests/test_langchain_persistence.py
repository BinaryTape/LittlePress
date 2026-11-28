"""Restart the public marketing example in real processes with an official SQLite saver."""

from __future__ import annotations

from contextlib import redirect_stdout
import io
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
from typing import Any
from unittest.mock import patch

import pytest

# SQLite is chosen by the Host, not installed by the SDK's langchain extra.
# The module's dev group installs it; customer environments can choose another backend.
pytest.importorskip("langgraph.checkpoint.sqlite.aio")

EXAMPLE = Path(__file__).resolve().parents[1] / "examples" / "langchain"


def invoke(db: Path, step: str, *arguments: str) -> tuple[int, dict[str, Any]]:
    result = subprocess.run(
        [sys.executable, str(Path(__file__).resolve()), str(db), step, *arguments],
        cwd=db.parent,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert result.returncode in (0, 2), result.stderr
    return result.returncode, json.loads(result.stdout)


def tap(db: Path, card: dict[str, Any], *arguments: str) -> tuple[int, dict[str, Any]]:
    return invoke(
        db,
        "tap",
        "--surface-id",
        card["artifact"]["surface_id"],
        "--invocation-id",
        "tap-1",
        *arguments,
    )


def test_a_saved_card_survives_process_exit_and_retried_taps(tmp_path: Path) -> None:
    db = tmp_path / "chat.sqlite"
    code, started = invoke(db, "start")
    assert code == 0 and started["waiting"] and started["ads_log"] == []
    card = started["card"]
    code, reopened = invoke(db, "show")
    assert code == 0 and reopened["waiting"] and reopened["card"] == card
    assert reopened["pid"] != started["pid"]

    code, acted = tap(db, card)
    assert code == 0 and not acted["waiting"]
    assert acted["ads_log"] == ["campaign.budget.raise:c-autumn"]
    assert acted["pid"] not in (started["pid"], reopened["pid"])
    assert acted["card"] == card

    # A completed flow accepts another tap as a new turn; the example Host checks its ID.
    code, repeated = tap(db, card)
    assert code == 0 and repeated["ads_log"] == acted["ads_log"]
    code, paused_campaign = tap(db, card, "--invocation-id", "tap-2", "--action", "campaign.pause")
    assert code == 0 and paused_campaign["ads_log"] == [
        "campaign.budget.raise:c-autumn",
        "campaign.pause:c-autumn",
    ]
    code, saved = invoke(db, "show")
    assert code == 0 and saved["ads_log"] == paused_campaign["ads_log"]
    assert (tmp_path / "generation.log").read_text() == "generated\n"


@pytest.mark.parametrize(
    "arguments",
    [
        ("--payload", "{}"),
        ("--payload", '{"campaign_id":12}'),
        ("--payload", '{"campaign_id":"c-brand"}'),
        ("--payload", '{"campaign_id":"c-autumn","extra":true}'),
        ("--payload", "[]"),
        ("--action", "undeclared.action"),
        ("--surface-id", "unknown-surface"),
        ("--thread-id", "another-chat"),
    ],
)
def test_refused_taps_leave_the_saved_pause_available(
    tmp_path: Path, arguments: tuple[str, ...]
) -> None:
    db = tmp_path / "chat.sqlite"
    _, started = invoke(db, "start")
    code, refused = tap(db, started["card"], *arguments)
    assert code == 2 and refused["error"]
    code, reopened = invoke(db, "show")
    assert code == 0 and reopened["waiting"] and reopened["ads_log"] == []
    assert reopened["card"] == started["card"]
    code, result = tap(db, started["card"])
    assert code == 0 and result["ads_log"] == ["campaign.budget.raise:c-autumn"]
    assert (tmp_path / "generation.log").read_text() == "generated\n"


def test_a_changed_campaign_is_refused_after_the_flow_completed(tmp_path: Path) -> None:
    db = tmp_path / "chat.sqlite"
    _, started = invoke(db, "start")
    assert tap(db, started["card"])[0] == 0
    code, refused = tap(
        db,
        started["card"],
        "--invocation-id",
        "changed-campaign",
        "--payload",
        '{"campaign_id":"c-brand"}',
    )
    assert code == 2 and refused["error"]
    _, reopened = invoke(db, "show")
    assert reopened["ads_log"] == ["campaign.budget.raise:c-autumn"]
    code, corrected = tap(db, started["card"], "--invocation-id", "changed-campaign")
    assert code == 0 and corrected["ads_log"] == [
        "campaign.budget.raise:c-autumn",
        "campaign.budget.raise:c-autumn",
    ]


@pytest.mark.parametrize("completed_first", [False, True])
def test_a_failed_final_checkpoint_can_be_recovered_before_retrying_a_tap(
    tmp_path: Path, completed_first: bool
) -> None:
    db = tmp_path / "chat.sqlite"
    _, started = invoke(db, "start")
    card = started["card"]
    arguments = ["--invocation-id", "pending-tap"]
    expected = ["campaign.budget.raise:c-autumn"]
    if completed_first:
        assert tap(db, card)[0] == 0
        arguments += ["--action", "campaign.pause"]
        expected.append("campaign.pause:c-autumn")

    # Locate the successful business result checkpoint using a copy: LangGraph versions
    # can insert different internal routing steps when a tap starts a new turn.
    calibration_dir = tmp_path / "calibration"
    calibration_dir.mkdir()
    calibration_db = calibration_dir / "chat.sqlite"
    with sqlite3.connect(db) as connection, sqlite3.connect(calibration_db) as calibration:
        connection.backup(calibration)
    code, successful = tap(calibration_db, card, *arguments)
    assert code == 0 and successful["ads_log"] == expected
    with sqlite3.connect(calibration_db) as calibration:
        metadata = calibration.execute("SELECT metadata FROM checkpoints").fetchall()
        final_step = max(json.loads(row[0])["step"] for row in metadata)
    with sqlite3.connect(db) as connection:
        connection.execute(
            f"""CREATE TRIGGER fail_final_checkpoint BEFORE INSERT ON checkpoints
            WHEN json_extract(CAST(NEW.metadata AS TEXT), '$.step') = {final_step}
            BEGIN SELECT RAISE(ABORT, 'injected checkpoint write failure'); END"""
        )
    code, failed = tap(db, card, *arguments)
    assert code == 2 and "storage" in failed["error"]
    with sqlite3.connect(db) as connection:
        connection.execute("DROP TRIGGER fail_final_checkpoint")
    _, unfinished = invoke(db, "show")
    assert not unfinished["waiting"]
    # Pending writes and the final checkpoint are asynchronous. A failed final write
    # may leave either the business result or only its input durably saved.
    assert unfinished["ads_log"] in (expected[:-1], expected)
    saved_result = unfinished["ads_log"] == expected
    if not completed_first:
        assert unfinished["recovery_required"]
        code, blocked = tap(db, card, *arguments)
        assert code == 2 and "has not finished" in blocked["error"]
    calls_before_recovery = (tmp_path / "action.log").read_text()

    code, recovered = invoke(db, "recover")
    assert code == 0 and recovered["ads_log"] == expected
    assert recovered["recovery_required"] is False
    calls_after_recovery = (tmp_path / "action.log").read_text()
    assert calls_after_recovery == calls_before_recovery + ("" if saved_result else "called\n")
    code, retried = tap(db, card, *arguments)
    assert code == 0 and retried["ads_log"] == expected
    assert (tmp_path / "generation.log").read_text() == "generated\n"


def test_recover_leaves_a_waiting_card_available_for_a_normal_tap(tmp_path: Path) -> None:
    db = tmp_path / "chat.sqlite"
    _, started = invoke(db, "start")
    code, refused = invoke(db, "recover")
    assert code == 2 and "waiting for a tap" in refused["error"]
    _, reopened = invoke(db, "show")
    assert reopened["waiting"] and reopened["card"] == started["card"]
    assert tap(db, started["card"])[0] == 0


def test_recover_is_a_noop_after_the_flow_completed(tmp_path: Path) -> None:
    db = tmp_path / "chat.sqlite"
    _, started = invoke(db, "start")
    _, acted = tap(db, started["card"])
    code, recovered = invoke(db, "recover")
    assert code == 0 and recovered["ads_log"] == acted["ads_log"]
    assert recovered["recovery_required"] is False
    assert (tmp_path / "action.log").read_text() == "called\n"
    assert (tmp_path / "generation.log").read_text() == "generated\n"


def test_recover_refuses_to_resume_a_scheduled_generation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import asyncio

    from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver
    from littlepress_integrations import CloudGenerator
    from test_langchain import RENDER_TARGET

    monkeypatch.syspath_prepend(str(EXAMPLE))
    from marketing import follow_up_graph

    db = tmp_path / "chat.sqlite"
    invoke(db, "start")

    async def schedule_generation() -> None:
        async with AsyncSqliteSaver.from_conn_string(str(db)) as saver:
            graph = follow_up_graph(
                CloudGenerator(base_url="http://127.0.0.1:1"),
                render_target=RENDER_TARGET,
                checkpointer=saver,
            )
            await graph.aupdate_state(
                {"configurable": {"thread_id": "nas-chat"}}, {"action": None}, as_node="tools"
            )

    asyncio.run(schedule_generation())
    code, refused = invoke(db, "recover")
    assert code == 2 and "only continues unfinished campaign actions" in refused["error"]
    assert (tmp_path / "generation.log").read_text() == "generated\n"
    assert not (tmp_path / "action.log").exists()


def test_missing_or_corrupt_storage_never_starts_a_new_generation(tmp_path: Path) -> None:
    db = tmp_path / "chat.sqlite"
    code, missing = invoke(db, "show")
    assert code == 2 and "missing" in missing["error"]
    assert not db.exists()
    db.write_bytes(b"not a sqlite database")
    code, corrupt = invoke(db, "show")
    assert code == 2 and "storage" in corrupt["error"]
    assert not (tmp_path / "generation.log").exists()


def test_start_refuses_to_overwrite_a_saved_conversation(tmp_path: Path) -> None:
    db = tmp_path / "chat.sqlite"
    _, started = invoke(db, "start")
    code, refused = invoke(db, "start")
    assert code == 2 and "already exists" in refused["error"]
    _, reopened = invoke(db, "show")
    assert reopened["card"] == started["card"] and reopened["waiting"]
    assert (tmp_path / "generation.log").read_text() == "generated\n"


def test_the_example_refuses_to_reuse_a_tap_id_for_another_operation(tmp_path: Path) -> None:
    db = tmp_path / "chat.sqlite"
    _, started = invoke(db, "start")
    assert tap(db, started["card"])[0] == 0
    code, refused = tap(db, started["card"], "--action", "campaign.pause")
    assert code == 2 and "different operation" in refused["error"]
    _, reopened = invoke(db, "show")
    assert reopened["ads_log"] == ["campaign.budget.raise:c-autumn"]


def worker() -> int:
    """Replace only the API boundary; run the real graph, saver, HostBridge and resume helper."""
    from collections.abc import AsyncIterator

    from littlepress_foundation.contracts import GenerateRequest, GenerationEvent
    from _helpers import artifact
    from test_langchain import RENDER_TARGET

    sys.path.insert(0, str(EXAMPLE))
    import restart_demo
    import marketing

    db, step, *extra = sys.argv[1:]
    generation_log = Path(db).parent / "generation.log"

    class Widgets:
        def __init__(self, **kwargs: Any) -> None:
            pass

        async def generate(self, request: GenerateRequest) -> AsyncIterator[GenerationEvent]:
            # A restart has no client memory, and must not need the generation service.
            assert step == "start", "Resuming must not regenerate the card"
            with generation_log.open("a") as output:
                output.write("generated\n")
            card = artifact().model_dump(mode="json")
            card.update(request_id=request.request_id)
            surface = card["messages"][0]["createSurface"]
            surface["dataModel"]["campaign_id"] = "c-autumn"
            for action in request.actions.allowed:
                identifier = f"button.{action.name}"
                surface["components"][0]["children"].append(identifier)
                surface["components"].append(
                    {
                        "id": identifier,
                        "component": "lp.button",
                        "label": action.label,
                        "tapAction": {
                            "event": {
                                "name": action.name,
                                "context": {"campaign_id": {"path": "/campaign_id"}},
                            }
                        },
                    }
                )
            yield GenerationEvent.model_validate(
                {
                    "contract_version": "1.0",
                    "event": "completed",
                    "request_id": request.request_id,
                    "run_id": card["run_id"],
                    "sequence": 0,
                    "stage": "completed",
                    "artifact": card,
                }
            )

    if step == "start":
        os.environ["LITTLEPRESS_API_KEY"] = "lp_test_restart_only"
    else:
        os.environ.pop("LITTLEPRESS_API_KEY", None)
    arguments = restart_demo.parser().parse_args(
        [step, "--db", db, "--thread-id", "nas-chat", *extra]
    )
    carry_out = marketing._carry_out

    def observe_action(state: Any, action: Any) -> Any:
        with (Path(db).parent / "action.log").open("a") as output:
            output.write("called\n")
        return carry_out(state, action)

    output = io.StringIO()
    with (
        patch.object(marketing, "_carry_out", observe_action),
        patch.object(restart_demo, "CloudGenerator", Widgets),
        patch.object(restart_demo, "render_target", return_value=RENDER_TARGET),
        redirect_stdout(output),
    ):
        code = restart_demo.main(arguments)
    print(json.dumps({"pid": os.getpid(), **json.loads(output.getvalue())}))
    return code


if __name__ == "__main__":
    raise SystemExit(worker())
