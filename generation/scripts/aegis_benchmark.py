"""Building blocks for the Aegis UI benchmark: scenarios, prompts, source extraction, idiom
scan, a streaming client that spends through the shared ledger, the checker hook, and the
summary.

The benchmark asks a model to write a small interactive program for each scenario in
``aegis-scenarios.json``, checks it with the Aegis UI checker (``ui-check.mjs``: compile,
then a trial run in QuickJS), gives the model one repair when the check fails, and records
what it cost and how long it took. A later browser step renders the programs that passed.

Nothing here reads ``.env``. Provider keys reach a paid run only through
``InferenceSettings``; the ledger, its lock and the worst-case price come from
``report_benchmark`` so every benchmark in this module spends against the same rules.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
import difflib
import json
from pathlib import Path
import re
import statistics
import subprocess
import sys
import threading
from time import perf_counter
from typing import Any, Protocol

from littlepress_generation.pricing import estimate_cost_usd
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult

if str(Path(__file__).resolve().parent) not in sys.path:  # loaded by file path, as the tests do
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from report_benchmark import BudgetExceeded, Ledger, worst_case_usd  # noqa: E402

CORE_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = CORE_ROOT.parent
DEFAULT_SCENARIOS = CORE_ROOT / "scripts/aegis-scenarios.json"
DEFAULT_GUIDE = CORE_ROOT.parent / "generation/aegis-check/src/aegis-ui/authoring-guide.md"
DEFAULT_CHECKER = CORE_ROOT.parent / "generation/aegis-check/scripts/ui-check.mjs"
DEFAULT_OUTPUT_ROOT = REPO_ROOT / "build/aegis-benchmark"
SCENARIO_FILE_VERSION = 1
CHECK_STATUSES = ("ok", "invalid", "incomplete")
# Exit codes of ui-check.mjs.
CHECK_EXIT_STATUS = {0: "ok", 1: "invalid", 2: "incomplete"}

# Stands in for the authoring guide until the runtime ships its own. A paid run refuses it
# unless asked explicitly, because results written against it say nothing about the guide.
PLACEHOLDER_GUIDE = """Write a small interactive program for LittlePress Aegis.

- Output only a single ```jsx code block with no extra explanation.
- Define a function component named `App` as the entry point using React hooks (`useState`, `useEffect`, `useRef`).
- Build the interface with standard HTML and SVG tags (`div`, `button`, `input`, `select`, `svg`, `circle`, `path`, `text`, etc.).
- Use `requestAnimationFrame` or `setInterval` for animation and `canvas.getContext('2d')` for 2D canvas drawing.
- Do not access the network, external URLs, remote images, external fonts, `eval`, or `new Function`.
"""


# --- Scenarios and prompts -----------------------------------------------------------


def load_scenarios(path: Path = DEFAULT_SCENARIOS) -> list[dict[str, Any]]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    if payload.get("version") != SCENARIO_FILE_VERSION:
        raise ValueError(f"{path}: unknown scenario file version {payload.get('version')!r}.")
    scenarios = list(payload["scenarios"])
    seen: set[str] = set()
    for scenario in scenarios:
        for key in ("id", "number", "title", "prompt", "must_have", "interaction", "change_request"):
            if key not in scenario:
                raise ValueError(f"{path}: scenario {scenario.get('id')!r} has no {key!r}.")
        if scenario["id"] in seen:
            raise ValueError(f"{path}: scenario id {scenario['id']!r} appears twice.")
        seen.add(scenario["id"])
    return scenarios


def host_context(scenario: dict[str, Any]) -> str:
    """What the host app provides, in the words the program needs to use it."""
    host = scenario.get("host")
    if not host:
        return ""
    lines = ["", "Provided by the host app:"]
    for action in host.get("actions", []):
        params = ", ".join(f"{name}: {kind}" for name, kind in action.get("params", {}).items())
        lines.append(f"- Action `{action['id']}`: {action['description']}. Parameters: {params}.")
    for name, port in host.get("inputs", {}).items():
        value = json.dumps(port["value"], ensure_ascii=False)
        lines.append(f"- Input `{name}` ({port['type']}): {port['description']}, currently {value}; the app may update it later.")
    for name, port in host.get("outputs", {}).items():
        lines.append(f"- Output `{name}` ({port['type']}): {port['description']}; write back to the app.")
    return "\n".join(lines)


def host_meta(scenario: dict[str, Any]) -> dict[str, Any] | None:
    """The run page's meta file for a scenario's host: declared ports, actions, starting state."""
    host = scenario.get("host")
    if not host:
        return None
    inputs = host.get("inputs", {})
    return {
        "inputs": {name: {"type": port["type"], "nullable": False} for name, port in inputs.items()},
        "outputs": {name: {"type": port["type"], "nullable": True} for name, port in host.get("outputs", {}).items()},
        "actions": {action["id"]: action.get("consequence", "none") for action in host.get("actions", [])},
        "state": {"revision": 0, "inputs": {name: port["value"] for name, port in inputs.items()}},
    }


def user_prompt(scenario: dict[str, Any]) -> str:
    return f"{scenario['prompt']}{host_context(scenario)}"


def repair_prompt(scenario: dict[str, Any], source: str, diagnostics: Sequence[dict[str, Any]]) -> str:
    problems = "\n".join(f"- {describe_diagnostic(item)}" for item in diagnostics[:20]) or "- (The checker reported no specific reason)"
    return (
        f"{user_prompt(scenario)}\n\nYour previous program failed the checker:\n{problems}\n\n"
        f"Previous program:\n```jsx\n{source}\n```\n\nFix the issues and output the complete program."
    )


def change_prompt(scenario: dict[str, Any], source: str) -> str:
    return (
        f"{user_prompt(scenario)}\n\nCurrent program:\n```jsx\n{source}\n```\n\n"
        f"Make one change on top of it: {scenario['change_request']}. Output the complete updated program."
    )


def describe_diagnostic(item: dict[str, Any]) -> str:
    where = f"Line {item['line']}" if item.get("line") else ""
    if where and item.get("column"):
        where += f" col {item['column']}"
    label = " ".join(str(part) for part in (item.get("phase"), item.get("code")) if part)
    hint = f" ({item['hint']})" if item.get("hint") else ""
    return " ".join(part for part in (where, f"[{label}]" if label else "", f"{item.get('message', '')}{hint}") if part)


# --- Reading the model's answer --------------------------------------------------------

_FENCE = re.compile(r"```[ \t]*([A-Za-z0-9_+-]*)[^\n]*\n(.*?)(?:\n```|\Z)", re.DOTALL)
_CODE_LANGUAGES = {"", "jsx", "tsx", "js", "javascript", "ts", "typescript", "react"}


def extract_source(text: str) -> str | None:
    """The program in a model answer: the longest code fence, else the whole answer when
    it reads as code. None when the answer holds no program."""
    blocks = [match.group(2) for match in _FENCE.finditer(text) if match.group(1).lower() in _CODE_LANGUAGES]
    if blocks:
        source = max(blocks, key=len).strip()
        return source or None
    stripped = text.strip()
    if re.search(r"\bfunction\s+App\b|\bconst\s+App\s*=|export\s+default", stripped):
        return stripped
    return None


@dataclass(frozen=True)
class Idiom:
    code: str
    pattern: re.Pattern[str]
    # "unsupported": the runtime cannot honour it, whatever the checker says.
    # "notable": allowed or emulated, counted to see how often models reach for it.
    severity: str


IDIOMS: tuple[Idiom, ...] = (
    Idiom("import_three", re.compile(r"""(?:from\s+|require\(\s*|import\(\s*)['"](?:three|@react-three/[^'"]+)['"]"""), "unsupported"),
    Idiom("three_global", re.compile(r"\bTHREE\.[A-Z]"), "unsupported"),
    # useFrame is the runtime's own frame hook; these two only exist in react-three-fiber.
    Idiom("r3f_hooks", re.compile(r"\buse(?:Three|Loader)\s*\("), "unsupported"),
    Idiom("network", re.compile(r"\b(?:fetch|importScripts)\s*\(|\bnew\s+(?:XMLHttpRequest|WebSocket|EventSource|RTCPeerConnection)\b|navigator\.sendBeacon"), "unsupported"),
    Idiom("dynamic_code", re.compile(r"\beval\s*\(|\bnew\s+Function\s*\("), "unsupported"),
    Idiom("storage", re.compile(r"\b(?:localStorage|sessionStorage|indexedDB)\b|document\.cookie"), "unsupported"),
    Idiom("url", re.compile(r"""https?://|url\(\s*['"]?(?!data:)[a-z]""", re.IGNORECASE), "unsupported"),
    Idiom("navigation", re.compile(r"\b(?:window\.)?location\.(?:href|assign|replace)|window\.open\s*\("), "unsupported"),
    Idiom("dom_query", re.compile(r"\bdocument\.(?:getElementById|querySelector(?:All)?|getElementsBy\w+|body|documentElement)\b"), "notable"),
    Idiom("dom_create", re.compile(r"\bdocument\.createElement(?:NS)?\s*\("), "notable"),
    Idiom("canvas_2d", re.compile(r"""getContext\(\s*['"]2d['"]"""), "notable"),
    Idiom("webgl", re.compile(r"""getContext\(\s*['"](?:webgl2?|experimental-webgl)['"]"""), "unsupported"),
    Idiom("audio_video", re.compile(r"\bnew\s+(?:Audio|AudioContext)\b|<(?:audio|video)\b"), "unsupported"),
)
_IMPORT = re.compile(r"""^\s*import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]""", re.MULTILINE)
ALLOWED_IMPORTS = frozenset({"react", "preact", "preact/hooks"})


def scan_idioms(source: str, *, allowed_imports: frozenset[str] = ALLOWED_IMPORTS) -> list[dict[str, Any]]:
    """Every idiom the program uses, with its line, for counting by code and severity."""
    found: list[dict[str, Any]] = []
    lines = source.splitlines()
    for number, line in enumerate(lines, start=1):
        for idiom in IDIOMS:
            if idiom.pattern.search(line):
                found.append({"code": idiom.code, "severity": idiom.severity, "line": number, "text": line.strip()[:160]})
    for match in _IMPORT.finditer(source):
        module = match.group(1)
        if module not in allowed_imports and not module.startswith(("three", "@react-three/")):
            at = source.count("\n", 0, match.start()) + 1
            found.append({"code": "import_other", "severity": "unsupported", "line": at, "text": f"import {module}"})
    return found


def idiom_counts(found: Sequence[dict[str, Any]]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for item in found:
        counts[item["code"]] = counts.get(item["code"], 0) + 1
    return dict(sorted(counts.items()))


def change_similarity(before: str, after: str) -> float:
    """How much of the program a change round kept, 0 (rewritten) to 1 (unchanged), by line."""
    return round(difflib.SequenceMatcher(a=before.splitlines(), b=after.splitlines(), autojunk=False).ratio(), 3)


# --- Spending through the ledger, streamed ----------------------------------------------


class StreamingTextClient(Protocol):
    def stream_text(self, developer_prompt: str, user_prompt: str) -> Iterator[str | ProviderRunResult]: ...


class PlainTextClient(Protocol):
    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult: ...


@dataclass
class Generation:
    """One provider call: the text, its cost, and when the text arrived."""

    text: str
    usage: dict[str, Any] | None
    usd: float
    elapsed_ms: int
    first_text_ms: int | None
    # (milliseconds since the call started, characters received so far), one per delta.
    timeline: list[tuple[int, int]]
    truncated: bool
    error: str | None = None


@dataclass
class SharedBudget:
    """The ledger shared by every worker thread of one invocation.

    A call reserves its worst-case price before it starts; calls still running count
    against the limit too, so parallel calls cannot together pass ``max_usd``.
    """

    ledger: Ledger
    max_calls: int
    max_usd: float
    _lock: threading.Lock = field(default_factory=threading.Lock)
    _reserved_usd: float = 0.0
    _running: int = 0

    def reserve(self, amount: float) -> None:
        with self._lock:
            if self.ledger.calls + self._running + 1 > self.max_calls:
                raise BudgetExceeded(
                    f"Refused a call: the ledger has {self.ledger.calls} calls, {self._running} running, "
                    f"and --max-calls is {self.max_calls}."
                )
            if self.ledger.usd + self._reserved_usd + amount > self.max_usd:
                raise BudgetExceeded(
                    f"Refused a call: the ledger has spent ${self.ledger.usd:.4f}, ${self._reserved_usd:.4f} is "
                    f"reserved by running calls, and this call could cost up to ${amount:.4f}, past --max-usd "
                    f"${self.max_usd:.2f}."
                )
            self._reserved_usd += amount
            self._running += 1

    def settle(self, reserved: float, entry: dict[str, Any]) -> None:
        with self._lock:
            self._reserved_usd -= reserved
            self._running -= 1
            self.ledger.record(entry)


@dataclass
class BudgetedClient:
    """Wraps one model's provider client: reserve, stream, record."""

    inner: Any
    budget: SharedBudget
    model: str
    max_output_tokens: int
    context: dict[str, Any]
    # The offline dry run: nothing is billed, so nothing is charged.
    free: bool = False

    def generate(self, developer_prompt: str, prompt: str, *, kind: str, extra: dict[str, Any]) -> Generation:
        reserve = worst_case_usd(self.model, developer_prompt, prompt, self.max_output_tokens)
        self.budget.reserve(reserve)
        entry: dict[str, Any] = {**self.context, **extra, "kind": kind, "at": datetime.now(UTC).isoformat(), "reserved_usd": reserve}
        started = perf_counter()
        timeline: list[tuple[int, int]] = []
        pieces: list[str] = []
        result: ProviderRunResult | None = None

        def elapsed() -> int:
            return round((perf_counter() - started) * 1_000)

        try:
            if hasattr(self.inner, "stream_text"):
                for item in self.inner.stream_text(developer_prompt, prompt):
                    if isinstance(item, str):
                        pieces.append(item)
                        timeline.append((elapsed(), sum(len(piece) for piece in pieces)))
                    else:
                        result = item
            else:
                plain: ProviderTextResult = self.inner.generate_text(developer_prompt, prompt)
                pieces.append(plain.text)
                timeline.append((elapsed(), len(plain.text)))
                result = plain.run
        except BaseException as error:  # Ctrl-C included: the call may already be billed
            entry.update(usd=reserve, elapsed_ms=elapsed(), error=f"{type(error).__name__}: {error}"[:2_000])
            self.budget.settle(reserve, entry)
            if isinstance(error, Exception):
                return Generation(
                    text="".join(pieces), usage=None, usd=reserve, elapsed_ms=entry["elapsed_ms"],
                    first_text_ms=timeline[0][0] if timeline else None, timeline=timeline,
                    truncated=False, error=entry["error"],
                )
            raise
        usage = result.usage if result is not None else None
        if self.free:
            usd = 0.0
        elif usage is None or (usage.input_tokens == 0 and usage.output_tokens == 0):
            usd = reserve  # no usage reported; the call was still billed
        else:
            usd = usage.estimated_cost_usd or estimate_cost_usd(
                self.model,
                input_tokens=usage.input_tokens,
                output_tokens=usage.output_tokens,
                cached_input_tokens=usage.cached_input_tokens,
                cache_write_input_tokens=usage.cache_write_input_tokens,
            )
        entry.update(usd=usd, elapsed_ms=elapsed(), error=None)
        self.budget.settle(reserve, entry)
        return Generation(
            text="".join(pieces),
            usage=usage.model_dump(mode="json") if usage is not None else None,
            usd=usd,
            elapsed_ms=entry["elapsed_ms"],
            first_text_ms=timeline[0][0] if timeline else None,
            timeline=timeline,
            truncated=bool(result.output_truncated) if result is not None else False,
        )


# --- The checker ---------------------------------------------------------------------

Checker = Callable[[Path, Path | None], dict[str, Any]]


def command_checker(command: Sequence[str], *, timeout_seconds: float = 60.0) -> Checker:
    """Run ``ui-check.mjs``-style commands: a JSON result on stdout, exit 0 ok / 1 invalid /
    2 incomplete, and the printed ``status`` must agree with the exit code; anything else is
    ``error`` with the checker's stderr kept. ``{source}``, ``{out}`` (where the compiled program goes) and ``{state}``
    (the Host's starting state; the flag before it is dropped when there is none) are filled
    in; a command without ``{source}`` gets the source file as its last argument."""

    def check(source_path: Path, state_path: Path | None) -> dict[str, Any]:
        out_path = source_path.with_suffix(".compiled.js")
        argv: list[str] = []
        for part in command:
            if part == "{state}" and state_path is None:
                if argv and argv[-1].startswith("--"):
                    argv.pop()
                continue
            argv.append(part.replace("{source}", str(source_path)).replace("{out}", str(out_path))
                        .replace("{state}", str(state_path)))
        if not any("{source}" in part for part in command):
            argv.append(str(source_path))
        started = perf_counter()
        try:
            completed = subprocess.run(argv, capture_output=True, text=True, timeout=timeout_seconds, check=False)
        except subprocess.TimeoutExpired:
            return {"status": "error", "error": f"checker timed out after {timeout_seconds:.0f} s", "elapsed_ms": round((perf_counter() - started) * 1_000)}
        elapsed_ms = round((perf_counter() - started) * 1_000)
        status = CHECK_EXIT_STATUS.get(completed.returncode)
        stderr = completed.stderr.strip()[-2_000:]
        try:
            payload = json.loads(completed.stdout) if completed.stdout.strip() else None
        except json.JSONDecodeError:
            payload = None
        # A verdict needs both the exit code and the printed result. A checker that crashed
        # (a missing build, an uncaught exception) also exits 1, and that is not the
        # program's fault: it must not count as invalid nor buy a repair.
        failure: str | None = None
        if status is None:
            failure = f"checker exit {completed.returncode}"
        elif not isinstance(payload, dict) or "status" not in payload:
            failure = f"checker exit {completed.returncode} printed no result with a status"
        elif payload["status"] != status:
            failure = f"checker said {payload['status']!r} but exited {completed.returncode}"
        if failure is not None or not isinstance(payload, dict):
            return {"status": "error", "error": failure, "stderr": stderr, "elapsed_ms": elapsed_ms}
        if "compiled" not in payload and out_path.is_file():
            payload["compiled"] = out_path.read_text(encoding="utf-8")
        return {**payload, "status": status, "elapsed_ms": elapsed_ms}

    return check


def no_checker(source_path: Path, state_path: Path | None) -> dict[str, Any]:
    return {"status": "not_checked"}


# --- One run -------------------------------------------------------------------------


def write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _attempt(
    client: BudgetedClient,
    guide: str,
    prompt: str,
    *,
    kind: str,
    directory: Path,
    checker: Checker,
    extra: dict[str, Any],
    state_path: Path | None = None,
) -> dict[str, Any]:
    """One call and its check, written under ``directory/<kind>.*``."""
    generation = client.generate(guide, prompt, kind=kind, extra=extra)
    directory.mkdir(parents=True, exist_ok=True)
    (directory / f"{kind}.prompt.txt").write_text(prompt, encoding="utf-8")
    (directory / f"{kind}.raw.txt").write_text(generation.text, encoding="utf-8")
    source = extract_source(generation.text) if generation.error is None else None
    check: dict[str, Any]
    if generation.error is not None:
        check = {"status": "call_failed", "error": generation.error}
    elif source is None:
        check = {"status": "no_program"}
    else:
        source_path = directory / f"{kind}.jsx"
        source_path.write_text(source + "\n", encoding="utf-8")
        check = checker(source_path, state_path)
        compiled = check.pop("compiled", None)
        if isinstance(compiled, str):
            (directory / f"{kind}.compiled.js").write_text(compiled, encoding="utf-8")
            check["compiled_file"] = f"{kind}.compiled.js"
    write_json(directory / f"{kind}.check.json", check)
    idioms = scan_idioms(source) if source else []
    usage = generation.usage or {}
    return {
        "kind": kind,
        "status": check["status"],
        "diagnostics": check.get("diagnostics", []),
        "smoke": check.get("smoke"),
        "unsupported": check.get("unsupported"),
        "source": source,
        "source_chars": len(source) if source else 0,
        "idioms": idioms,
        "idiom_counts": idiom_counts(idioms),
        "unsupported_idioms": sum(1 for item in idioms if item["severity"] == "unsupported"),
        "input_tokens": usage.get("input_tokens"),
        "output_tokens": usage.get("output_tokens"),
        "reasoning_tokens": usage.get("reasoning_tokens"),
        "usd": generation.usd,
        "elapsed_ms": generation.elapsed_ms,
        "first_text_ms": generation.first_text_ms,
        "timeline": generation.timeline,
        "truncated": generation.truncated,
        "error": generation.error,
    }


def run_cell(
    client: BudgetedClient,
    guide: str,
    scenario: dict[str, Any],
    *,
    directory: Path,
    checker: Checker,
    repair: bool,
    extra: dict[str, Any],
    first_kind: str = "generate",
    first_prompt: str | None = None,
) -> dict[str, Any]:
    """Generate (or change) one program, then repair it once if the check said invalid."""
    prompt = first_prompt if first_prompt is not None else user_prompt(scenario)
    meta = host_meta(scenario)
    state_path: Path | None = None
    if meta is not None:
        write_json(directory / "host-meta.json", meta)
        state_path = directory / "host-state.json"
        write_json(state_path, meta["state"])
    attempts = [_attempt(client, guide, prompt, kind=first_kind, directory=directory, checker=checker, extra=extra,
                         state_path=state_path)]
    first = attempts[0]
    # Only a program the checker judged invalid is repaired; "error" means the checker
    # itself failed, and a repair cannot answer that.
    budget_stopped: str | None = None
    if repair and first["status"] == "invalid" and first["source"]:
        try:
            attempts.append(
                _attempt(
                    client, guide, repair_prompt(scenario, first["source"], first["diagnostics"]),
                    kind=f"{first_kind}-repair", directory=directory, checker=checker, extra=extra,
                    state_path=state_path,
                )
            )
        except BudgetExceeded as error:
            # The first call is already paid for: keep its result, and say the repair was refused.
            budget_stopped = str(error)
    final = attempts[-1]
    outcome = {
        **extra,
        "repair_refused": budget_stopped,
        "scenario": scenario["id"],
        "first_status": first["status"],
        "final_status": final["status"],
        "repaired": len(attempts) > 1,
        "final_source_file": f"{final['kind']}.jsx" if final["source"] else None,
        "final_compiled_file": f"{final['kind']}.compiled.js" if (directory / f"{final['kind']}.compiled.js").is_file() else None,
        "host_meta_file": "host-meta.json" if meta is not None else None,
        "usd": sum(item["usd"] for item in attempts),
        "output_tokens": sum(item["output_tokens"] or 0 for item in attempts),
        "attempts": [{key: value for key, value in item.items() if key not in ("source", "timeline")} for item in attempts],
    }
    write_json(directory / f"{first_kind}.timeline.json", first["timeline"])
    write_json(directory / f"{first_kind}.outcome.json", outcome)
    outcome["_final_source"] = final["source"]
    return outcome


# --- Summary -------------------------------------------------------------------------


def _median(values: Sequence[float]) -> float | None:
    return round(statistics.median(values), 1) if values else None


def _rate(count: int, total: int) -> float | None:
    return round(count / total, 3) if total else None


def summarize(outcomes: Sequence[dict[str, Any]]) -> dict[str, Any]:
    """Pass rates, tokens, time and cost per model, per model and scenario, and overall."""

    def block(items: Sequence[dict[str, Any]]) -> dict[str, Any]:
        generated = [item for item in items if item["round"] == "generate"]
        changed = [item for item in items if item["round"] == "change"]
        firsts = [item["attempts"][0] for item in generated]
        return {
            "runs": len(generated),
            "first_try_ok": _rate(sum(1 for item in generated if item["first_status"] == "ok"), len(generated)),
            "ok_after_repair": _rate(sum(1 for item in generated if item["final_status"] == "ok"), len(generated)),
            "no_program": sum(1 for item in generated if item["first_status"] == "no_program"),
            "call_failed": sum(1 for item in generated if item["first_status"] == "call_failed"),
            # The checker failed (crashed, printed no verdict): not the program's fault.
            "checker_error": sum(1 for item in items if any(a["status"] == "error" for a in item["attempts"])),
            "repair_refused": sum(1 for item in items if item.get("repair_refused")),
            "unsupported_idiom_runs": sum(1 for attempt in firsts if attempt["unsupported_idioms"]),
            "median_output_tokens": _median([a["output_tokens"] for a in firsts if a["output_tokens"] is not None]),
            "median_elapsed_ms": _median([a["elapsed_ms"] for a in firsts]),
            "median_first_text_ms": _median([a["first_text_ms"] for a in firsts if a["first_text_ms"] is not None]),
            "median_first_render_ms": _median([
                a["smoke"]["firstRenderMs"] for a in firsts
                if isinstance(a.get("smoke"), dict) and isinstance(a["smoke"].get("firstRenderMs"), (int, float))
            ]),
            "change_runs": len(changed),
            "change_ok": _rate(sum(1 for item in changed if item["final_status"] == "ok"), len(changed)),
            "median_change_similarity": _median([item["similarity"] for item in changed if item.get("similarity") is not None]),
            "median_change_output_tokens": _median([item["attempts"][0]["output_tokens"] for item in changed if item["attempts"][0]["output_tokens"] is not None]),
            "usd": round(sum(item["usd"] for item in items), 4),
        }

    models = sorted({item["model"] for item in outcomes})
    idioms: dict[str, dict[str, int]] = {}
    for item in outcomes:
        for attempt in item["attempts"]:
            counts = idioms.setdefault(item["model"], {})
            for code, count in attempt["idiom_counts"].items():
                counts[code] = counts.get(code, 0) + count
    return {
        "overall": block(outcomes),
        "models": {model: block([item for item in outcomes if item["model"] == model]) for model in models},
        "scenarios": {
            model: {
                scenario: block([item for item in outcomes if item["model"] == model and item["scenario"] == scenario])
                for scenario in sorted({item["scenario"] for item in outcomes if item["model"] == model})
            }
            for model in models
        },
        "idioms": idioms,
    }


def _cell(value: Any, *, percent: bool = False) -> str:
    if value is None:
        return "—"
    if percent:
        return f"{value * 100:.0f}%"
    return str(value)


def summary_markdown(summary: dict[str, Any], plan: dict[str, Any]) -> str:
    lines = [
        "# Aegis UI benchmark",
        "",
        f"- Run: `{plan['run_id']}`; commit `{(plan.get('code_version') or {}).get('commit', 'unknown')}`",
        f"- Guide: `{plan['guide']['path']}` (sha256 `{plan['guide']['sha256'][:12]}`{', placeholder' if plan['guide']['placeholder'] else ''})",
        f"- Checker: {plan['checker'] or 'none (not checked)'}",
    ]
    if summary.get("incomplete"):
        lines.append(f"- **Incomplete**: {summary['incomplete']}. Rates cover only the runs that finished.")
    if summary["overall"]["checker_error"]:
        lines.append(f"- **Checker errors**: {summary['overall']['checker_error']} run(s) got no verdict from the "
                     "checker (counted as not OK); see their `*.check.json`.")
    if summary["overall"]["repair_refused"]:
        lines.append(f"- **Repairs refused by the budget**: {summary['overall']['repair_refused']}.")
    lines += [
        "",
        "| Model | Runs | First try OK | OK after repair | Unsupported idioms | Median output tokens | Median time (ms) | Median first render (ms) | Change OK | Change kept | USD |",
        "|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for model, block in summary["models"].items():
        lines.append(
            f"| `{model}` | {block['runs']} | {_cell(block['first_try_ok'], percent=True)} | "
            f"{_cell(block['ok_after_repair'], percent=True)} | {block['unsupported_idiom_runs']} | "
            f"{_cell(block['median_output_tokens'])} | {_cell(block['median_elapsed_ms'])} | "
            f"{_cell(block['median_first_render_ms'])} | {_cell(block['change_ok'], percent=True)} | "
            f"{_cell(block['median_change_similarity'])} | {block['usd']:.4f} |"
        )
    for model, scenarios in summary["scenarios"].items():
        lines += ["", f"## `{model}` by scenario", "", "| Scenario | Runs | First try OK | OK after repair | Median output tokens | Median time (ms) |", "|---|---|---|---|---|---|"]
        for scenario, block in scenarios.items():
            lines.append(
                f"| {scenario} | {block['runs']} | {_cell(block['first_try_ok'], percent=True)} | "
                f"{_cell(block['ok_after_repair'], percent=True)} | {_cell(block['median_output_tokens'])} | "
                f"{_cell(block['median_elapsed_ms'])} |"
            )
    return "\n".join(lines) + "\n"


__all__ = [
    "BudgetedClient",
    "DEFAULT_CHECKER",
    "DEFAULT_GUIDE",
    "DEFAULT_OUTPUT_ROOT",
    "DEFAULT_SCENARIOS",
    "Generation",
    "PLACEHOLDER_GUIDE",
    "SharedBudget",
    "change_prompt",
    "change_similarity",
    "command_checker",
    "extract_source",
    "host_meta",
    "load_scenarios",
    "no_checker",
    "repair_prompt",
    "run_cell",
    "scan_idioms",
    "summarize",
    "summary_markdown",
    "user_prompt",
    "write_json",
]
