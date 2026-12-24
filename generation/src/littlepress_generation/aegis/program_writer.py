"""Have the configured model write an Aegis program, and hand it over checked.

What is asked, how an answer is read and when a program is repaired is decided by one loop,
``generation/aegis-check/src/aegis-ui/live-writer.ts``, which the demo apps run on the device too.
Here each step of it is a Node process (``scripts/live-step.mjs``): it gets the model's last answer
and prints the next prompt, or the finished program. This module sends the prompts, keeps the time
and the tokens, and tells setup problems from the program's own.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import dataclass, field
import errno
import json
import logging
import os
from pathlib import Path
import re
from time import perf_counter
from typing import Any
from urllib.error import HTTPError

from littlepress_generation.answer.scripts import NODE_VARIABLE, REPO_CHECK_DIR, configured_check_dir
from littlepress_generation.config import InferenceSettings
from littlepress_generation.providers.chat_completions import ChatCompletionsSurfaceAuthoringClient
from littlepress_generation.providers.errors import ProviderError, ProviderOutputTruncated
from littlepress_generation.providers.model_client import ProviderTextResult

_log = logging.getLogger(__name__)

STEP_SCRIPT = "scripts/live-step.mjs"
#: Reports whether a checkout's checker is built, and loads it (``--probe``).
STATE_SCRIPT = "scripts/build-state.mjs"
#: How long the model may keep silent. Its answer comes whole, after it has finished thinking.
MODEL_TIMEOUT_SECONDS = 90.0
#: How long one step may take: reading an answer, compiling the program and trying it.
STEP_TIMEOUT_SECONDS = 60.0
#: Steps that check a program at once; each is a Node process running QuickJS.
MAX_CHECKS = int(os.environ.get("AEGIS_LIVE_MAX_CHECKS", "2") or "2")
#: Programs being written at once. Each buys up to five model calls.
MAX_PROGRAMS = 8
#: One printed line holds a whole prompt, or a compiled program with its source.
_LINE_BYTES = 64 * 1024 * 1024

BOOTSTRAP_HINT = "run ./scripts/bootstrap.sh"
NODE_MISSING = "the checker could not start; the service needs Node 24 on its PATH"
#: What the checker's own probe says, as the person reads it. "stale" and "fresh" are usable.
BUILD_PROBLEMS = {
    "missing": f"the checker is not built; {BOOTSTRAP_HINT}",
    "failed": "the checker's last build failed; run ./generation/aegis-check/scripts/build.sh to see why",
    "dependencies": f"the checker is missing a dependency; {BOOTSTRAP_HINT}",
}


class AegisProgramError(RuntimeError):
    """There is no program. The message is for the person and quotes neither prompt nor provider.

    ``timing`` is what was done until then.
    """

    def __init__(self, message: str, timing: list[dict[str, Any]] | None = None) -> None:
        super().__init__(message)
        self.timing = timing or []


@dataclass(frozen=True)
class AegisProgramRequest:
    """What to write. The fields mean what they mean in ``LiveRequest`` of ``live-writer.ts``."""

    request: str
    context: str = ""
    language: str | None = None
    words: str = ""
    #: ``{"spec", "source", "scene_scripts"}`` of the program on screen, for a change to it.
    base: dict[str, Any] | None = None
    values: list[dict[str, Any]] = field(default_factory=list)
    addendum: str = ""
    checks: dict[str, Any] = field(default_factory=dict)
    scene_scripts: bool = False
    #: The person's choice; None leaves it to the endpoint's own setting.
    reasoning_effort: str | None = None

    def as_live_request(self) -> dict[str, Any]:
        base = self.base and {
            "spec": self.base["spec"], "source": self.base["source"], "sceneScripts": self.base.get("scene_scripts") is True}
        return {
            "policy": "service", "request": self.request, "context": self.context, "language": self.language, "words": self.words,
            "base": base, "values": self.values, "addendum": self.addendum, "checks": self.checks, "sceneScripts": self.scene_scripts,
        }


@dataclass(frozen=True)
class AegisProgram:
    """A program that passed the check. ``source`` and ``spec`` are what a later change starts from."""

    title: str
    usage: list[str]
    changes: list[str]
    inputs: list[dict[str, Any]]
    spec: dict[str, Any]
    source: str
    compiled: str
    #: The runtime it was checked against: ``id``, ``version``, ``manifest_sha256``.
    runtime: dict[str, str] | None
    scene_scripts: bool
    timing: list[dict[str, Any]]


#: Called with the step that begins, the milliseconds since the start and the tokens written so far.
Progress = Callable[[str, int, int], None]


@dataclass
class _Clock:
    started: float = field(default_factory=perf_counter)
    steps: list[dict[str, Any]] = field(default_factory=list)

    def ms(self) -> int:
        return round((perf_counter() - self.started) * 1000)

    def tokens(self) -> int:
        return sum(item.get("output_tokens") or 0 for item in self.steps)


class AegisProgramWriter:
    def __init__(self, settings: InferenceSettings | None, *, check_dir: Path | None = None, node: str | None = None) -> None:
        self.settings = settings
        self._check_dir = check_dir or configured_check_dir()
        self._node = node or os.environ.get(NODE_VARIABLE, "").strip() or "node"
        self._checks = asyncio.Semaphore(MAX_CHECKS)
        self._writing = 0
        # Set once the checker was found usable, so later programs skip the probe. A step that then
        # finds its modules gone clears it again.
        self._usable = False

    def use_settings(self, settings: InferenceSettings) -> None:
        """Write the next programs with this endpoint; one being written keeps its own."""
        self.settings = settings

    async def write(self, request: AegisProgramRequest, progress: Progress | None = None) -> AegisProgram:
        if self._writing >= MAX_PROGRAMS:
            raise AegisProgramError("still building earlier screens; ask the user to wait a moment")
        self._writing += 1
        clock = _Clock()
        try:
            return await self._write(request, clock, progress or (lambda step, ms, tokens: None))
        except AegisProgramError as error:
            error.timing = clock.steps
            raise
        finally:
            self._writing -= 1

    async def _write(self, request: AegisProgramRequest, clock: _Clock, progress: Progress) -> AegisProgram:
        client = self._client(request.reasoning_effort)
        if (problem := await self._checker_problem()) is not None:
            raise AegisProgramError(problem)
        next_step = await self._step({"request": request.as_live_request()}, {}, clock, progress)
        while next_step["kind"] == "model":
            progress(next_step["step"], clock.ms(), clock.tokens())
            client.max_output_tokens = next_step["maxTokens"]
            started = perf_counter()
            answer = await self._ask(client, next_step["system"], next_step["prompt"])
            usage = answer.run.usage
            call = {
                "model": client.model, "model_ms": round((perf_counter() - started) * 1000),
                "output_tokens": usage.output_tokens if usage.reported else None, "reasoning_tokens": usage.reasoning_tokens,
            }
            next_step = await self._step({"state": next_step["state"], "answer": answer.text}, call, clock, progress)
        if next_step["kind"] == "failed":
            reason = next_step["reason"]
            raise AegisProgramError(f"{client.model}: {reason}" if next_step["about"] == "answer" else reason)
        program = next_step["program"]
        _log.info("aegis program ready in %s ms", clock.ms())
        return AegisProgram(
            title=program["title"], usage=program["usage"], changes=program["changes"], inputs=program["inputs"], spec=program["spec"],
            source=program["source"], compiled=program["compiled"], runtime=program.get("runtime"), scene_scripts=program["sceneScripts"],
            timing=clock.steps,
        )

    # -- the model --------------------------------------------------------------------------------

    def _client(self, effort: str | None) -> ChatCompletionsSurfaceAuthoringClient:
        settings = self.settings
        if settings is None or settings.base_url is None or settings.model is None:
            raise AegisProgramError("no model configured")
        reasoning = effort if effort is not None else settings.reasoning_effort
        return ChatCompletionsSurfaceAuthoringClient(
            provider="chat_completions", label="Chat Completions", model=settings.model, base_url=settings.base_url,
            timeout_seconds=MODEL_TIMEOUT_SECONDS, max_output_tokens=settings.max_output_tokens,
            api_key=settings.api_key.get_secret_value() if settings.api_key else None,
            payload_extras={"reasoning_effort": reasoning} if reasoning is not None else None,
        )

    async def _ask(self, client: ChatCompletionsSurfaceAuthoringClient, system: str, prompt: str) -> ProviderTextResult:
        cut_off = f"{client.model}: the answer was cut off at the limit of {client.max_output_tokens} tokens"
        try:
            answer = await asyncio.to_thread(client.generate_text, system, prompt)
        except ProviderOutputTruncated as error:
            raise AegisProgramError(cut_off) from error
        except ProviderError as error:
            cause = error.__cause__
            _log.warning("aegis program: model call failed: %s (%s)", type(error).__name__, type(cause).__name__)
            if isinstance(cause, HTTPError):
                reason = f"the model service answered HTTP {cause.code}"
            else:
                # Without a cause the service answered, but with no text.
                reason = f"request failed: {type(cause).__name__}" if cause is not None else "the model wrote no program"
            raise AegisProgramError(f"{client.model}: {reason}") from error
        if answer.run.output_truncated:
            # Never a whole program, even when a code block has begun.
            raise AegisProgramError(cut_off)
        return answer

    # -- the loop ---------------------------------------------------------------------------------

    async def _step(self, payload: dict[str, Any], call: dict[str, Any], clock: _Clock, progress: Progress) -> dict[str, Any]:
        """One step of the loop: ``next`` of ``live-writer.ts``. ``call`` describes the model call
        whose answer it reads."""

        def read(line: dict[str, Any]) -> dict[str, Any] | None:
            kind = line.pop("type", None)
            if kind == "checking":
                progress("check", clock.ms(), clock.tokens())
            elif kind == "mark":
                about_answer = line.pop("answer", False)
                clock.steps.append({"step": line.pop("step"), "ms": clock.ms(), **line, **(call if about_answer else {})})
            elif kind == "next":
                following = line["next"]
                return following if isinstance(following, dict) else None
            return None

        if "state" not in payload:
            return await self._run(payload, read)
        async with self._checks:
            return await self._run(payload, read)

    async def _run(self, payload: dict[str, Any], read: Callable[[dict[str, Any]], dict[str, Any] | None]) -> dict[str, Any]:
        process = await self._start(STEP_SCRIPT, stdin=True)
        assert process.stdin is not None and process.stdout is not None and process.stderr is not None
        found: dict[str, Any] | None = None
        errors = asyncio.create_task(process.stderr.read())
        try:
            async with asyncio.timeout(STEP_TIMEOUT_SECONDS):
                try:
                    process.stdin.write(json.dumps(payload, ensure_ascii=False).encode("utf-8"))
                    await process.stdin.drain()
                    process.stdin.close()
                except ConnectionError:
                    pass  # it ended before reading: its exit code and output say why
                async for line in process.stdout:
                    try:
                        found = read(json.loads(line)) or found
                    except (ValueError, AttributeError, KeyError, TypeError):
                        continue  # not a line of the protocol; without `next` the step has failed
                await process.wait()
                printed = await errors
        except TimeoutError:
            raise AegisProgramError("the checker did not finish within 60 s") from None
        finally:
            # Timed out, or this program was cancelled: never leave the process.
            errors.cancel()
            if process.returncode is None:
                process.kill()
                await asyncio.shield(process.wait())
        if process.returncode == 0 and found is not None:
            return found
        # Only the kind of error: the output can quote the program, which can quote the person.
        text = printed.decode("utf-8", "replace")
        kind = re.search(r"\b(ERR_[A-Z_]+)\b", text) or re.search(r"\b(\w*Error)\b", text)
        _log.warning("aegis program step exit %s: %s", process.returncode, kind.group(1) if kind else "no error name")
        if kind and kind.group(1) == "ERR_MODULE_NOT_FOUND":
            raise AegisProgramError(await self._missing_module())
        raise AegisProgramError(f"the checker failed (exit {process.returncode})")

    async def _start(self, script: str, *arguments: str, stdin: bool = False) -> asyncio.subprocess.Process:
        try:
            return await asyncio.create_subprocess_exec(
                self._node, str(self._check_dir / script), *arguments,
                stdin=asyncio.subprocess.PIPE if stdin else asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, limit=_LINE_BYTES,
                # Only PATH: none of this process's keys or tokens.
                env={"PATH": os.environ.get("PATH", "")})
        except (FileNotFoundError, PermissionError) as error:  # node missing from PATH, or not executable
            _log.warning("aegis program step could not start: %s", type(error).__name__)
            raise AegisProgramError(NODE_MISSING) from error
        except OSError as error:  # out of processes, files or memory: not a setup problem
            code = errno.errorcode.get(error.errno or 0, type(error).__name__)
            _log.warning("aegis program step could not start: %s", code)
            raise AegisProgramError(f"the checker could not start ({code})") from error

    # -- a checkout's checker ---------------------------------------------------------------------

    def _in_checkout(self) -> bool:
        """Whether the checker is this repository's own; one in an image was built with it."""
        return self._check_dir.resolve() == REPO_CHECK_DIR.resolve()

    async def _checker_problem(self) -> str | None:
        """A setup problem that would fail every check, found before any model is paid for.

        Anything short of a known problem lets the program go ahead: the check itself still
        reports a broken checker.
        """
        if self._usable or not self._in_checkout():
            return None
        state = await self._build_state()
        if state in BUILD_PROBLEMS:
            return BUILD_PROBLEMS[state]
        if state == "stale":
            # Still usable, but it checks with older rules.
            _log.warning("the Aegis checker build is older than its sources; %s", BOOTSTRAP_HINT)
        self._usable = True
        return None

    async def _build_state(self) -> str | None:
        """missing, failed, dependencies, stale or fresh; None when it cannot be told."""
        process = await self._start(STATE_SCRIPT, "--probe")
        try:
            stdout, _ = await asyncio.wait_for(process.communicate(), timeout=10)
            state = json.loads(stdout).get("state")
        except (TimeoutError, ValueError, AttributeError) as error:
            _log.warning("Aegis checker build state unknown (%s)", type(error).__name__)
            return None
        finally:
            if process.returncode is None:
                process.kill()
                await asyncio.shield(process.wait())
        return state if isinstance(state, str) else None

    async def _missing_module(self) -> str:
        """Why a step could not load a module: the build gone or failed, or a dependency."""
        if not self._in_checkout():
            return "the checker is missing a dependency"
        self._usable = False  # probe again before the next program pays for a model
        try:
            state = await self._build_state()
        except AegisProgramError:
            state = None
        return BUILD_PROBLEMS.get(state or "", BUILD_PROBLEMS["dependencies"])


__all__ = ["AegisProgram", "AegisProgramError", "AegisProgramRequest", "AegisProgramWriter"]
