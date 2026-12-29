"""Write an Aegis program for a request, check it, repair once, and publish it by job id.

The model is asked for two blocks: a ```json description of the program (title, two or three
lines on how to use it, and the values the app may change from outside) and a ```jsx program
that reads those values with ``useHostState()``. The checker (``ui-check.mjs``) compiles the
program and runs it once in QuickJS with those starting values; a program it rejects gets one
repair with its diagnostics. A ready program is kept in the session and announced twice: a
``ui`` event for the page and a ``say`` event for the voice model, so it can explain it.
"""

from __future__ import annotations

import asyncio
import errno
from dataclasses import dataclass, field
import hashlib
import json
import math
import os
from pathlib import Path
import re
import secrets
import tempfile
from time import perf_counter
from collections.abc import Awaitable, Callable
from typing import Any

import httpx
import logging

from littlepress_playground.aegis_live.config import ChatModel, Settings, chat_models
from littlepress_playground.aegis_live.profiles import Profile, ui_addendum
from littlepress_playground.aegis_live.session import Artifact, TurnContext

log = logging.getLogger("uvicorn.error")

REPO_ROOT = Path(__file__).resolve().parents[5]
GUIDE_PATH = Path(os.environ.get("VOICE_UI_GUIDE", REPO_ROOT / "generation/aegis-check/src/aegis-ui/authoring-guide.md"))
# What takes the place of the guide's 3D section where the page runs scene scripts (three.js).
SCENE_GUIDE_PATH = Path(os.environ.get("VOICE_UI_SCENE_GUIDE", REPO_ROOT / "generation/aegis-check/src/aegis-ui/three-scene-guide.md"))
DEFAULT_CHECKER = REPO_ROOT / "generation/aegis-check/scripts/ui-check.mjs"
CHECKER_PATH = Path(os.environ.get("VOICE_UI_CHECKER", DEFAULT_CHECKER))
CHECKER_STATE = DEFAULT_CHECKER.parent / "build-state.mjs"
BOOTSTRAP_HINT = "run ./scripts/bootstrap.sh"
MAX_INPUTS = 6
# The person's language (TurnContext.session.language) as the program must write it.
LANGUAGES = {"en": "English", "zh": "Chinese"}
INPUT_TYPES = {"number", "string", "boolean"}
# Screens one session may be building at once, and all sessions together.
MAX_JOBS_PER_SESSION = 2
# What a new version of a program says it changed, shown under it on the page.
MAX_CHANGES = 4
# Tokens one answer may use, thinking included. A new version repeats the whole program with
# more in it, and a thinking model (deepseek-flash) spends part of the budget before writing.
# deepseek-flash at its default (high) effort thinks 9k to 12k tokens before writing a calculator
# or a checklist, and ran out of 16k on a game and a timer; editing a program once took over 24k.
# Edits that are cut off fall back to writing the whole program.
MAX_TOKENS = 32000
MAX_TOKENS_REVISION = 32000

EDIT_RULES = """Answer with a ```json block and then your edits to the program, nothing else.

1. The ```json block: the whole description of the new version, as for a new program (`title` unchanged unless the change asks for another, `usage`, every input in `inputs`), and `changes`: one to four short lines in the person's language, each naming one thing you changed, such as "Added a 6-hour temperature line".
2. Each edit, exactly in this form:
<<<<<<< SEARCH
lines copied exactly from the program on screen
=======
the lines that take their place
>>>>>>> REPLACE

Copy into SEARCH only a few lines, enough to match one place in the program. Edits apply in order, each to the program as the edits before it left it. To add something, SEARCH for the lines where it goes and repeat them in REPLACE together with the new lines. Change only what the change asks: everything else stays as it is, including the names and meaning of the inputs."""

# A new version written whole: when the edits above did not fit the program, and for repairs.
REVISE_RULES = """Answer with both blocks again, with the whole new program, not only the changed lines. Keep everything the change does not mention as it is: the `title` (do not add the change to it), the data, the words, the colours, and the names and meaning of the inputs (add an input the change needs; drop one only when the change removes it). In the ```json block, also give `changes`: one to four short lines in the person's language, each naming one thing you changed, such as "Added a 6-hour temperature line"."""
# Said with the request when the person turned three.js on. The assistant words a request in terms of
# "process diagrams" and "views from above", which otherwise reads as a flat drawing.
SCENE_RULE = """The person wants 3D drawn with three.js. When this is about a machine, a plant, a site, a building or another real thing or place, show it in a <ThreeScene>, also when the request does not say 3D. A monitoring board, a control room or a digital twin of it is one <SceneBoard> that fills the page with that scene; a layout, a process diagram or an animation the request describes is the scene itself, not another drawing beside it. When it is about nothing of the kind, such as a calculator or a list, use no 3D."""
MAX_JOBS = 8
# Checker runs at once (each is a Node process running QuickJS; the hosted machine has 2 CPUs).
MAX_CHECKS = int(os.environ.get("AEGIS_LIVE_MAX_CHECKS", "2") or "2")

# How a program is written for this conversation (owned by generation/aegis-check, beside the
# guide, so the on-device Aegis of the iOS demo asks for programs the same way).
RULES_PATH = Path(os.environ.get("VOICE_UI_RULES", REPO_ROOT / "generation/aegis-check/src/aegis-ui/live-program-rules.md"))

_FENCE = re.compile(r"```[ \t]*([A-Za-z0-9_+-]*)[^\n]*\n(.*?)(?:\n```|\Z)", re.DOTALL)
_CODE = {"", "jsx", "tsx", "js", "javascript", "react"}
_NAME = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,39}$")


class GenerationError(RuntimeError):
    pass


NODE_MISSING = "the checker could not start; the service needs Node 24 on its PATH"
# Set once the checker was found usable, so later screens skip the probe. A check that then finds
# the checker's modules gone clears it again (see _check).
_checker_ready = False


class EditError(GenerationError):
    """The edits of a new version do not fit the program: write it whole instead."""


def _ours() -> bool:
    """Whether CHECKER_PATH is this repository's checker (not a VOICE_UI_CHECKER override)."""
    return CHECKER_PATH.resolve() == DEFAULT_CHECKER.resolve()


# What the checker's own probe (scripts/build-state.mjs --probe) says, as the person reads it.
# "stale" and "fresh" are usable and absent here.
BUILD_PROBLEMS = {
    "missing": f"the checker is not built; {BOOTSTRAP_HINT}",
    "failed": "the checker's last build failed; run ./generation/aegis-check/scripts/build.sh to see why",
    "dependencies": f"the checker is missing a dependency; {BOOTSTRAP_HINT}",
}


async def _build_state() -> str | None:
    """The checker's own verdict (scripts/build-state.mjs --probe): missing, failed, dependencies,
    stale or fresh. The probe also loads the built checker, so a missing dependency shows here.

    Raises FileNotFoundError or PermissionError when node cannot be started; None when the
    verdict is unknown.
    """
    process = await asyncio.create_subprocess_exec(
        "node", str(CHECKER_STATE), "--probe", stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    try:
        stdout, _ = await asyncio.wait_for(process.communicate(), timeout=10)
        state = json.loads(stdout).get("state")
    except (TimeoutError, ValueError, AttributeError) as error:
        log.warning("aegis live: checker build state unknown (%s)", type(error).__name__)
        return None
    finally:
        if process.returncode is None:
            process.kill()
            await asyncio.shield(process.wait())
    return state if isinstance(state, str) else None


async def checker_problem() -> str | None:
    """A setup problem that would fail every check, found before any model is paid for.

    The checker decides whether its build is current; this service does not look inside
    ``generation/aegis-check``. Anything short of a known problem lets the screen go ahead: the check itself
    still reports a broken checker.
    """
    global _checker_ready
    if _checker_ready or not _ours():
        return None  # A custom checker (VOICE_UI_CHECKER) manages its own build.
    try:
        state = await _build_state()
    except (FileNotFoundError, PermissionError):
        return NODE_MISSING
    except OSError as error:  # out of processes or files: try again with the next screen
        log.warning("aegis live: checker build state unknown (%s)", errno.errorcode.get(error.errno or 0, "OSError"))
        return None
    if state in BUILD_PROBLEMS:
        return BUILD_PROBLEMS[state]
    if state == "stale":
        # Still usable, but it checks with older rules (dev.sh --client-manifest does not rebuild it).
        log.warning("aegis live: the checker build is older than its sources; %s", BOOTSTRAP_HINT)
    _checker_ready = True
    return None


# Reads a model answer into the program's description and its source.
Parse = Callable[[str], tuple[dict[str, Any], str]]


@dataclass
class Draft:
    spec: dict[str, Any]
    source: str
    model: str
    model_ms: int
    output_tokens: int | None
    # Of those, the tokens a thinking model spent before answering (when the service says).
    reasoning_tokens: int | None = None


@dataclass
class Timing:
    started: float = field(default_factory=perf_counter)
    steps: list[dict[str, Any]] = field(default_factory=list)

    def mark(self, step: str, **extra: Any) -> None:
        self.steps.append({"step": step, "ms": round((perf_counter() - self.started) * 1000), **extra})


def _loads_lenient(body: str) -> Any:
    """JSON as models write it: tolerate // comments and trailing commas."""
    try:
        return json.loads(body)
    except json.JSONDecodeError:
        stripped = re.sub(r"(^|[,{\[\s])//[^\n]*", r"\1", body)
        stripped = re.sub(r",(\s*[}\]])", r"\1", stripped)
        try:
            return json.loads(stripped)
        except json.JSONDecodeError:
            return None


def parse_answer(text: str) -> tuple[dict[str, Any], str]:
    """The description and the program in a model answer. A fenced block that reads as a JSON
    object describing the program is the description, whatever its language tag."""
    spec: dict[str, Any] | None = None
    programs: list[str] = []
    for match in _FENCE.finditer(text):
        language, body = match.group(1).lower(), match.group(2).strip()
        if spec is None and (language in ("json", "json5", "jsonc") or body.startswith("{")):
            parsed = _loads_lenient(body)
            if isinstance(parsed, dict) and ("inputs" in parsed or "title" in parsed):
                spec = parsed
                continue
        if language in _CODE and body:
            programs.append(body)
    if not programs:
        raise GenerationError("the model wrote no program")
    return spec or {}, max(programs, key=len)


# Each marker is a whole line, so `// =======` inside the program is not taken for one.
_EDIT = re.compile(r"^<{5,9} ?SEARCH[ \t]*\n(.*?)\n?^={5,9}[ \t]*\n(.*?)\n?^>{5,9} ?REPLACE[ \t]*$", re.DOTALL | re.MULTILINE)
_SEARCH_MARKER = re.compile(r"^<{3,}\s*SEARCH", re.MULTILINE)
_ANY_MARKER = re.compile(r"^(?:<{5,9} ?SEARCH|={5,9}|>{5,9} ?REPLACE)[ \t]*$", re.MULTILINE)


def _line_aligned(source: str, at: int, length: int) -> bool:
    end = at + length
    return (at == 0 or source[at - 1] == "\n") and (end == len(source) or source[end] == "\n" or source[end - 1] == "\n")


def apply_edits(source: str, edits: list[tuple[str, str]]) -> str:
    """Apply SEARCH/REPLACE edits in order. Each must match exactly one place: as written, or
    else line by line with the spaces around each line ignored (models re-indent)."""
    for number, (search, replace) in enumerate(edits, 1):
        if not search.strip():
            raise EditError(f"edit {number} has nothing to search for")
        # Whole lines as written; part of a line (`total` inside `subtotal`) is not a match.
        places = [match.start() for match in re.finditer(re.escape(search), source) if _line_aligned(source, match.start(), len(search))]
        if len(places) == 1:
            source = source[:places[0]] + replace + source[places[0] + len(search):]
            continue
        if len(places) > 1:
            raise EditError(f"edit {number} matches {len(places)} places in the program")
        lines = source.split("\n")
        wanted = [line.strip() for line in search.strip("\n").split("\n")]
        hits = [at for at in range(len(lines) - len(wanted) + 1) if [line.strip() for line in lines[at:at + len(wanted)]] == wanted]
        if len(hits) != 1:
            raise EditError(f"edit {number} matches {'no place' if not hits else f'{len(hits)} places'} in the program")
        at, new = hits[0], replace.strip("\n")
        source = "\n".join(lines[:at] + (new.split("\n") if new else []) + lines[at + len(wanted):])
    return source


def parse_edits(text: str, base: Artifact) -> tuple[dict[str, Any], str]:
    """The description and the program of a new version written as edits to `base`. Inputs of
    `base` the description leaves out are kept while the program still names them."""
    text = text.replace("\r\n", "\n")
    edits = _EDIT.findall(text)
    if not edits:
        raise EditError("the answer has no edits")
    if len(_SEARCH_MARKER.findall(text)) != len(edits):
        # A block written wrong would be dropped silently, and its change claimed all the same.
        raise EditError("an edit block is not written in the SEARCH/REPLACE form")
    spec: dict[str, Any] = {}
    for match in _FENCE.finditer(text):
        body = match.group(2).strip()
        if body.startswith("{"):
            parsed = _loads_lenient(body)
            if isinstance(parsed, dict) and ("inputs" in parsed or "title" in parsed or "changes" in parsed):
                spec = parsed
                break
    source = apply_edits(base.source, edits)
    if source == base.source:
        raise EditError("the edits change nothing")
    if _ANY_MARKER.search(source):
        raise EditError("an edit marker was left in the program")
    kept = {key: value for key, value in base.spec.items() if key != "changes"}
    merged = {**kept, **spec}
    old_inputs, new_inputs = base.spec.get("inputs"), spec.get("inputs")
    if isinstance(old_inputs, dict) and isinstance(new_inputs, dict):
        still_read = {name: port for name, port in old_inputs.items() if name not in new_inputs and re.search(rf"\b{re.escape(name)}\b", source)}
        merged["inputs"] = {**still_read, **new_inputs}
    return merged, source


def clean_inputs(raw: Any) -> list[dict[str, Any]]:
    """The declared inputs the page and the voice model may rely on, typed and bounded."""
    if not isinstance(raw, dict):
        return []
    cleaned: list[dict[str, Any]] = []
    for name, port in list(raw.items())[:MAX_INPUTS]:
        if not isinstance(name, str) or not _NAME.match(name) or not isinstance(port, dict):
            continue
        kind = port.get("type")
        value = port.get("value")
        if kind not in INPUT_TYPES:
            continue
        if kind == "number" and (isinstance(value, bool) or not isinstance(value, (int, float))):
            continue
        if kind == "string" and not isinstance(value, str):
            continue
        if kind == "boolean" and not isinstance(value, bool):
            continue
        item: dict[str, Any] = {"name": name, "type": kind, "value": value, "description": str(port.get("description", ""))[:80]}
        if kind == "number":
            for key in ("min", "max", "step"):
                bound = port.get(key)
                if isinstance(bound, (int, float)) and not isinstance(bound, bool):
                    item[key] = bound
        if kind == "string" and isinstance(port.get("options"), list):
            options = [option for option in port["options"] if isinstance(option, str)][:12]
            if options:
                item["type"] = "enum"
                item["options"] = options
        cleaned.append(item)
    return cleaned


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


def runtime_pin(check: dict[str, Any]) -> dict[str, str] | None:
    """The runtime ``ui-check.mjs`` ran the program on (``runtime``: id, version, manifest digest), if it names one."""
    pin = check.get("runtime")
    keys = ("id", "version", "manifest_sha256")
    if isinstance(pin, dict) and all(isinstance(pin.get(key), str) for key in keys):
        return {key: pin[key] for key in keys}
    return None


def with_section(guide: str, section: str) -> str:
    """``guide`` with ``section`` in place of its own section under the same ``## `` heading."""
    heading = section.split("\n", 1)[0]
    start = guide.find(f"\n{heading}\n") + 1
    if not heading.startswith("## ") or start == 0:
        raise ValueError(f"the guide has no section {heading!r}")
    end = guide.find("\n## ", start)
    return guide[:start] + section.rstrip("\n") + ("\n" + guide[end:] if end >= 0 else "\n")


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


def describe_diagnostic(item: dict[str, Any]) -> str:
    where = f"line {item['line']}:" if item.get("line") else ""
    hint = f"（{item['hint']}）" if item.get("hint") else ""
    return " ".join(part for part in (where, f"{item.get('message', '')}{hint}") if part)


DEFAULT_MIN_FONT_PX = 13
_FONT_SIZE = re.compile(r"""(?:fontSize|font-size)\s*[:=]\s*\{?\s*['"]?(\d*\.?\d+)\s*(px|rem|em)?['"]?""")
RUNTIME_BODY_PX = 15  # the runtime's default body size: 1rem / 1em at the top level
_PICTURE_TAG = re.compile(r"<(svg|canvas)\b([^<>]*?)/?>", re.DOTALL)


def lint_source(source: str, inputs: list[dict[str, Any]], checks: dict[str, Any] | None = None) -> list[str]:
    """Accessibility problems that can be read from the program text, as sentences for a repair.

    Rough on purpose: it reads literal font sizes and the opening tags of pictures; inherited sizes,
    layout and real button heights are only measurable in a browser."""
    checks = checks or {}
    problems: list[str] = []
    minimum = checks.get("min_font_px", DEFAULT_MIN_FONT_PX)
    if isinstance(minimum, (int, float)) and not isinstance(minimum, bool):
        sizes_px = [float(match.group(1)) * (RUNTIME_BODY_PX if match.group(2) in ("rem", "em") else 1) for match in _FONT_SIZE.finditer(source)]
        small = sorted({round(value, 1) for value in sizes_px if value < minimum})
        if small:
            sizes = ", ".join(f"{value:g}px" for value in small[:5])
            problems.append(f"Font sizes {sizes} are below the minimum of {minimum:g}px for this screen; make every text, including labels inside SVG and badges, at least {minimum:g}px, written in px.")
    unlabeled = 0
    for match in _PICTURE_TAG.finditer(source):
        attributes = match.group(2)
        if "aria-hidden" in attributes:
            continue
        if "role" not in attributes or "aria-label" not in attributes:
            unlabeled += 1
    if unlabeled:
        problems.append(f"{unlabeled} <svg>/<canvas> picture(s) have no role=\"img\" with an aria-label saying what they show (or aria-hidden=\"true\" if purely decorative).")
    max_steps = checks.get("max_steps")
    if isinstance(max_steps, int) and not isinstance(max_steps, bool):
        step = next((item for item in inputs if item["name"] == "step"), None)
        if step is None:
            problems.append("Declare the current step as an adjustable input named `step` (number, from 1).")
        elif isinstance(step.get("max"), (int, float)) and step["max"] > max_steps:
            problems.append(f"The guide has {step['max']:g} steps; use at most {max_steps}.")
    return problems


# Tags the display does not have hold code, not content: their text would be shown as text.
_CODE_TAGS = ("style", "script")


def unsupported_tags(check: dict[str, Any]) -> list[str]:
    """The tags the trial run found the display does not have (each becomes an inert container)."""
    found = {str(item.get("what", "")) for item in check.get("unsupported") or [] if isinstance(item, dict)}
    return sorted(what[4:] for what in found if what.startswith("tag:"))


def shows_code(check: dict[str, Any]) -> bool:
    """The program writes <style> or <script>: their text would appear on screen."""
    return any(tag in _CODE_TAGS for tag in unsupported_tags(check))


# The checker's 3D scene warnings (framing, things passing through each other, labels) go into
# the same one rewrite as the screen rules. `AEGIS_LIVE_SCENE_FEEDBACK=0` leaves them out, to
# measure what they change.
SCENE_FEEDBACK = os.environ.get("AEGIS_LIVE_SCENE_FEEDBACK", "1") != "0"


def scene_problems(check: dict[str, Any]) -> list[str]:
    """What the checker found wrong in the program's 3D scene, as sentences for a repair."""
    if not SCENE_FEEDBACK:
        return []
    return [str(item.get("message"))[:600] for item in check.get("diagnostics") or []
            if isinstance(item, dict) and item.get("phase") == "scene" and item.get("message")]


# A request for a 3D view is sometimes answered with a projection drawn by hand on a flat
# canvas: no light, depth or orbit, and none of the checker's scene warnings reach it.
_WANTS_3D = re.compile(r"(?<![0-9a-z])3d(?![a-z])|三维|立体|three[- ]dimensional", re.IGNORECASE)
# "3D" that names something other than the view asked for: 3D printing, or a 3D view not wanted.
_NOT_A_3D_VIEW = re.compile(
    r"3d[\s-]*(?:打印|print)\w*"
    r"|(?:不要|不用|不需要|别用|别做|去掉|取消)[^,，。;；\n]{0,6}?(?:3d|三维|立体)"
    r"|\b(?:no|not|non|without|avoid|remove|drop|instead of|rather than)[\s-]+(?:(?:a|an|any|the|in|use|using)\s+)*(?:3d|three[- ]dimensional)(?![a-z])",
    re.IGNORECASE,
)


def flat_scene_problems(request: str, source: str) -> list[str]:
    """The request asks for a 3D view but the program builds none with `Scene3D`."""
    if not SCENE_FEEDBACK or not _WANTS_3D.search(_NOT_A_3D_VIEW.sub(" ", request)) or "<Scene3D" in source:
        return []
    return ["The request asks for a 3D view, but the program draws no `Scene3D`. Build the 3D view with `Scene3D` and its shapes "
            "instead of your own projection on a canvas, and keep everything else the program shows and does."]


def unsupported_problems(check: dict[str, Any]) -> list[str]:
    tags = unsupported_tags(check)
    code = [f"<{tag}>" for tag in tags if tag in _CODE_TAGS]
    other = [f"<{tag}>" for tag in tags if tag not in _CODE_TAGS]
    problems = []
    if code:
        problems.append(f"{' and '.join(code)} are not available: the text inside would appear on screen. Put CSS in each element's `style` prop; there is no style sheet, no @keyframes and no `animation`: animate with `transition` on a state change, or with useFrame.")
    if other:
        problems.append(f"{', '.join(other)} are not available and become empty containers: use the elements and components the guide lists.")
    return problems


def writes_scenes(ctx: TurnContext, base: Artifact | None) -> bool:
    """Whether a program may draw with three.js: as the page asked, but a changed screen keeps the kind of 3D it has.

    The guide for three.js says nothing of the 3D components, so a program that uses them needs the other one.
    """
    if base is not None and (base.scene_scripts or "Scene3D" in (base.source or "")):
        return base.scene_scripts
    return ctx.session.scene_scripts


class Generator:
    def __init__(self, settings: Settings, *, guide: str | None = None, artifact_prefix: str = "/api") -> None:
        self.settings = settings
        self.artifact_prefix = artifact_prefix
        self.models = chat_models(settings.primary, settings.fallback)
        # A missing guide or rules file stops only new screens, not the Playground around them.
        rules: str | None = None
        try:
            if guide is None:
                guide = GUIDE_PATH.read_text(encoding="utf-8")
            rules = RULES_PATH.read_text(encoding="utf-8").removesuffix("\n")
        except OSError as error:
            log.error("aegis live: authoring guide %s or rules %s unreadable (%s); screens are off", GUIDE_PATH, RULES_PATH, type(error).__name__)
        self.system = f"{guide}\n\n{rules}" if guide is not None and rules is not None else None
        # The same prompt for a page that runs scene scripts; None: this server cannot write them.
        self.scene_system: str | None = None
        if guide is not None and rules is not None:
            try:
                self.scene_system = f"{with_section(guide, SCENE_GUIDE_PATH.read_text(encoding='utf-8'))}\n\n{rules}"
            except (OSError, ValueError) as error:
                log.warning("aegis live: no three.js scenes, scene guide %s unusable (%s)", SCENE_GUIDE_PATH, type(error).__name__)
        self._tasks: set[asyncio.Task[None]] = set()
        self._jobs: dict[str, int] = {}
        # Sessions with a new version being built. While one is, no other screen starts there, and
        # a new version waits for every screen in progress: else two versions of one program, or a
        # version and a new screen, would race to be the screen on display.
        self._revising: set[str] = set()
        self._checks: tuple[asyncio.AbstractEventLoop, asyncio.Semaphore] | None = None

    def use_settings(self, settings: Settings) -> None:
        """Write the next screens with these models (the studio changed its keys)."""
        self.settings = settings
        self.models = chat_models(settings.primary, settings.fallback)

    async def start(self, ctx: TurnContext, request: str, context: str, *, base: str | None = None) -> str:
        session_id = ctx.session.id
        if self.system is None:
            raise GenerationError("screens are not available on this server")
        earlier = ctx.session.artifacts.get(base) if base is not None else None
        if base is not None and (earlier is None or not earlier.source):
            raise GenerationError("that screen is gone; make a new one with generate_ui")
        if self.scene_system is None and writes_scenes(ctx, earlier):
            raise GenerationError("three.js scenes are not available on this server; the 3D setting beside the composer turns them off")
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

        task = asyncio.create_task(self._run(ctx, job_id, request, context, base=earlier) if earlier else self._run(ctx, job_id, request, context))
        self._tasks.add(task)
        task.add_done_callback(done)
        started: dict[str, Any] = {"type": "ui", "job_id": job_id, "status": "started", "request": request}
        if earlier is not None:
            started.update(base=earlier.job_id, version=earlier.version + 1, title=str(earlier.spec.get("title") or "")[:60])
        await ctx.session.emit(started)
        return job_id

    async def _run(self, ctx: TurnContext, job_id: str, request: str, context: str, *, base: Artifact | None = None) -> None:
        timing = Timing()
        scene_scripts = writes_scenes(ctx, base)

        async def report(step: str) -> None:
            # What is being done now, how long the job has run, and the tokens written so far.
            tokens = sum(item.get("output_tokens") or 0 for item in timing.steps)
            await ctx.session.emit({"type": "ui", "job_id": job_id, "status": "progress", "step": step,
                                    "ms": round((perf_counter() - timing.started) * 1000), "output_tokens": tokens})

        try:
            # Before any model call, and here rather than in start() so the page shows it too.
            if (problem := await checker_problem()) is not None:
                raise GenerationError(problem)
            artifact, spec, inputs = await self._generate(ctx.session.profile, job_id, request, context, timing, language=ctx.session.language, words=ctx.session.last_words,
                                                          base=base, values=ctx.session.inputs.get(base.job_id, []) if base else [], report=report,
                                                          effort=ctx.session.thinking, scene_scripts=scene_scripts)
            latest = ctx.session.latest_program()
            if base is not None and latest is not None and latest.job_id != base.job_id:
                raise GenerationError("the screen on display changed while this version was being built")
        except Exception as error:  # noqa: BLE001 - the page and the voice model must hear about it
            reason = str(error)[:200]
            timing.mark("failed")
            # The agent may already have said it is done; the conversation must say it is not.
            what = f'The change to "{str(base.spec.get("title") or "the screen")[:60]}"' if base is not None else "The new screen"
            outcome = "The screen on display is unchanged." if base is not None else "Nothing new is shown."
            ctx.session.remember("ui", f"{what} ({request[:120]}) failed: {reason}. {outcome}")
            await ctx.session.emit({"type": "ui", "job_id": job_id, "status": "failed", "reason": reason, "timing": timing.steps})
            await ctx.say(f"[UI] The screen could not be built this time ({reason}). Tell the user briefly and offer to try again.", job_id)
            return
        artifact.seq = ctx.session.started_seq.pop(job_id, 0)
        if base is not None:
            # A value set on the old version while this one was checked or repaired still counts.
            inputs = keep_values(inputs, ctx.session.inputs.get(base.job_id, []))
            artifact.host_meta = host_meta(inputs) if inputs else None
        ctx.session.keep_program(artifact, inputs)
        title = str(spec.get("title") or request)[:60]
        raw_usage = spec.get("usage")
        lines = [raw_usage] if isinstance(raw_usage, str) else raw_usage
        usage = [line[:120] for line in lines if isinstance(line, str)][:3] if isinstance(lines, list) else []
        raw_changes = spec.get("changes") if base is not None else None
        changes = [line[:120] for line in ([raw_changes] if isinstance(raw_changes, str) else raw_changes or []) if isinstance(line, str) and line.strip()][:MAX_CHANGES]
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

    async def _generate(
        self, profile: Profile, job_id: str, request: str, context: str, timing: Timing, *, language: str | None = None, words: str = "",
        base: Artifact | None = None, values: list[dict[str, Any]] | None = None, report: Callable[[str], Awaitable[None]] | None = None,
        effort: str | None = None, scene_scripts: bool = False,
    ) -> tuple[Artifact, dict[str, Any], list[dict[str, Any]]]:
        """Write a program for `request`, or, given `base`, a new version of that program changed as
        `request` says, starting from the input `values` the person has set on it."""

        async def step(name: str) -> None:
            if report is not None:
                await report(name)

        prompt = request if not context else f"{request}\n\nContext: {context}"
        if base is not None:
            prompt = f"Change the program below. The change: {prompt}"
        # The request reaches here in the agent's words, which are sometimes not the person's
        # language; name the person's language, and give their own words so that an explicit
        # wish (another language, two languages, a word kept as written) can win over it.
        if language in LANGUAGES:
            prompt += f"\n\nThe person's language: {LANGUAGES[language]}."
            if words.strip():
                # Whole: a wish often comes last ("…, in English please"). /turn caps it at 2000.
                prompt += f" Their own words: \"{words.strip()}\""
        if scene_scripts and base is None:
            prompt += f"\n\n{SCENE_RULE}"
        limit = MAX_TOKENS_REVISION if base is not None else MAX_TOKENS
        if base is None:
            await step("write")
            draft = await self._write(prompt, profile, limit, effort=effort, scene_scripts=scene_scripts)
            timing.mark("model", model=draft.model, model_ms=draft.model_ms, output_tokens=draft.output_tokens, reasoning_tokens=draft.reasoning_tokens)
        else:
            # A new version as edits to the program on screen: a fraction of the tokens and time of
            # writing it again. Edits that do not fit it get the program written whole instead.
            prompt += f"\n\nThe program on screen now:\n```json\n{json.dumps(base.spec, ensure_ascii=False)}\n```\n```jsx\n{base.source}\n```"
            await step("revise")
            try:
                draft = await self._write(f"{prompt}\n\n{EDIT_RULES}", profile, limit, parse=lambda text: parse_edits(text, base), effort=effort, scene_scripts=scene_scripts)
                timing.mark("model", edits=True, model=draft.model, model_ms=draft.model_ms, output_tokens=draft.output_tokens, reasoning_tokens=draft.reasoning_tokens)
            except EditError as error:
                timing.mark("edits_failed", reason=str(error)[:160])
                log.info("ui %s: edits did not apply (%s); writing the program whole", job_id, str(error)[:160])
                await step("rewrite_whole")
                draft = await self._write(f"{prompt}\n\n{REVISE_RULES}", profile, limit, effort=effort, scene_scripts=scene_scripts)
                timing.mark("model", model=draft.model, model_ms=draft.model_ms, output_tokens=draft.output_tokens, reasoning_tokens=draft.reasoning_tokens)
            # Repairs below answer with the whole program, so they read the rules for that.
            prompt += f"\n\n{REVISE_RULES}"
        changes = draft.spec.get("changes")
        inputs = clean_inputs(draft.spec.get("inputs"))
        if not inputs:
            # Nothing the voice model could change: ask once more, naming the rule.
            timing.mark("no_inputs", spec_keys=sorted(draft.spec))
            await step("rewrite")
            draft = await self._write(profile=profile, max_tokens=limit, prompt=f"{prompt}\n\nAnswer with both blocks. The ```json block must list in `inputs` the values a person may want to change by voice (at least one), named with English ASCII identifiers such as length_m, and the program must read them with useHostState() under those names.", effort=effort, scene_scripts=scene_scripts)
            timing.mark("model_again", model=draft.model, model_ms=draft.model_ms, output_tokens=draft.output_tokens, reasoning_tokens=draft.reasoning_tokens)
            inputs = clean_inputs(draft.spec.get("inputs"))
        inputs = keep_values(inputs, values or [])
        await step("check")
        check = await self._check(draft.source, inputs, scene_scripts)
        timing.mark("check", status=check["status"])
        if check["status"] == "invalid":
            problems = "\n".join(f"- {describe_diagnostic(item)}" for item in check.get("diagnostics", [])[:12]) or "- (the checker gave no reason)"
            repair = f"{prompt}\n\nYour last program did not pass the check:\n{problems}\n\nYour last answer:\n```json\n{json.dumps(draft.spec, ensure_ascii=False)}\n```\n```jsx\n{draft.source}\n```\n\nFix it and answer again with both blocks."
            await step("fix")
            draft = await self._write(repair, profile, limit, effort=effort, scene_scripts=scene_scripts)
            timing.mark("repair", model=draft.model, model_ms=draft.model_ms, output_tokens=draft.output_tokens, reasoning_tokens=draft.reasoning_tokens)
            inputs = keep_values(clean_inputs(draft.spec.get("inputs")), values or []) or inputs
            await step("check")
            check = await self._check(draft.source, inputs, scene_scripts)
            timing.mark("recheck", status=check["status"])
        if check["status"] == "ok":
            def problems_of(source: str, inputs: list[dict[str, Any]], check: dict[str, Any]) -> list[str]:
                return (lint_source(source, inputs, profile.checks) + unsupported_problems(check) + scene_problems(check)
                        # A change to a program says what to do with the view it has ("replace the 3D view").
                        + (flat_scene_problems(f"{request}\n{words}", source) if base is None else []))

            async def polish(problems: list[str]) -> bool:
                """One rewrite for `problems`; True when it is kept."""
                nonlocal draft, inputs, check
                listed = "\n".join(f"- {item}" for item in problems)
                fix = f"{prompt}\n\nYour program works, but breaks these rules for this screen:\n{listed}\n\nYour last answer:\n```json\n{json.dumps(draft.spec, ensure_ascii=False)}\n```\n```jsx\n{draft.source}\n```\n\nFix them, change nothing else the program shows or does, and answer again with both blocks."
                await step("polish")
                try:
                    fixed = await self._write(fix, profile, limit, effort=effort, scene_scripts=scene_scripts)
                except GenerationError as error:
                    # The program already works: a rewrite that does not arrive must not lose it.
                    timing.mark("polish_failed", reason=str(error)[:160])
                    return False
                timing.mark("repair", reason="lint", model=fixed.model, model_ms=fixed.model_ms, output_tokens=fixed.output_tokens, reasoning_tokens=fixed.reasoning_tokens)
                fixed_inputs = keep_values(clean_inputs(fixed.spec.get("inputs")), values or []) or inputs
                await step("check")
                fixed_check = await self._check(fixed.source, fixed_inputs, scene_scripts)
                timing.mark("recheck", status=fixed_check["status"])
                # Keep the working first program if the fix breaks it, or if the fix drops its 3D scene
                # (a rewrite can lose the scene the warnings were about instead of mending it).
                dropped_scene = "<Scene3D" in draft.source and "<Scene3D" not in fixed.source
                if dropped_scene:
                    timing.mark("polish_dropped", what="Scene3D")
                # A fix that starts to show code as text would be refused below, and the good draft with it.
                adds_code = shows_code(fixed_check) and not shows_code(check)
                if fixed_check["status"] != "ok" or dropped_scene or adds_code:
                    return False
                draft, inputs, check = fixed, fixed_inputs, fixed_check
                return True

            lint = problems_of(draft.source, inputs, check)
            timing.mark("lint", problems=len(lint))
            # One rewrite for rules; a second only when the program would show code as text.
            if lint and (shows_code(check) or not any(step["step"] == "repair" for step in timing.steps)):
                warned = bool(scene_problems(check))
                if await polish(lint):
                    lint = problems_of(draft.source, inputs, check)
                    timing.mark("lint_again", problems=len(lint))
                    # The rewrite can build a 3D scene the first program did not have (a flat drawing
                    # made into a Scene3D): what the checker finds in that new scene goes back once.
                    if not warned and scene_problems(check):
                        timing.mark("scene_again", problems=len(scene_problems(check)))
                        if await polish(lint):
                            timing.mark("lint_again", problems=len(problems_of(draft.source, inputs, check)))
        if base is not None and "changes" not in draft.spec and changes is not None:
            draft.spec["changes"] = changes  # a repair rewrote the program but not what changed
        if check["status"] == "ok" and shows_code(check):
            # Never hand over a program whose CSS or script would be shown to the person as text.
            raise GenerationError("the program writes <style> or <script>, whose text would show on screen")
        if check["status"] == "error":
            # No verdict on the program: a setup problem, or the checker process not finishing within
            # 60 s. A program that is too slow or too big gets a verdict instead (CPU_LIMIT,
            # SOURCE_BUDGET, ...), which is repaired above; this is not, so it is said plainly.
            raise GenerationError(check.get("error") or "the checker failed")
        if check["status"] != "ok" or not isinstance(check.get("compiled"), str):
            first = (check.get("diagnostics") or [{}])[0]
            raise GenerationError(f"the program did not pass the check: {describe_diagnostic(first) or check.get('error') or check['status']}")
        program = check["compiled"]
        artifact = Artifact(job_id=job_id, program=program, sha256=hashlib.sha256(program.encode("utf-8")).hexdigest(), host_meta=host_meta(inputs) if inputs else None,
                            spec=draft.spec, source=draft.source, base=base.job_id if base else None, version=base.version + 1 if base else 1,
                            runtime=runtime_pin(check), scene_scripts=check.get("sceneScripts") is True)
        return artifact, draft.spec, inputs

    async def _write(self, prompt: str, profile: Profile | None = None, max_tokens: int = MAX_TOKENS, parse: Parse | None = None, effort: str | None = None,
                     scene_scripts: bool = False) -> Draft:
        system = self.scene_system if scene_scripts else self.system
        if not self.models or system is None:
            raise GenerationError("no model configured")
        errors: list[str] = []
        for model in self.models:
            try:
                return await self._call(model, prompt, system + (ui_addendum(profile) if profile else ""), max_tokens, parse, effort)
            except EditError:
                raise  # the model answered; the caller has it write the program whole instead
            except GenerationError as error:
                errors.append(f"{model.model}: {error}")
        raise GenerationError("; ".join(errors)[:300])

    async def _call(self, model: ChatModel, prompt: str, system: str, max_tokens: int = MAX_TOKENS, parse: Parse | None = None, effort: str | None = None) -> Draft:
        body = model.request_body(
            messages=[{"role": "system", "content": system}, {"role": "user", "content": prompt}],
            max_tokens=max_tokens,
        )
        if effort is not None:
            body["reasoning_effort"] = effort  # the page's choice wins over the endpoint's
        started = perf_counter()
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(90, connect=10)) as client:
                response = await client.post(model.completions_url, json=body, headers=model.headers)
        except httpx.HTTPError as error:
            raise GenerationError(f"request failed: {type(error).__name__}") from error
        if response.status_code >= 400:
            log.warning("generation model %s: HTTP %s", model.model, response.status_code)
            raise GenerationError(f"the model service answered HTTP {response.status_code}")
        data = response.json()
        choice = (data.get("choices") or [{}])[0]
        text = (choice.get("message") or {}).get("content") or ""
        if choice.get("finish_reason") == "length":
            # Never a whole program, even when a code block has begun: say why instead.
            usage = data.get("usage") or {}
            log.warning("generation model %s: answer cut off at %s tokens (thinking %s)", model.model, max_tokens,
                        (usage.get("completion_tokens_details") or {}).get("reasoning_tokens"))
            raise GenerationError(f"the answer was cut off at the limit of {max_tokens} tokens")
        spec, source = (parse or parse_answer)(text)
        usage = data.get("usage") or {}
        return Draft(spec=spec, source=source, model=model.model, model_ms=round((perf_counter() - started) * 1000),
                     output_tokens=usage.get("completion_tokens"), reasoning_tokens=(usage.get("completion_tokens_details") or {}).get("reasoning_tokens"))

    def _check_slots(self) -> asyncio.Semaphore:
        """The checker slots of the running event loop (tests run several loops)."""
        loop = asyncio.get_running_loop()
        if self._checks is None or self._checks[0] is not loop:
            self._checks = (loop, asyncio.Semaphore(MAX_CHECKS))
        return self._checks[1]

    async def _missing_module(self) -> str:
        """Why the checker could not load a module: its build gone or failed, or a dependency."""
        if not _ours():
            return "the checker is missing a dependency"  # a custom checker is not ours to fix
        global _checker_ready
        _checker_ready = False  # probe again before the next screen pays for a model
        try:
            state = await _build_state()
        except OSError:
            state = None
        return BUILD_PROBLEMS.get(state or "", BUILD_PROBLEMS["dependencies"])

    async def _check(self, source: str, inputs: list[dict[str, Any]], scene_scripts: bool = False) -> dict[str, Any]:
        with tempfile.TemporaryDirectory(prefix="voice-ui-") as folder:
            directory = Path(folder)
            (directory / "program.jsx").write_text(source + "\n", encoding="utf-8")
            argv = ["node", str(CHECKER_PATH), str(directory / "program.jsx"), "--out", str(directory / "program.js")]
            if scene_scripts:
                argv.append("--scene-scripts")
            if inputs:
                (directory / "state.json").write_text(json.dumps(host_meta(inputs)["state"], ensure_ascii=False), encoding="utf-8")
                argv += ["--state", str(directory / "state.json")]
            async with self._check_slots():
                try:
                    process = await asyncio.create_subprocess_exec(*argv, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
                except (FileNotFoundError, PermissionError) as error:  # node missing from PATH, or not executable
                    log.warning("ui-check could not start: %s", type(error).__name__)
                    return {"status": "error", "error": NODE_MISSING}
                except OSError as error:  # out of processes, files or memory: not a setup problem
                    code = errno.errorcode.get(error.errno or 0, type(error).__name__)
                    log.warning("ui-check could not start: %s", code)
                    return {"status": "error", "error": f"the checker could not start ({code})"}
                try:
                    stdout, stderr = await asyncio.wait_for(process.communicate(), timeout=60)
                except TimeoutError:
                    return {"status": "error", "error": "the checker did not finish within 60 s"}
                finally:
                    # Timed out, or this job was cancelled (shutdown): never leave the process.
                    if process.returncode is None:
                        process.kill()
                        await asyncio.shield(process.wait())
            status = {0: "ok", 1: "invalid", 2: "incomplete"}.get(process.returncode if process.returncode is not None else -1, "error")
            try:
                payload = json.loads(stdout) if stdout.strip() else None
            except json.JSONDecodeError:
                payload = None
            # A verdict needs the exit code and a printed result that agrees with it. A checker
            # that crashed (a missing build, say) also exits 1: that is not the program's fault,
            # so it is "error", which buys no repair.
            if status == "error" or not isinstance(payload, dict) or payload.get("status") != status:
                # Only the kind of error: the checker's output can quote the program, which can quote the user.
                printed = stderr.decode("utf-8", "replace")
                kind = re.search(r"\b(ERR_[A-Z_]+)\b", printed) or re.search(r"\b(\w*Error)\b", printed)
                log.warning("ui-check exit %s: %s", process.returncode, kind.group(1) if kind else "no error name")
                if kind and kind.group(1) == "ERR_MODULE_NOT_FOUND":
                    return {"status": "error", "error": await self._missing_module()}
                return {"status": "error", "error": f"the checker failed (exit {process.returncode})"}
            compiled = directory / "program.js"
            if status == "ok" and compiled.is_file():
                payload["compiled"] = compiled.read_text(encoding="utf-8")
            return {**payload, "status": status}
