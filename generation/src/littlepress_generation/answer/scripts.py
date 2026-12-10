"""Check an LP-MDX script block with the Aegis UI checker and describe the program it delivers.

The checker (``generation/aegis-check/scripts/ui-check.mjs``, a Node program) compiles the block's JSX
and tries it once in the same QuickJS runtime a Host runs. It always runs in a child process,
never in this one, with a time limit; a program it passes is delivered as compiled JavaScript,
described by an AegisArtifact manifest that pins the runtime it was checked against.

Results are cached by the program's SHA-256, so an answer that is compiled again and again as it
streams checks each finished block once. Only a verdict is cached (passed, refused, or ran out of
time); a checker that could not run is asked again next time.

Where the checker is: ``LITTLEPRESS_AEGIS_CHECK_DIR`` (the ``generation/aegis-check`` directory), else this
repository's ``generation/aegis-check`` when the package runs from a checkout, else ``/app/generation/aegis-check``
(the API image). ``LITTLEPRESS_NODE`` names the Node binary (default ``node`` on ``PATH``).
"""

from __future__ import annotations

from collections import OrderedDict
from collections.abc import Iterable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from functools import lru_cache
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import subprocess
import tempfile
import threading
from typing import Any, Literal

from littlepress_contracts.contracts import AegisArtifactError, parse_aegis_artifact
from littlepress_contracts.contracts.generation import MAX_ANSWER_SCRIPTS, MAX_SCRIPT_BYTES

_log = logging.getLogger(__name__)

CHECK_DIR_VARIABLE = "LITTLEPRESS_AEGIS_CHECK_DIR"
NODE_VARIABLE = "LITTLEPRESS_NODE"
#: This repository's checker, when the package runs from a checkout.
REPO_CHECK_DIR = Path(__file__).resolve().parents[4] / "generation/aegis-check"
#: Where the API image puts the checker (server/api/Dockerfile).
IMAGE_CHECK_DIR = Path("/app/generation/aegis-check")
CHECKER_SCRIPT = "scripts/ui-check.mjs"

#: The runtime script blocks run in; the checker reports the exact manifest it checked against.
RUNTIME_ID = "aegis-quickjs-ui"
RUNTIME_VERSION = "2.0.0"
RUNTIME_IMAGE_VERSION = "2.1.0"
#: Programs with cinematic 3D scenes (points, ocean, flock, light shafts, sky, bloom, transitions).
RUNTIME_CINEMATIC_VERSION = "2.2.0"
#: Programs with instanced meshes or procedural scene reflections.
RUNTIME_SCENE_VERSION = "2.3.0"
RUNTIME_VERSIONS = frozenset({RUNTIME_VERSION, RUNTIME_IMAGE_VERSION, RUNTIME_CINEMATIC_VERSION, RUNTIME_SCENE_VERSION})
#: The most script blocks one answer runs, counted as the renderers count them.
MAX_SCRIPT_BLOCKS = MAX_ANSWER_SCRIPTS
#: The largest program the checker reads (``UI_SOURCE_BYTES`` in generation/aegis-check).
MAX_PROGRAM_BYTES = 262_144
#: The largest compiled program an AegisArtifact may deliver.
MAX_COMPILED_BYTES = MAX_SCRIPT_BYTES
#: How long one check may take, Node start-up included.
CHECK_TIMEOUT_SECONDS = 20.0
#: Checks that may run at once in this process; each is a Node process running QuickJS.
MAX_CONCURRENT_CHECKS = 2
#: Cached verdicts, and the compiled bytes they may hold together.
CACHE_ENTRIES = 256
CACHE_BYTES = 32 * 1024 * 1024
_CHECKER_CODE = re.compile(r"[A-Z][A-Z0-9_]{0,39}")
_SHA256 = re.compile(r"[0-9a-f]{64}")

Status = Literal["ok", "invalid", "timeout", "unavailable"]


@dataclass(frozen=True)
class ScriptCheck:
    """What the checker said about one program.

    ``compiled`` and ``runtime`` are set only when ``status`` is ``ok``. ``code`` is the
    checker's first error code (``PARSE_ERROR``, ``API_UNAVAILABLE`` …) for ``invalid``: a fixed
    identifier, never a message, since messages can quote the program.
    """

    status: Status
    compiled: bytes | None = None
    runtime: dict[str, str] | None = None
    code: str = ""


class ScriptChecker:
    """Runs ``command program.jsx --out program.js`` and caches each verdict by the program's hash."""

    def __init__(self, command: Sequence[str], *, timeout: float = CHECK_TIMEOUT_SECONDS,
                 concurrency: int = MAX_CONCURRENT_CHECKS, cache_entries: int = CACHE_ENTRIES,
                 cache_bytes: int = CACHE_BYTES) -> None:
        self.command = list(command)
        self.timeout = timeout
        self.slots = threading.BoundedSemaphore(max(1, concurrency))
        self.cache_entries = cache_entries
        self.cache_bytes = cache_bytes
        self._cache: OrderedDict[str, ScriptCheck] = OrderedDict()
        self._cached_bytes = 0
        self._lock = threading.Lock()
        #: How many times the checker process was started (tests read it).
        self.runs = 0

    def check(self, program: str) -> ScriptCheck:
        key = hashlib.sha256(program.encode("utf-8")).hexdigest()
        with self._lock:
            cached = self._cache.get(key)
            if cached is not None:
                self._cache.move_to_end(key)
                return cached
        result = self._run(program)
        if result.status != "unavailable":
            self._remember(key, result)
        return result

    def _remember(self, key: str, result: ScriptCheck) -> None:
        size = len(result.compiled or b"")
        with self._lock:
            if key in self._cache or size > self.cache_bytes:
                return
            self._cache[key] = result
            self._cached_bytes += size
            while len(self._cache) > self.cache_entries or self._cached_bytes > self.cache_bytes:
                _, dropped = self._cache.popitem(last=False)
                self._cached_bytes -= len(dropped.compiled or b"")

    def _run(self, program: str) -> ScriptCheck:
        # Waiting for a slot counts against the same limit as the check itself.
        if not self.slots.acquire(timeout=self.timeout):
            _log.warning("aegis check: no free checker slot within %ss", self.timeout)
            return ScriptCheck("unavailable", code="BUSY")
        try:
            with tempfile.TemporaryDirectory(prefix="lp-script-") as folder:
                source = Path(folder) / "program.jsx"
                output = Path(folder) / "program.js"
                source.write_text(program, encoding="utf-8")
                self.runs += 1
                try:
                    # Only PATH reaches the checker: none of this process's keys or tokens.
                    process = subprocess.run(
                        [*self.command, str(source), "--out", str(output)], cwd=folder, capture_output=True,
                        timeout=self.timeout, env={"PATH": os.environ.get("PATH", "")}, check=False)
                except subprocess.TimeoutExpired:
                    return ScriptCheck("timeout", code="TIMEOUT")
                except OSError as error:  # Node missing or not executable, or out of processes
                    _log.warning("aegis check could not start: %s", type(error).__name__)
                    return ScriptCheck("unavailable", code="NOT_STARTED")
                return _verdict(process, output)
        finally:
            self.slots.release()


def _verdict(process: subprocess.CompletedProcess[bytes], output: Path) -> ScriptCheck:
    """The checker's verdict: its exit code and the status it printed must agree."""

    status = {0: "ok", 1: "invalid"}.get(process.returncode)
    try:
        printed: Any = json.loads(process.stdout) if process.stdout.strip() else None
    except ValueError:
        printed = None
    if status is None or not isinstance(printed, dict) or printed.get("status") != status:
        # Exit 2 (no conclusion) or a checker that crashed: not the program's fault. Only the
        # kind of error is logged, since the checker's output can quote the program.
        kind = re.search(rb"\b(ERR_[A-Z_]+|\w*Error)\b", process.stderr)
        _log.warning("aegis check failed (exit %s): %s", process.returncode,
                     kind.group(1).decode() if kind else "no error name")
        return ScriptCheck("unavailable", code="CHECKER_FAILED")
    if status == "invalid":
        errors = [item for item in printed.get("diagnostics") or []
                  if isinstance(item, dict) and item.get("severity") == "error"]
        code = errors[0].get("code") if errors else None
        return ScriptCheck("invalid", code=code if isinstance(code, str) and _CHECKER_CODE.fullmatch(code) else "")
    runtime = printed.get("runtime")
    version = runtime.get("version") if isinstance(runtime, dict) else None
    if (not isinstance(runtime, dict) or runtime.get("id") != RUNTIME_ID or version not in RUNTIME_VERSIONS
            or not isinstance(runtime.get("manifest_sha256"), str) or not _SHA256.fullmatch(runtime["manifest_sha256"])):
        _log.warning("aegis check: the checker did not name the runtime it checked against")
        return ScriptCheck("unavailable", code="NO_RUNTIME")
    try:
        compiled = output.read_bytes()
    except OSError:
        compiled = b""
    if not compiled:
        _log.warning("aegis check: the checker passed a program but wrote no compiled file")
        return ScriptCheck("unavailable", code="NO_OUTPUT")
    pin = {"id": RUNTIME_ID, "version": version, "manifest_sha256": runtime["manifest_sha256"]}
    return ScriptCheck("ok", compiled=compiled, runtime=pin)


class CheckSession:
    """The checks of one compile. An answer is compiled in several passes; each program is put
    to the checker once per compile, whatever it answers, and the first few side by side."""

    def __init__(self, checker: ScriptChecker | None = None) -> None:
        self._checker = checker
        self.results: dict[str, ScriptCheck] = {}

    @property
    def checker(self) -> ScriptChecker:
        if self._checker is None:
            self._checker = default_script_checker()
        return self._checker

    def check(self, program: str) -> ScriptCheck:
        if program not in self.results:
            self.results[program] = self.checker.check(program)
        return self.results[program]

    def prefetch(self, programs: Iterable[str]) -> None:
        """Check several programs at once, so an answer with a few blocks waits about one check."""

        pending = [program for program in dict.fromkeys(programs) if program not in self.results]
        if len(pending) < 2:
            for program in pending:
                self.check(program)
            return
        checker = self.checker
        with ThreadPoolExecutor(max_workers=len(pending)) as pool:
            for program, result in zip(pending, pool.map(checker.check, pending)):
                self.results[program] = result


_FENCE_OPEN = re.compile(r"[ \t]*(`{3,})[ \t]*(?:jsx|tsx)?[ \t]*")
_FENCE_CLOSE = re.compile(r"[ \t]*(`{3,})[ \t]*")


def unfenced(program: str) -> str:
    """The program inside one Markdown code fence that wraps the whole block, as models often
    write it: an opening ```` ``` ````, ```` ```jsx ```` or ```` ```tsx ```` line, the program, and a
    closing fence at least as long, with only blank lines around them. Anything else (another
    language, ``~~~``, text outside the fence, or a fence line inside it) is the program as written.
    """

    lines = program.strip().splitlines()
    if len(lines) < 2:
        return program
    opening = _FENCE_OPEN.fullmatch(lines[0])
    closing = _FENCE_CLOSE.fullmatch(lines[-1])
    if opening is None or closing is None or len(closing.group(1)) < len(opening.group(1)):
        return program
    body = lines[1:-1]
    marker = opening.group(1)
    if any(line.lstrip(" \t").startswith(marker) for line in body):
        return program
    return "\n".join(body) + "\n"


def checker_command(directory: Path, node: str = "node") -> list[str]:
    return [node, str(directory / CHECKER_SCRIPT)]


def configured_check_dir() -> Path:
    """Where the checker is: the environment's choice, a checkout's own, or the image's."""

    configured = os.environ.get(CHECK_DIR_VARIABLE, "").strip()
    if configured:
        return Path(configured)
    if (REPO_CHECK_DIR / CHECKER_SCRIPT).is_file():
        return REPO_CHECK_DIR
    return IMAGE_CHECK_DIR


def default_script_checker() -> ScriptChecker:
    """The checker this process uses unless a caller passes its own; one per configuration."""

    directory = configured_check_dir()
    if not (directory / CHECKER_SCRIPT).is_file():
        return _MISSING
    return _checker_for(str(directory), os.environ.get(NODE_VARIABLE, "").strip() or "node")


@lru_cache(maxsize=4)
def _checker_for(directory: str, node: str) -> ScriptChecker:
    return ScriptChecker(checker_command(Path(directory), node))


class _MissingChecker(ScriptChecker):
    """No checker installed: every block falls back to its text, without starting a process."""

    def __init__(self) -> None:
        super().__init__([])

    def check(self, program: str) -> ScriptCheck:
        return ScriptCheck("unavailable", code="NOT_INSTALLED")


_MISSING = _MissingChecker()


def artifact_manifest(compiled: bytes, runtime: dict[str, str], fallback: str) -> dict[str, Any]:
    """The AegisArtifact v1.0 manifest of a checked program: content-addressed, with no inputs,
    outputs, actions or effects, since a script block in an answer is self-contained.

    Raises ``AegisArtifactError`` when the manifest is not valid (a fallback with no visible
    character, say).
    """

    digest = hashlib.sha256(compiled).hexdigest()
    manifest: dict[str, Any] = {
        "schema_version": "1.0",
        "artifact_id": f"answer-script-{digest[:32]}",
        "artifact_revision": 1,
        "runtime": dict(runtime),
        "bridge_version": 1,
        "source": {"asset_key": script_asset_key(digest), "media_type": "text/javascript",
                   "size_bytes": len(compiled), "sha256": digest},
        "dependencies": [], "inputs": {}, "outputs": {}, "required_actions": [], "client_effects": [],
        "fallback": {"text": fallback},
    }
    parse_aegis_artifact(manifest)
    return manifest


def script_asset_key(digest: str) -> str:
    return f"answer-script-{digest[:32]}.js"


__all__ = ["AegisArtifactError", "CheckSession", "ScriptCheck", "ScriptChecker", "artifact_manifest",
           "default_script_checker", "unfenced"]
