"""Record the answer compiler's parity corpus for its TypeScript face.

The Python and TypeScript faces of the LP-MDX answer compiler wrap the same Rust core
(``generation/answer-core/``). The TypeScript face (``generation/answer/``) is checked against
goldens recorded from the Python face, so the two cannot drift apart. This script runs the
Python answer tests (``tests/test_answer_*.py``) with the six entry points wrapped, keeps the
input of every call a test makes directly (calls one entry point makes into another are not
recorded), then recomputes each output outside the tests, so a test's monkeypatching never
reaches a golden. It writes ``answer/test/parity/<entry>/<hash>.json`` (each
``{entry, input, expected}``) and ``manifest.json``.

Run it from the repository root after a deliberate change in what the compiler puts out::

    uv run --directory generation python scripts/export_answer_parity.py

To compare the two faces on every recorded call without touching the committed goldens, write the
whole corpus elsewhere and point the TypeScript parity suite at it::

    uv run --directory generation python scripts/export_answer_parity.py --full --out "$PWD/tmp/answer-parity"
    LITTLEPRESS_PARITY_DIR="$PWD/tmp/answer-parity" corepack pnpm --dir generation/answer test

The output is deterministic: running it twice writes identical files.
"""

from __future__ import annotations

import argparse
import base64
import copy
from collections.abc import Callable
from dataclasses import dataclass
import functools
import hashlib
import importlib.metadata
import inspect
import json
from pathlib import Path
import re
import shutil
import sys
import threading
from typing import Any

import pytest
from pydantic import BaseModel

from littlepress_contracts.contracts.generation import (
    AnswerAction,
    AnswerCompileRequest,
    AnswerEntity,
    AnswerSource,
)
from littlepress_generation.answer import artifact, checks, compiler, guide, markdown, mdx, streaming

GENERATION_DIR = Path(__file__).resolve().parents[1]
PARITY_DIR = GENERATION_DIR / "answer" / "test" / "parity"
TEST_GLOB = "tests/test_answer_*.py"
#: The whole corpus stays under this many bytes; streaming prefixes alone under the next.
MAX_CORPUS_BYTES = 3_000_000
PARTIAL_BUDGET_BYTES = 1_200_000
PARTIAL = "compile_partial"
NOTES = (
    "Goldens recorded from the Python face of the answer compiler "
    "(generation/src/littlepress_generation/answer) by generation/scripts/export_answer_parity.py, "
    "which runs the Python answer tests and keeps the inputs of their calls; python_packages lists "
    "what it ran on. The TypeScript face must give the same output. Record them again after a "
    "deliberate change in output. Code-block tokens are pygments' and are not compared."
)
#: The packages a recorded output depends on: the Rust core and the code highlighter.
PACKAGES = ("littlepress-answer-core", "pygments")
_LONE_SURROGATE = re.compile(r"[\ud800-\udfff]")

_ORIGINALS: dict[str, Callable[..., Any]] = {
    "compile_markdown": markdown.compile_markdown,
    "compile_lpmdx": mdx.compile_lpmdx,
    "compile_partial": streaming.compile_partial,
    "compile_answer": compiler.compile_answer,
    "compile_answer_artifact": artifact.compile_answer_artifact,
    "authoring_guide": guide.authoring_guide,
}
_EXTRAS = ("sources", "entities", "exports")


class _Skip(Exception):
    """A call the corpus cannot hold: a custom checker or typesetter, or input that is not JSON."""


def _json(value: Any) -> Any:
    try:
        return json.loads(json.dumps(value, ensure_ascii=False, allow_nan=False))
    except (TypeError, ValueError) as exc:
        raise _Skip from exc


def _dump(items: Any) -> Any:
    if items is None:
        return None
    return _json([item.model_dump(mode="json") if isinstance(item, BaseModel) else item for item in items])


def _with_extras(record: dict[str, Any], args: dict[str, Any]) -> dict[str, Any]:
    """Add ``sources``, ``entities`` and ``exports`` only when given, so older inputs keep their hash."""

    for name in _EXTRAS:
        if args.get(name):
            record[name] = _dump(args[name])
    return record


def _no_custom(args: dict[str, Any], *names: str) -> None:
    for name in names:
        if args.get(name) is not None:
            raise _Skip


def _input(entry: str, args: dict[str, Any]) -> dict[str, Any]:
    if entry == "authoring_guide":
        return {}
    if entry == "compile_markdown":
        return {"text": args["text"]}
    if entry == "compile_answer_artifact":
        _no_custom(args, "scripts", "typesetter")
        request = args["request"].model_dump(mode="json")
        for name in _EXTRAS:
            if request.get(name) is None:
                request.pop(name, None)
        recorded: dict[str, Any] = _json(request)
        return recorded
    _no_custom(args, "scripts", "typesetter")
    if entry == "compile_lpmdx":
        if args["open_tail"] is not inspect.signature(mdx.compile_lpmdx).parameters["open_tail"].default:
            raise _Skip
        return _with_extras({"text": args["text"], "final": args["final"], "actions": _dump(args["actions"]),
                             "data": _json(args["data"])}, args)
    if entry == PARTIAL:
        return _with_extras({"text": args["text"], "final": args["final"], "format": args["format"],
                             "actions": _dump(args["actions"]), "data": _json(args["data"])}, args)
    return _with_extras({"markdown": args["markdown"], "surface_id": args["surface_id"],
                         "catalog_id": args["catalog_id"], "widget_messages": _json(args["widget_messages"]),
                         "done": args["done"], "format": args["format"], "actions": _dump(args["actions"]),
                         "data": _json(args["data"])}, args)


def _models(record: dict[str, Any]) -> dict[str, Any]:
    """Keyword arguments for a recorded input, with Host records as contract models again."""

    kwargs = copy.deepcopy(record)
    if kwargs.get("actions") is not None:
        kwargs["actions"] = [AnswerAction.model_validate(item) for item in kwargs["actions"]]
    for name, model in (("sources", AnswerSource), ("entities", AnswerEntity)):
        if name in kwargs:
            kwargs[name] = [model.model_validate(item) for item in kwargs[name]]
    return kwargs


def _compiled(compiled: markdown.Compiled) -> dict[str, Any]:
    return {
        "top": list(compiled.top),
        "components": compiled.components,
        "data": compiled.data,
        "diagnostics": compiled.diagnostics,
        "open_last": compiled.open_last,
        "scripts": {key: base64.b64encode(program).decode("ascii") for key, program in compiled.scripts.items()},
        "math_overflow": compiled.math_overflow,
    }


def _call(entry: str, record: dict[str, Any]) -> Any:
    original = _ORIGINALS[entry]
    if entry == "authoring_guide":
        return {"text": original(), "sha256": guide.authoring_guide_sha256()}
    if entry == "compile_answer_artifact":
        return original(AnswerCompileRequest.model_validate(copy.deepcopy(record)))
    kwargs = _models(record)
    if entry == "compile_markdown":
        return _compiled(original(kwargs["text"]))
    if entry == "compile_lpmdx":
        return _compiled(original(kwargs.pop("text"), **kwargs))
    if entry == PARTIAL:
        return _compiled(original(kwargs.pop("text"), **kwargs))
    bundle = original(kwargs.pop("markdown"), **kwargs)
    if "scripts" in bundle:
        bundle = {**bundle, "scripts": {key: base64.b64encode(program).decode("ascii")
                                        for key, program in bundle["scripts"].items()}}
    return bundle


def _expected(entry: str, record: dict[str, Any]) -> dict[str, Any]:
    try:
        return {"ok": _json(_call(entry, record))}
    except (artifact.AnswerRequestRejected, checks.AnswerCompileError) as exc:
        return {"error": {"type": type(exc).__name__, "code": getattr(exc, "code", None),
                          "path": getattr(exc, "path", None), "message": str(exc)}}


@dataclass
class _Case:
    entry: str
    input: dict[str, Any]
    test: str


class _Recorder:
    """A pytest plugin that wraps the entry points and keeps the first call of each input."""

    def __init__(self) -> None:
        self.cases: dict[str, _Case] = {}
        self.skipped = 0
        self.test = ""
        self.active = True
        self._depth = threading.local()

    def pytest_runtest_setup(self, item: pytest.Item) -> None:
        self.test = item.nodeid

    def wrap(self, entry: str, original: Callable[..., Any]) -> Callable[..., Any]:
        signature = inspect.signature(original)

        @functools.wraps(original)
        def wrapper(*args: Any, **kwargs: Any) -> Any:
            depth = getattr(self._depth, "value", 0)
            if depth == 0 and self.active:
                bound = signature.bind(*args, **kwargs)
                bound.apply_defaults()
                try:
                    record = _input(entry, dict(bound.arguments))
                except _Skip:
                    self.skipped += 1
                else:
                    key = _hash(entry, record)
                    self.cases.setdefault(key, _Case(entry, record, self.test))
            self._depth.value = depth + 1
            try:
                return original(*args, **kwargs)
            finally:
                self._depth.value = depth

        return wrapper


def _encode(value: Any, indent: int | None = None) -> bytes:
    """``value`` as UTF-8 JSON that ``json.loads`` and ``JSON.parse`` read back as recorded.

    Some tests pass in half of a surrogate pair. UTF-8 cannot hold a lone half, so it is written as
    its ``\\udXXX`` escape; two halves side by side are the one character a JSON reader makes of them.
    """

    text = json.dumps(value, indent=indent, sort_keys=True, ensure_ascii=False)
    text = text.encode("utf-16", "surrogatepass").decode("utf-16", "surrogatepass")
    return _LONE_SURROGATE.sub(lambda match: f"\\u{ord(match[0]):04x}", text).encode()


def _hash(entry: str, record: dict[str, Any]) -> str:
    return hashlib.sha256(_encode([entry, record])).hexdigest()[:12]


def _patch(recorder: _Recorder) -> None:
    """Replace every module-level reference to an entry point inside the generation package."""

    wrappers = {id(function): recorder.wrap(entry, function) for entry, function in _ORIGINALS.items()}
    for name, module in list(sys.modules.items()):
        if module is None or not name.startswith("littlepress_generation"):
            continue
        for attribute, value in list(vars(module).items()):
            if id(value) in wrappers and value in _ORIGINALS.values():
                setattr(module, attribute, wrappers[id(value)])


def _render(entry: str, record: dict[str, Any], expected: dict[str, Any]) -> bytes:
    return _encode({"entry": entry, "input": record, "expected": expected}, indent=2) + b"\n"


def _select(files: dict[str, tuple[_Case, bytes]], *, full: bool = False) -> tuple[set[str], dict[str, int]]:
    """Keep every case within the budgets, the same ones on every run.

    Cases of the other entry points go first, smallest first. `compile_partial` cases then take
    turns by the test that recorded them, so every test is covered before any test gets a second
    case; within a test its final compiles (what the test asserts on) come before its streaming
    prefixes, each group in hash order. `full` keeps everything, for an on-demand check.
    """

    if full:
        return set(files), {entry: 0 for entry in _ORIGINALS}
    kept: set[str] = set()
    dropped = {entry: 0 for entry in _ORIGINALS}
    total = 0
    others = sorted((key for key, (case, _) in files.items() if case.entry != PARTIAL),
                    key=lambda key: (len(files[key][1]), key))
    for key in others:
        size = len(files[key][1])
        if total + size <= MAX_CORPUS_BYTES - PARTIAL_BUDGET_BYTES:
            kept.add(key)
            total += size
        else:
            dropped[files[key][0].entry] += 1
    budget = min(PARTIAL_BUDGET_BYTES, MAX_CORPUS_BYTES - total)
    queues: dict[str, list[str]] = {}
    partial = (key for key, (case, _) in files.items() if case.entry == PARTIAL)
    for key in sorted(partial, key=lambda key: (not files[key][0].input["final"], key)):
        queues.setdefault(files[key][0].test, []).append(key)
    order = [queues[test] for test in sorted(queues)]
    spent = 0
    while any(order):
        for queue in order:
            if not queue:
                continue
            key = queue.pop(0)
            size = len(files[key][1])
            if spent + size <= budget:
                kept.add(key)
                spent += size
            else:
                dropped[PARTIAL] += 1
    return kept, dropped


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Record the answer parity corpus from the Python face.")
    parser.add_argument("--out", type=Path, default=None,
                        help="write the corpus here instead of answer/test/parity (relative to the generation directory)")
    parser.add_argument("--full", action="store_true",
                        help="keep every recorded case, with no size budget (tens of MB; use with --out)")
    arguments = parser.parse_args(argv)
    out = arguments.out
    target = (GENERATION_DIR / out).resolve() if out is not None else PARITY_DIR
    recorder = _Recorder()
    _patch(recorder)
    tests = sorted(str(path) for path in GENERATION_DIR.glob(TEST_GLOB))
    status = pytest.main(["-q", "-p", "no:cacheprovider", "--rootdir", str(GENERATION_DIR), *tests],
                         plugins=[recorder])
    if status != 0:
        print("the answer tests failed; the corpus was not written", file=sys.stderr)
        return 1
    recorder.active = False
    files = {}
    for key, case in recorder.cases.items():
        files[key] = (case, _render(case.entry, case.input, _expected(case.entry, case.input)))
    kept, dropped = _select(files, full=arguments.full)
    for entry in _ORIGINALS:
        shutil.rmtree(target / entry, ignore_errors=True)
        (target / entry).mkdir(parents=True)
    counts = {entry: 0 for entry in _ORIGINALS}
    for key in sorted(kept):
        case, body = files[key]
        (target / case.entry / f"{key}.json").write_bytes(body)
        counts[case.entry] += 1
    manifest = {
        "counts": dict(sorted(counts.items())),
        "dropped_for_size": dict(sorted(dropped.items())),
        "max_corpus_bytes": None if arguments.full else MAX_CORPUS_BYTES,
        "partial_budget_bytes": None if arguments.full else PARTIAL_BUDGET_BYTES,
        "python_packages": {name: importlib.metadata.version(name) for name in PACKAGES},
        "skipped": recorder.skipped,
        "notes": NOTES,
    }
    (target / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {sum(counts.values())} cases to {target}: {counts}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
