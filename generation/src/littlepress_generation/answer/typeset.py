"""Typeset an LP-MDX answer's formulas into filled outlines the renderers draw.

RaTeX (KaTeX's layout and fonts) runs in a Node worker, ``generation/typeset/scripts/worker.mjs``,
started on first use and kept running: one JSON line per formula each way. A worker that exits
is started again on the next formula; one that does not answer in time is stopped. Results are
cached by ``(tex, display)``, so the snapshots of a streaming answer typeset each finished formula
once. Only a verdict is cached (drawn, refused, over a limit, out of time); a worker that could not
run is asked again later.

A formula comes back as ``{width, height, depth, paths}`` in em (see the worker for the format of
``paths``); the outline of every glyph it names goes, once per answer, into the data model at
``/answer/glyphs/<id>``, and ``paths`` points there with ``glyphs: {"path": "/answer/glyphs"}``.

Limits, in order, each before more work is done: the TeX length and the count of formulas in an
answer (here); the number of display items RaTeX laid out and the box (in the worker, before any
outline is expanded); then, per answer, the bytes of geometry and of CJK outlines. A formula over
any of them, one RaTeX refuses, and one that needs a construct RaTeX does not lay out like KaTeX
(``\\sqrt[n]``) keep their TeX source, with a diagnostic that names the reason by a code.

Where the worker is: ``LITTLEPRESS_MATH_TYPESET_DIR``, else this repository's
``generation/typeset`` when the package runs from a checkout, else ``/app/generation/typeset``
(the API image). ``LITTLEPRESS_NODE`` names Node, ``LITTLEPRESS_MATH_CJK_FONT`` the font CJK text
in ``\\text{}`` is drawn with; without it such a formula keeps its TeX source.
"""

from __future__ import annotations

from collections import OrderedDict
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from functools import lru_cache
import json
import logging
import math
import os
from pathlib import Path
import queue
import re
import subprocess
import threading
import time
from typing import IO, Any, Literal

from .markdown import MATH, MAX_SPAN_LENGTH, RICH_TEXT, TABLE, Compiled

_log = logging.getLogger(__name__)

TYPESET_DIR_VARIABLE = "LITTLEPRESS_MATH_TYPESET_DIR"
CJK_FONT_VARIABLE = "LITTLEPRESS_MATH_CJK_FONT"
NODE_VARIABLE = "LITTLEPRESS_NODE"
#: This repository's worker, when the package runs from a checkout.
REPO_TYPESET_DIR = Path(__file__).resolve().parents[3] / "typeset"
#: Where the API image puts it (server/api/Dockerfile).
IMAGE_TYPESET_DIR = Path("/app/generation/typeset")
WORKER_SCRIPT = "scripts/worker.mjs"

#: Where the glyph outlines go in the data model, and the binding a formula reads them through.
GLYPH_DATA_KEY = "answer"
GLYPH_GROUP = "glyphs"
GLYPHS_PATH = f"/{GLYPH_DATA_KEY}/{GLYPH_GROUP}"

#: The longest TeX typeset (the worker refuses longer, too).
MAX_TEX_LENGTH = 1000
#: The most formulas typeset in one answer; later ones keep their TeX.
MAX_ANSWER_FORMULAS = 200
#: The uncompressed geometry one answer may carry: every formula's ``paths`` plus the glyph
#: outlines; at the 4.4 : 1 gzip ratio measured on typical formulas, about 50 KB on the wire.
MAX_ANSWER_GEOMETRY_BYTES = 224 * 1024
#: The CJK outlines from ``\text{}`` one answer may carry (about 40 distinct characters).
MAX_ANSWER_CJK_BYTES = 48 * 1024
#: How long one formula may take, and how long the worker may take to start.
TYPESET_TIMEOUT_SECONDS = 2.0
START_TIMEOUT_SECONDS = 10.0
#: After a worker failed to start, formulas keep their TeX this long before it is tried again.
RESTART_DELAY_SECONDS = 5.0
#: Cached results, and the bytes they may hold together.
CACHE_ENTRIES = 4096
CACHE_BYTES = 32 * 1024 * 1024

Status = Literal["ok", "invalid", "limit", "unsupported", "timeout", "unavailable"]
_STATUSES = frozenset({"ok", "invalid", "limit", "unsupported", "timeout", "unavailable"})
_CODE = re.compile(r"[A-Z][A-Z0-9_]{0,39}")
_GLYPH_ID = re.compile(r"[A-Za-z0-9]+-[A-Za-z]+\.[0-9a-f]{1,6}")
_NUMBER = r"-?\d+(?:\.\d+)?"
_FILL = rf"f(?: [ML] {_NUMBER} {_NUMBER}| C(?: {_NUMBER}){{6}}| Z)+"
_REFERENCE = rf"g [A-Za-z0-9]+-[A-Za-z]+\.[0-9a-f]{{1,6}} {_NUMBER} {_NUMBER}(?: {_NUMBER})?"
#: The ``paths`` of a formula and the outline of a glyph, as the catalog's patterns allow them.
PATHS_PATTERN = re.compile(rf"(?:{_FILL}|{_REFERENCE})(?:\|(?:{_FILL}|{_REFERENCE}))*")
OUTLINE_PATTERN = re.compile(_FILL)


@dataclass(frozen=True)
class Typeset:
    """What the worker made of one formula. Geometry fields are set only when ``status`` is ``ok``;
    ``code`` says why not (``PARSE_ERROR``, ``ITEMS``, ``INDEXED_ROOT`` …), never with the TeX."""

    status: Status
    code: str = ""
    width: float = 0.0
    height: float = 0.0
    depth: float = 0.0
    paths: str = ""
    glyphs: tuple[tuple[str, str], ...] = ()

    @property
    def size(self) -> int:
        return len(self.paths) + sum(len(name) + len(outline) for name, outline in self.glyphs)


_EOF = object()


class _Worker:
    """One running worker process and the thread that reads its answers."""

    def __init__(self, process: subprocess.Popen[str]) -> None:
        self.process = process
        self.lines: queue.Queue[object] = queue.Queue()
        self.next_id = 0
        threading.Thread(target=self._read, args=(process.stdout,), daemon=True).start()

    def _read(self, stream: IO[str] | None) -> None:
        try:
            for line in stream or ():
                self.lines.put(line)
        except (OSError, ValueError):
            pass
        self.lines.put(_EOF)

    def read(self, timeout: float) -> object:
        """The next line, ``_EOF`` once the process has gone, or ``None`` after ``timeout``."""

        try:
            return self.lines.get(timeout=timeout)
        except queue.Empty:
            return None

    def stop(self) -> None:
        try:
            self.process.kill()
            self.process.wait(timeout=5)
        except (OSError, subprocess.TimeoutExpired):
            pass


class MathTypesetter:
    """Asks the worker ``command`` for each formula and caches each verdict by ``(tex, display)``.

    Thread-safe: formulas are typeset one at a time, each in well under a millisecond once warm.
    """

    def __init__(self, command: Sequence[str], *, env: dict[str, str] | None = None, cwd: str | None = None,
                 timeout: float = TYPESET_TIMEOUT_SECONDS, start_timeout: float = START_TIMEOUT_SECONDS,
                 restart_delay: float = RESTART_DELAY_SECONDS, cache_entries: int = CACHE_ENTRIES,
                 cache_bytes: int = CACHE_BYTES) -> None:
        self.command = list(command)
        self.env = env if env is not None else {"PATH": os.environ.get("PATH", "")}
        self.cwd = cwd
        self.timeout = timeout
        self.start_timeout = start_timeout
        self.restart_delay = restart_delay
        self.cache_entries = cache_entries
        self.cache_bytes = cache_bytes
        self._cache: OrderedDict[tuple[str, bool], Typeset] = OrderedDict()
        self._cached_bytes = 0
        self._cache_lock = threading.Lock()
        self._lock = threading.Lock()
        self._worker: _Worker | None = None
        self._failed_at: float | None = None
        #: How many worker processes were started, and formulas sent (tests read them).
        self.starts = 0
        self.requests = 0

    def typeset(self, tex: str, display: bool) -> Typeset:
        key = (tex, display)
        with self._cache_lock:
            cached = self._cache.get(key)
            if cached is not None:
                self._cache.move_to_end(key)
                return cached
        if len(tex) > MAX_TEX_LENGTH:
            return Typeset("limit", "TEX_LENGTH")
        result = self._ask(tex, display)
        if result.status != "unavailable":
            self._remember(key, result)
        return result

    def close(self) -> None:
        with self._lock:
            if self._worker is not None:
                self._worker.stop()
                self._worker = None

    def _remember(self, key: tuple[str, bool], result: Typeset) -> None:
        size = result.size + len(key[0])
        with self._cache_lock:
            if key in self._cache or size > self.cache_bytes:
                return
            self._cache[key] = result
            self._cached_bytes += size
            while len(self._cache) > self.cache_entries or self._cached_bytes > self.cache_bytes:
                dropped_key, dropped = self._cache.popitem(last=False)
                self._cached_bytes -= dropped.size + len(dropped_key[0])

    def _ask(self, tex: str, display: bool) -> Typeset:
        with self._lock:
            # A worker that died since the last formula is started again, once; one that dies on
            # this formula twice in a row was killed by it, and the formula keeps its TeX.
            for attempt in range(2):
                worker = self._running()
                if worker is None:
                    return Typeset("unavailable", "NOT_STARTED")
                worker.next_id += 1
                request = worker.next_id
                self.requests += 1
                try:
                    assert worker.process.stdin is not None
                    worker.process.stdin.write(json.dumps({"id": request, "tex": tex, "display": display}) + "\n")
                    worker.process.stdin.flush()
                except (OSError, ValueError):
                    self._discard()
                    continue
                line = worker.read(self.timeout)
                if line is None:
                    self._discard()
                    _log.warning("math typesetting: no answer within %ss; the worker is restarted", self.timeout)
                    return Typeset("timeout", "TIMEOUT")
                if line is _EOF:
                    self._discard()
                    if attempt == 0:
                        continue
                    return Typeset("invalid", "CRASHED")
                return _parse(str(line), request)
            return Typeset("unavailable", "NOT_STARTED")

    def _running(self) -> _Worker | None:
        worker = self._worker
        if worker is not None and worker.process.poll() is None:
            return worker
        if worker is not None:
            self._discard()
        if self._failed_at is not None and time.monotonic() - self._failed_at < self.restart_delay:
            return None
        try:
            # Only PATH and the font reach the worker: none of this process's keys or tokens.
            process = subprocess.Popen(self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                       stderr=subprocess.DEVNULL, env=self.env, cwd=self.cwd, text=True,
                                       encoding="utf-8")
        except OSError as error:  # Node missing or not executable
            _log.warning("math typesetting could not start: %s", type(error).__name__)
            self._failed_at = time.monotonic()
            return None
        self.starts += 1
        worker = _Worker(process)
        line = worker.read(self.start_timeout)
        ready: Any = None
        if isinstance(line, str):
            try:
                ready = json.loads(line)
            except ValueError:
                ready = None
        if not isinstance(ready, dict) or ready.get("ready") is not True:
            worker.stop()
            _log.warning("math typesetting: the worker did not start")
            self._failed_at = time.monotonic()
            return None
        self._failed_at = None
        self._worker = worker
        return worker

    def _discard(self) -> None:
        if self._worker is not None:
            self._worker.stop()
            self._worker = None


def _parse(line: str, request: int) -> Typeset:
    """The worker's answer, checked as untrusted: anything malformed is not drawn."""

    try:
        answer: Any = json.loads(line)
    except ValueError:
        answer = None
    if not isinstance(answer, dict) or answer.get("id") != request or answer.get("status") not in _STATUSES:
        return Typeset("unavailable", "BAD_ANSWER")
    status = answer["status"]
    code = answer.get("code")
    code = code if isinstance(code, str) and _CODE.fullmatch(code) else ""
    if status != "ok":
        return Typeset(status, code)
    box: list[Any] = [answer.get(name) for name in ("width", "height", "depth")]
    paths = answer.get("paths")
    glyphs = answer.get("glyphs")
    if (not all(isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) for value in box)
            or not isinstance(paths, str) or not PATHS_PATTERN.fullmatch(paths) or not isinstance(glyphs, dict)
            or not all(isinstance(name, str) and _GLYPH_ID.fullmatch(name) and isinstance(outline, str)
                       and OUTLINE_PATTERN.fullmatch(outline) for name, outline in glyphs.items())):
        return Typeset("unavailable", "BAD_ANSWER")
    named = {element.split(" ")[1] for element in paths.split("|") if element.startswith("g ")}
    if named != set(glyphs):
        return Typeset("unavailable", "BAD_ANSWER")
    return Typeset("ok", "", float(box[0]), float(box[1]), float(box[2]), paths, tuple(glyphs.items()))


def configured_typeset_dir() -> Path:
    configured = os.environ.get(TYPESET_DIR_VARIABLE, "").strip()
    if configured:
        return Path(configured)
    if (REPO_TYPESET_DIR / WORKER_SCRIPT).is_file():
        return REPO_TYPESET_DIR
    return IMAGE_TYPESET_DIR


def default_typesetter() -> MathTypesetter:
    """The typesetter this process uses unless a caller passes its own; one per configuration."""

    directory = configured_typeset_dir()
    if not (directory / WORKER_SCRIPT).is_file():
        return _MISSING
    return _typesetter_for(str(directory), os.environ.get(NODE_VARIABLE, "").strip() or "node",
                           os.environ.get(CJK_FONT_VARIABLE, "").strip())


@lru_cache(maxsize=4)
def _typesetter_for(directory: str, node: str, cjk_font: str) -> MathTypesetter:
    env = {"PATH": os.environ.get("PATH", "")}
    if cjk_font:
        env[CJK_FONT_VARIABLE] = cjk_font
    return MathTypesetter([node, str(Path(directory) / WORKER_SCRIPT)], env=env, cwd=directory)


class _MissingTypesetter(MathTypesetter):
    """No worker installed: every formula keeps its TeX, without starting a process."""

    def __init__(self) -> None:
        super().__init__([])

    def typeset(self, tex: str, display: bool) -> Typeset:
        return Typeset("unavailable", "NOT_INSTALLED")


_MISSING = _MissingTypesetter()


# ---------------------------------------------------------------------------------------------
# One answer.


@dataclass(frozen=True)
class MathNote:
    """Why the ``ordinal``-th formula of the answer keeps its TeX source."""

    code: str
    ordinal: int
    display: bool
    detail: str


_NOTE_CODES = {"invalid": "math_invalid", "limit": "math_limit", "unsupported": "math_unsupported",
               "timeout": "math_timeout", "unavailable": "math_unavailable"}
MATH_REASONS = {
    "math_invalid": "is TeX the typesetter refuses; its source is shown instead",
    "math_limit": "is over a typesetting limit; its source is shown instead",
    "math_unsupported": "uses a construct the typesetter does not draw like KaTeX yet; its source is shown instead",
    "math_timeout": "was not typeset in time; its source is shown instead",
    "math_unavailable": "could not be typeset because the typesetter is not available; its source is shown instead",
}


def math_diagnostic(note: MathNote) -> dict[str, str]:
    kind = "block" if note.display else "inline"
    detail = f" ({note.detail})" if note.detail else ""
    return {"code": note.code, "path": "/answer",
            "message": f"formula {note.ordinal} ({kind}) {MATH_REASONS[note.code]}{detail}"}


def typeset_formulas(compiled: Compiled, typesetter: MathTypesetter) -> list[MathNote]:
    """Typeset every formula of a compiled LP-MDX answer, in document order, within the answer's
    limits; put the glyph outlines into ``compiled.data`` and return why any formula was not drawn.

    Block formulas are its ``LPMath_Default`` components, inline ones the spans whose ``math`` is
    still ``{tex, display}`` (``markdown.inline_spans``). One that is drawn gains ``geometry`` (an inline one becomes ``math``:
    ``{tex, geometry}``); one that is not keeps its TeX source, as a Markdown answer shows it.
    """

    glyphs: dict[str, str] = {}
    spent = 0
    cjk_spent = 0
    notes: list[MathNote] = []
    ordinal = 0

    def decide(tex: str, display: bool, block: bool) -> dict[str, Any] | None:
        nonlocal spent, cjk_spent, ordinal
        ordinal += 1
        if len(tex) > MAX_TEX_LENGTH:
            result = Typeset("limit", "TEX_LENGTH")
        elif ordinal > MAX_ANSWER_FORMULAS:
            result = Typeset("limit", "ANSWER_FORMULAS")
        else:
            result = typesetter.typeset(tex, display)
        if result.status == "ok":
            new = [(name, outline) for name, outline in result.glyphs if name not in glyphs]
            cost = len(result.paths) + sum(len(name) + len(outline) for name, outline in new)
            cjk_cost = sum(len(outline) for name, outline in new if name.startswith("CJK-"))
            if spent + cost > MAX_ANSWER_GEOMETRY_BYTES:
                result = Typeset("limit", "ANSWER_BYTES")
            elif cjk_spent + cjk_cost > MAX_ANSWER_CJK_BYTES:
                result = Typeset("limit", "CJK_BYTES")
            else:
                spent += cost
                cjk_spent += cjk_cost
                glyphs.update(new)
                geometry: dict[str, Any] = {"width": result.width, "height": result.height, "depth": result.depth,
                                            "paths": result.paths}
                if result.glyphs:
                    geometry["glyphs"] = {"path": GLYPHS_PATH}
                return geometry
        notes.append(MathNote(_NOTE_CODES[result.status], ordinal, block, result.code))
        return None

    for component in compiled.components.values():
        kind = component["component"]
        if any(component is overflow for overflow in compiled.math_overflow):
            # A block formula too long even for LPMath_Default's `tex` is already its source, as
            # code; it counts and is reported like any formula over the length limit.
            ordinal += 1
            notes.append(MathNote("math_limit", ordinal, True, "TEX_LENGTH"))
        elif kind == MATH:
            geometry = decide(str(component["tex"]), True, True)
            if geometry is not None:
                component["geometry"] = geometry
        elif kind == RICH_TEXT:
            component["content"] = _typeset_spans(component["content"], decide)
        elif kind == TABLE:
            for section in ("header", "rows"):
                for row in component.get(section, []):
                    for cell in row:
                        cell["content"] = _typeset_spans(cell["content"], decide)
    if glyphs:
        compiled.data.setdefault(GLYPH_DATA_KEY, {})[GLYPH_GROUP] = glyphs
    return notes


def _typeset_spans(spans: list[dict[str, Any]],
                   decide: Callable[[str, bool, bool], dict[str, Any] | None]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for span in spans:
        pending = span.get("math")
        if isinstance(pending, dict) and "display" in pending:
            tex = str(pending["tex"])
            geometry = decide(tex, bool(pending["display"]), False)
            if geometry is not None:
                out.append({**span, "math": {"tex": tex, "geometry": geometry}})
                continue
            # Not drawn: the source as written, joined to the text beside it as Markdown would,
            # in spans no longer than one may be.
            span = {name: value for name, value in span.items() if name != "math"}
            text = span["text"]
            while len(text) > MAX_SPAN_LENGTH:
                out.append({**span, "text": text[:MAX_SPAN_LENGTH]})
                text = text[MAX_SPAN_LENGTH:]
            span = {**span, "text": text}
        previous = out[-1] if out else None
        if (previous is not None and "math" not in previous and "math" not in span
                and {k: v for k, v in previous.items() if k != "text"} == {k: v for k, v in span.items() if k != "text"}
                and len(previous["text"]) + len(span["text"]) <= MAX_SPAN_LENGTH):
            out[-1] = {**previous, "text": previous["text"] + span["text"]}
        else:
            out.append(span)
    return out


__all__ = ["MathNote", "MathTypesetter", "Typeset", "default_typesetter", "math_diagnostic", "typeset_formulas"]
