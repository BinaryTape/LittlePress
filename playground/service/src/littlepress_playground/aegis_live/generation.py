"""Build the screens of a conversation: which may start, how each is announced, and its versions.

The program itself is written, checked and repaired by the generation service
(``program_service.py``). A ready program is kept in the session and announced twice: a ``ui``
event for the page and a ``say`` event for the voice model, so it can explain it.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import hashlib
import json
import logging
import math
import secrets
from time import perf_counter
from typing import Any

from littlepress_playground.aegis_live.profiles import ui_addendum
from littlepress_playground.aegis_live.program_service import ProgramError, ProgramService, WrittenProgram
from littlepress_playground.aegis_live.session import Artifact, TurnContext

log = logging.getLogger("uvicorn.error")

# Screens one session may be building at once, and all sessions together.
MAX_JOBS_PER_SESSION = 2
MAX_JOBS = 8


class GenerationError(RuntimeError):
    pass


@dataclass
class Timing:
    started: float = field(default_factory=perf_counter)
    steps: list[dict[str, Any]] = field(default_factory=list)

    def ms(self) -> int:
        return round((perf_counter() - self.started) * 1000)

    def mark(self, step: str) -> None:
        self.steps.append({"step": step, "ms": self.ms()})


def keep_values(inputs: list[dict[str, Any]], earlier: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """A new version of a program starts from the values the person set on the old one: an input
    of the same name and type keeps its value, within the new bounds and choices."""
    before = {item["name"]: item for item in earlier if isinstance(item, dict) and "name" in item}
    for item in inputs:
        old = before.get(item["name"])
        if old is None or old.get("type") != item["type"]:
            continue
        value = old.get("value")
        if item["type"] == "number":
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                continue
            if "min" in item and value < item["min"] or "max" in item and value > item["max"]:
                continue
        elif item["type"] == "enum" and value not in item.get("options", []):
            continue
        elif item["type"] == "string" and not isinstance(value, str) or item["type"] == "boolean" and not isinstance(value, bool):
            continue
        item["value"] = value
    return inputs


def host_meta(inputs: list[dict[str, Any]]) -> dict[str, Any]:
    """The run page's meta file: declared ports and starting state (enum travels as string)."""
    return {
        "inputs": {item["name"]: {"type": "string" if item["type"] == "enum" else item["type"], "nullable": False} for item in inputs},
        "outputs": {},
        "actions": {},
        "state": {"revision": 0, "inputs": {item["name"]: item["value"] for item in inputs}},
    }


def describe_inputs(inputs: list[dict[str, Any]]) -> str:
    parts = []
    for item in inputs:
        label = f"{item['name']} ({item['description']}" if item["description"] else f"{item['name']} ("
        if item["type"] == "number" and "min" in item and "max" in item:
            parts.append(f"{label}, {item['min']} to {item['max']}, now {item['value']})")
        elif item["type"] == "enum":
            parts.append(f"{label}, one of {' / '.join(item['options'])}, now {item['value']})")
        else:
            parts.append(f"{label}, now {json.dumps(item['value'], ensure_ascii=False)})")
    return "; ".join(parts)


class Generator:
    def __init__(self, programs: ProgramService, *, artifact_prefix: str = "/api") -> None:
        self.programs = programs
        self.artifact_prefix = artifact_prefix
        self._tasks: set[asyncio.Task[None]] = set()
        self._jobs: dict[str, int] = {}
        # Sessions with a new version being built. While one is, no other screen starts there, and
        # a new version waits for every screen in progress: else two versions of one program, or a
        # version and a new screen, would race to be the screen on display.
        self._revising: set[str] = set()

    async def start(self, ctx: TurnContext, request: str, context: str, *, base: str | None = None) -> str:
        session_id = ctx.session.id
        earlier = ctx.session.artifacts.get(base) if base is not None else None
        if base is not None and (earlier is None or not earlier.source):
            raise GenerationError("that screen is gone; make a new one with generate_ui")
        if session_id in self._revising:
            raise GenerationError("the screen on display is being changed; tell the user to wait until its new version is shown, then ask again")
        if earlier is not None and self._jobs.get(session_id, 0):
            raise GenerationError("a screen is still being built; tell the user to wait until it is shown, then ask for the change again")
        if self._jobs.get(session_id, 0) >= MAX_JOBS_PER_SESSION or sum(self._jobs.values()) >= MAX_JOBS:
            raise GenerationError("still building earlier screens; ask the user to wait a moment")
        job_id = secrets.token_urlsafe(9)
        self._jobs[session_id] = self._jobs.get(session_id, 0) + 1  # before any await: counted at once
        if earlier is not None:
            self._revising.add(session_id)
        ctx.session.started_seq[job_id] = ctx.session.next_seq = ctx.session.next_seq + 1

        def done(task: asyncio.Task[None]) -> None:
            self._tasks.discard(task)
            if earlier is not None:
                self._revising.discard(session_id)
            left = self._jobs.get(session_id, 1) - 1
            if left > 0:
                self._jobs[session_id] = left
            else:
                self._jobs.pop(session_id, None)

        task = asyncio.create_task(self._run(ctx, job_id, request, context, base=earlier))
        self._tasks.add(task)
        task.add_done_callback(done)
        started: dict[str, Any] = {"type": "ui", "job_id": job_id, "status": "started", "request": request}
        if earlier is not None:
            started.update(base=earlier.job_id, version=earlier.version + 1, title=str(earlier.spec.get("title") or "")[:60])
        await ctx.session.emit(started)
        return job_id

    async def _run(self, ctx: TurnContext, job_id: str, request: str, context: str, *, base: Artifact | None = None) -> None:
        timing = Timing()
        try:
            written = await self._write(ctx, job_id, request, context, timing, base)
            latest = ctx.session.latest_program()
            if base is not None and latest is not None and latest.job_id != base.job_id:
                raise GenerationError("the screen on display changed while this version was being built")
        except Exception as error:  # noqa: BLE001 - the page and the voice model must hear about it
            reason = str(error)[:200]
            if isinstance(error, ProgramError):
                timing.steps.extend(error.timing)
            timing.mark("failed")
            # The agent may already have said it is done; the conversation must say it is not.
            what = f'The change to "{str(base.spec.get("title") or "the screen")[:60]}"' if base is not None else "The new screen"
            outcome = "The screen on display is unchanged." if base is not None else "Nothing new is shown."
            ctx.session.remember("ui", f"{what} ({request[:120]}) failed: {reason}. {outcome}")
            await ctx.session.emit({"type": "ui", "job_id": job_id, "status": "failed", "reason": reason, "timing": timing.steps})
            await ctx.say(f"[UI] The screen could not be built this time ({reason}). Tell the user briefly and offer to try again.", job_id)
            return
        inputs = written.inputs
        if base is not None:
            # A value set on the old version while this one was written or checked still counts.
            inputs = keep_values(inputs, ctx.session.inputs.get(base.job_id, []))
        artifact = Artifact(
            job_id=job_id, program=written.compiled, sha256=hashlib.sha256(written.compiled.encode("utf-8")).hexdigest(),
            host_meta=host_meta(inputs) if inputs else None, spec=written.spec, source=written.source,
            base=base.job_id if base else None, version=base.version + 1 if base else 1,
            seq=ctx.session.started_seq.pop(job_id, 0), runtime=written.runtime, scene_scripts=written.scene_scripts,
        )
        ctx.session.keep_program(artifact, inputs)
        title = written.title or request[:60]
        usage, changes = written.usage, written.changes
        timing.mark("ready")
        log.info("ui %s ready in %s ms; inputs=%s", job_id, timing.steps[-1]["ms"], [item["name"] for item in inputs])
        ready: dict[str, Any] = {
            "type": "ui", "job_id": job_id, "status": "ready", "title": title, "usage": usage, "inputs": inputs,
            "artifact": f"{self.artifact_prefix}/artifacts/{job_id}?session={ctx.session.id}", "timing": timing.steps,
            "version": artifact.version, "output_tokens": sum(item.get("output_tokens") or 0 for item in timing.steps),
        }
        if base is not None:
            ready.update(base=base.job_id, changes=changes)
        await ctx.session.emit(ready)
        adjustable = describe_inputs(inputs)
        changed = f' (version {artifact.version}; changed: {"; ".join(changes) or request[:120]})' if base is not None else ""
        ctx.session.remember("ui", f'Screen "{title}"{changed} is shown. {" ".join(usage)} Adjustable: {adjustable or "none"}')
        note = f'[UI] "{title}" is on screen{" in a new version" if base is not None else ""}. How to use it: {" ".join(usage)}'
        if adjustable:
            note += f" Adjustable by voice: {adjustable}."
        await ctx.say(note, job_id)

    async def _write(self, ctx: TurnContext, job_id: str, request: str, context: str, timing: Timing, base: Artifact | None) -> WrittenProgram:
        """Have the program written for `request`, or, given `base`, a new version of that program
        changed as `request` says, starting from the input values the person has set on it."""
        session = ctx.session

        async def report(step: str, output_tokens: int) -> None:
            # What is being done now, how long the job has run, and the tokens written so far.
            await session.emit({"type": "ui", "job_id": job_id, "status": "progress", "step": step,
                                "ms": timing.ms(), "output_tokens": output_tokens})

        written = await self.programs.write({
            "request": request, "context": context, "language": session.language, "words": session.last_words,
            "base": {"spec": base.spec, "source": base.source, "scene_scripts": base.scene_scripts} if base is not None else None,
            "values": session.inputs.get(base.job_id, []) if base is not None else [],
            "addendum": ui_addendum(session.profile), "checks": session.profile.checks,
            "scene_scripts": session.scene_scripts, "reasoning_effort": session.thinking,
        }, report)
        timing.steps.extend(written.timing)
        return written
