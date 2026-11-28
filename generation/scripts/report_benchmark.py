"""The pieces of the Flow Report benchmark: case conversion, the spending ledger, the scorer.

``run-report-benchmark.py`` is the command line around these. They live in their own
module so the tests can load them without running anything.

- ``case_to_request`` turns one benchmark case (a question plus mock query results) into
  a ``ReportRequest``, the way a Host passes its tools' results on: unchanged, in
  ``data``. It reads only the case file. The answer key lives in another file and never
  reaches the model.
- ``Ledger`` counts every provider call, repairs included, across invocations, in one
  JSON file. ``LedgerClient`` wraps the real provider client and refuses a call that
  would take the total past ``max_calls`` or, at its worst-case price, past ``max_usd``.
- ``score_report`` compares a finished report with the key values in the case's answer
  key. It is conservative: it only says a key value is shown when the report's ``reads``
  say a component reads it from the place in the request the answer key names, and it
  marks a value that appears only in a sentence for a person to review. The answer key's traps (``mustNotSay``) and the
  index's expected sections are not scored: in the 2026-09-25 benchmark the trap check
  never hit and left most traps to a person, and section coverage always did.

Nothing here reads ``.env``. Provider keys reach a paid run only through
``InferenceSettings`` inside Generation Core, and a paid run needs ``--yes-spend``.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
import fcntl
import json
import os
from pathlib import Path
import re
import statistics
from time import perf_counter
from typing import Any, Protocol

from littlepress_generation.pricing import estimate_cost_usd, model_price
from littlepress_generation.providers.model_client import ProviderTextResult
from littlepress_generation.report.models import ReportRequest
from littlepress_generation.report.numbers import (
    body_texts,
    number_tokens,
    token_matches,
)

CORE_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = CORE_ROOT.parent
# The benchmark cases are kept outside this repository; point at them with this variable
# or with ``--cases-dir``.
CASES_DIR_ENV = "LITTLEPRESS_REPORT_BENCHMARK_CASES"
DEFAULT_CASES_DIR: Path | None = Path(os.environ[CASES_DIR_ENV]) if os.environ.get(CASES_DIR_ENV) else None
DEFAULT_OUTPUT_ROOT = REPO_ROOT / "build/report-benchmark"
LEDGER_VERSION = 1
# An answer-key path: ``<table>.rows[id=<row id>].<column>``.
_CHECK_PATH = re.compile(r"^(\w+)\.rows\[id=([^\]]+)\]\.(\w+)$")
# What a case says about its data, as (key in the case, key in ``data``), in the order
# ``data`` lists them.
_CASE_DATA = (
    ("asOf", "as_of"),
    ("timezone", "timezone"),
    ("currency", "currency"),
    ("unitNote", "unit_note"),
    ("periods", "periods"),
    ("metricDefinitions", "definitions"),
    ("readingRules", "reading_rules"),
    ("unknowns", "unknowns"),
    ("disclosure", "disclosure"),
)


# --- Case conversion -------------------------------------------------------------------


def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-") or "source"


def case_to_request(case: dict[str, Any], *, locale: str = "zh-CN") -> dict[str, Any]:
    """One benchmark case as a ReportRequest payload: the question and the case's own data.

    Only the case file is read. ``data`` is what the Host's tools would hand over, passed
    on unchanged as a Host passes on its tool results: the data's as-of time, timezone,
    currency and unit note, the periods, the metric definitions, the reading rules, the
    unknowns, the disclosure, and every table with its description, how each derived column
    was worked out (the case's own entries: field, formula, decimals, refs), and its rows
    exactly as the case has them. The Host (here the
    case author) computed the derived fields, as a Host's own queries would, and the
    formulas say how. Because rows are not reshaped, the answer key's
    ``<table>.rows[id=X].<column>`` is the pointer
    ``/data/tables/<table>/rows/<index of row X>/<column>`` in the request. Keys the case
    does not carry are left out, never sent as null.

    The reader and the reading moment become ``instructions``. The mock data is one source
    with ``mock: true``; background sources supply no number, say so in their label and
    have ``mock: false``.
    """
    data: dict[str, Any] = {name: case[key] for key, name in _CASE_DATA if key in case}
    tables: dict[str, Any] = {}
    for name, table in case["syntheticData"]["tables"].items():
        entry: dict[str, Any] = {}
        if "description" in table:
            entry["description"] = table["description"]
        if "derived" in table:
            # As the case writes them: a formula may name a value only its refs explain.
            entry["derived"] = table["derived"]
        entry["rows"] = table["rows"]
        tables[name] = entry
    data["tables"] = tables
    reading: list[str] = []
    if case.get("reader"):
        reading.append(f"Reader: {case['reader']}")
    if case.get("readingMoment"):
        reading.append(f"Reading context: {case['readingMoment']}")
    sources = [
        {
            "id": "mock-benchmark-data",
            "label": f"Mock data: {case.get('title', case['id'])}"[:200],
            "mock": True,
        }
    ]
    for source in case.get("sources") or []:
        sources.append(
            {
                "id": _slug(str(source.get("id", "source"))),
                "label": f"Public background source (does not supply report numbers): {source.get('url', source.get('id'))}"[:200],
                "mock": False,
            }
        )
    payload: dict[str, Any] = {"question": case["question"], "locale": locale}
    if reading:
        payload["instructions"] = "; ".join(reading) + "."
    payload["sources"] = sources
    payload["data"] = data
    return payload


def load_cases(cases_dir: Path) -> dict[str, dict[str, Any]]:
    """Every case file listed in ``index.json``, by id. Reads no answer key."""
    index = json.loads((cases_dir / "index.json").read_text(encoding="utf-8"))
    return {
        str(entry["id"]): json.loads((cases_dir / entry["file"]).read_text(encoding="utf-8"))
        for entry in index
    }


def load_answer_keys(cases_dir: Path) -> dict[str, dict[str, Any]]:
    """The answer key, for scoring only."""
    return {
        str(entry["id"]): dict(entry)
        for entry in json.loads((cases_dir / "answer-key.json").read_text(encoding="utf-8"))
    }


# --- Ledger and the budget guard ---------------------------------------------------------


class BudgetExceeded(RuntimeError):
    """A call would take the ledger past --max-calls or --max-usd; it was not made."""


@dataclass
class Ledger:
    """Every provider call ever made by this harness from this checkout, with its cost.

    The file is rewritten after every call, so a crash never loses a paid call. A call
    that raised is charged its worst-case price, because the provider may have billed it.
    """

    path: Path
    calls: int = 0
    usd: float = 0.0
    entries: list[dict[str, Any]] = field(default_factory=list)

    @classmethod
    def load(cls, path: Path) -> "Ledger":
        if not path.is_file():
            return cls(path=path)
        payload = json.loads(path.read_text(encoding="utf-8"))
        if payload.get("version") != LEDGER_VERSION:
            raise ValueError(f"{path}: unknown ledger version {payload.get('version')!r}.")
        return cls(
            path=path,
            calls=int(payload["calls"]),
            usd=float(payload["usd"]),
            entries=list(payload["entries"]),
        )

    def refuse_reason(self, reserve_usd: float, *, max_calls: int, max_usd: float) -> str | None:
        if self.calls + 1 > max_calls:
            return (
                f"the ledger already has {self.calls} calls and --max-calls is {max_calls}"
            )
        if self.usd + reserve_usd > max_usd:
            return (
                f"the ledger has spent ${self.usd:.4f}; this call could cost up to "
                f"${reserve_usd:.4f}, past --max-usd ${max_usd:.2f}"
            )
        return None

    def record(self, entry: dict[str, Any]) -> None:
        self.calls += 1
        self.usd += float(entry["usd"])
        self.entries.append(entry)
        self.save()

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.path.with_suffix(".tmp")
        temporary.write_text(
            json.dumps(
                {"version": LEDGER_VERSION, "calls": self.calls, "usd": self.usd, "entries": self.entries},
                ensure_ascii=False,
                indent=2,
            )
            + "\n",
            encoding="utf-8",
        )
        temporary.replace(self.path)


@contextmanager
def ledger_lock(path: Path) -> Iterator[None]:
    """Hold the ledger for one whole invocation, so two runs cannot both spend the budget."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path.with_suffix(".lock"), "w", encoding="utf-8") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise BudgetExceeded(
                f"Another benchmark run is using {path}; wait for it to finish."
            ) from error
        try:
            yield
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)


def worst_case_usd(model: str, developer_prompt: str, user_prompt: str, max_output_tokens: int) -> float:
    """An upper bound for one call: one token per prompt character, every output token used.

    One token per character over-counts English (about four characters a token) and is
    close for Chinese, so the bound errs high. A model with no published price raises
    ``BudgetExceeded``, because then no bound can be given.
    """
    if model_price(model) is None:
        raise BudgetExceeded(
            f"model {model!r} has no price in generation-core pricing.py, so its cost cannot be "
            "bounded; add its published price before a paid run."
        )
    prompt_tokens = len(developer_prompt) + len(user_prompt)
    # Price the prompt at the higher of the plain and the cache-write rate: a provider may
    # bill the whole prompt as a cache write.
    return max(
        estimate_cost_usd(model, input_tokens=prompt_tokens, output_tokens=max_output_tokens),
        estimate_cost_usd(
            model,
            input_tokens=prompt_tokens,
            output_tokens=max_output_tokens,
            cache_write_input_tokens=prompt_tokens,
        ),
    )


class TextClient(Protocol):
    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult: ...


@dataclass
class LedgerClient:
    """Wraps a provider client: checks the budget before a call and records it after."""

    inner: TextClient
    ledger: Ledger
    model: str
    max_calls: int
    max_usd: float
    max_output_tokens: int
    context: dict[str, Any]
    log: list[dict[str, Any]] = field(default_factory=list)

    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
        reserve = worst_case_usd(self.model, developer_prompt, user_prompt, self.max_output_tokens)
        reason = self.ledger.refuse_reason(reserve, max_calls=self.max_calls, max_usd=self.max_usd)
        if reason is not None:
            raise BudgetExceeded(f"Refused a call: {reason}.")
        kind = "repair" if any(item["kind"] == "first" for item in self.log) else "first"
        started = perf_counter()
        entry: dict[str, Any] = {
            **self.context,
            "kind": kind,
            "at": datetime.now(UTC).isoformat(),
            "reserved_usd": reserve,
        }
        try:
            result = self.inner.generate_text(developer_prompt, user_prompt)
        except BaseException as error:  # Ctrl-C included: the call may already be billed
            entry.update(
                usd=reserve,
                elapsed_ms=round((perf_counter() - started) * 1_000),
                error=f"{type(error).__name__}: {error}"[:2_000],
            )
            self.ledger.record(entry)
            self.log.append({**entry, "raw_text": None, "usage": None})
            raise
        usage = result.run.usage
        if usage.input_tokens == 0 and usage.output_tokens == 0:
            # The provider reported no usage; the call was still billed, so charge the bound.
            usd = reserve
        else:
            usd = usage.estimated_cost_usd or estimate_cost_usd(
                self.model,
                input_tokens=usage.input_tokens,
                output_tokens=usage.output_tokens,
                cached_input_tokens=usage.cached_input_tokens,
                cache_write_input_tokens=usage.cache_write_input_tokens,
            )
        entry.update(usd=usd, elapsed_ms=round((perf_counter() - started) * 1_000), error=None)
        self.ledger.record(entry)
        self.log.append({**entry, "raw_text": result.text, "usage": usage.model_dump(mode="json")})
        return result


# --- Scorer -----------------------------------------------------------------------------


def answer_key_pointer(request_payload: dict[str, Any], path: str) -> str | None:
    """Where an answer-key path is in the request's ``data``, as a JSON Pointer into it.

    ``companies.rows[id=lumen].revenueGrowthPct`` is
    ``/tables/companies/rows/<index of the row whose id is lumen>/revenueGrowthPct``,
    the form a report's ``reads`` use. None when the path is not in that form or the
    request has no such table or row.
    """
    match = _CHECK_PATH.match(path)
    if match is None:
        return None
    table, row_id, column = match.groups()
    try:
        rows = request_payload["data"]["tables"][table]["rows"]
    except (KeyError, TypeError):
        return None
    if not isinstance(rows, list):
        return None
    for index, row in enumerate(rows):
        if isinstance(row, dict) and str(row.get("id")) == row_id:
            # Table and column names are word characters, so no "~" or "/" needs escaping.
            return f"/tables/{table}/rows/{index}/{column}"
    return None


def shown_cells(output: dict[str, Any]) -> dict[str, list[str]]:
    """Every place in the request the body shows as it is, with the components showing it.

    Read from the result's ``reads``: each pointer into the request's data, such as
    ``/tables/companies/rows/0/revenueGrowthPct``, maps to where the output's data holds
    what the body shows, such as ``["/views/s2_1/rows/0/cells/1/value"]``. A value LittlePress worked out
    (``calculations``) is not here: it is neither of the two values it was worked out from.
    A chart leaves out a row that lacks a value in any series it draws, so it reads nothing
    from that row.
    """
    shown: dict[str, list[str]] = {}
    for read in output.get("reads") or []:
        shown.setdefault(str(read["path"]), []).append(str(read["shown_at"]))
    return shown


def score_report(
    output: dict[str, Any],
    request_payload: dict[str, Any],
    key: dict[str, Any] | None,
) -> dict[str, Any]:
    """Compare one report result (a ReportOutput, as JSON) with the answer key.

    A key value is ``shown`` when a component reads it from the place in the request the
    answer key names (``where`` lists those components), ``in_text_only`` when a number
    equal to it appears only in the title or the body's text, ``not_shown`` otherwise, and
    ``unknown_path`` when the answer-key path names no row of a table in the request.
    """
    ReportRequest.model_validate(request_payload)
    if key is None:
        return {"key_values": []}
    document = output["document"]
    texts = [document["title"], *body_texts(document["body"]["messages"])]
    tokens = [token for text in texts for token in number_tokens(text)]
    shown = shown_cells(output)
    checks = []
    for check in key.get("checks", []):
        entry: dict[str, Any] = {"path": check["path"], "expected": check["value"]}
        pointer = answer_key_pointer(request_payload, check["path"])
        if pointer is None:
            entry.update(status="unknown_path", needs_review=True)
        elif pointer in shown:
            # The component copies the value from that place in code, so what it shows is
            # the Host's value. Whether its label names it correctly, and whether
            # format="percent" suits it, are not checked.
            entry.update(status="shown", where=shown[pointer], correct=True, needs_review=False)
        elif check["value"] is not None and any(
            token_matches(token, check["value"]) for token in tokens
        ):
            entry.update(status="in_text_only", correct=None, needs_review=True)
        else:
            entry.update(status="not_shown", correct=None, needs_review=False)
        checks.append(entry)
    return {"key_values": checks}


def summarize(runs: Iterable[dict[str, Any]]) -> dict[str, Any]:
    """Per model: outcomes, repairs, calls, cost, time and the scorer's counts.

    A run ends ``ok`` (a report), ``stopped_by_budget`` or ``failed``.
    """
    by_model: dict[str, dict[str, Any]] = {}
    for run in runs:
        slot = by_model.setdefault(
            run["model"],
            {
                "runs": 0,
                "ok": 0,
                "failed": 0,
                "stopped_by_budget": 0,
                "repairs": 0,
                "calls": 0,
                "usd": 0.0,
                "total_ms": [],
                "key_values": 0,
                "key_shown": 0,
                "key_to_review": 0,
                "key_not_shown": 0,
            },
        )
        slot["runs"] += 1
        slot["calls"] += len(run.get("calls", []))
        slot["usd"] += sum(float(call.get("usd") or 0) for call in run.get("calls", []))
        status = run["status"]
        slot[status if status in ("ok", "stopped_by_budget") else "failed"] += 1
        slot["repairs"] += int(run.get("repair_count") or 0)
        if run.get("total_ms") is not None:
            slot["total_ms"].append(int(run["total_ms"]))
        score = run.get("score")
        if score:
            for check in score["key_values"]:
                slot["key_values"] += 1
                slot[
                    {"shown": "key_shown", "not_shown": "key_not_shown"}.get(
                        check["status"], "key_to_review"
                    )
                ] += 1
    for slot in by_model.values():
        times = slot.pop("total_ms")
        slot["median_ms"] = round(statistics.median(times)) if times else None
        slot["usd"] = round(slot["usd"], 6)
    return by_model


def summary_markdown(summary: dict[str, Any]) -> str:
    header = (
        "| model | runs | ok | failed | budget stop | repairs | calls | USD | "
        "median ms | key values shown | to review | not shown |"
    )
    lines = [header, "|" + " --- |" * 12]
    for model, slot in sorted(summary.items()):
        lines.append(
            f"| {model} | {slot['runs']} | {slot['ok']} | "
            f"{slot['failed']} | {slot['stopped_by_budget']} | {slot['repairs']} | "
            f"{slot['calls']} | {slot['usd']:.4f} | "
            f"{slot['median_ms'] if slot['median_ms'] is not None else '-'} | "
            f"{slot['key_shown']}/{slot['key_values']} | {slot['key_to_review']} | "
            f"{slot['key_not_shown']} |"
        )
    lines += [
        "",
        "Key values shown means a component reads the value from the place in the request the answer key "
        "names, so it is the Host's number; whether its label names it correctly, and whether "
        "a percent format suits it, are not checked. To review means a number equal to the value "
        "appears only in a sentence (what the sentence says about it is not checked) or the "
        "answer-key path was not found in the request; a person checks those. Traps and section "
        "coverage are not scored.",
    ]
    return "\n".join(lines) + "\n"


def write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


ClientFactory = Callable[[Any], TextClient]


__all__ = [
    "BudgetExceeded",
    "ClientFactory",
    "DEFAULT_CASES_DIR",
    "DEFAULT_OUTPUT_ROOT",
    "Ledger",
    "LedgerClient",
    "REPO_ROOT",
    "answer_key_pointer",
    "case_to_request",
    "ledger_lock",
    "load_answer_keys",
    "load_cases",
    "score_report",
    "shown_cells",
    "summarize",
    "summary_markdown",
    "worst_case_usd",
    "write_json",
]
