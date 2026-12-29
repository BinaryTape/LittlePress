"""The recorder of the TypeScript face's goldens (``scripts/export_answer_parity.py``)."""

from __future__ import annotations

import importlib.metadata
import json

import export_answer_parity as recorder


def test_lone_surrogates_are_written_as_json_escapes() -> None:
    record = {"text": "half \ud83d of 😀, 中文 and a written \\ud83d"}

    body = recorder._render("compile_markdown", record, {"ok": {}})

    assert b"half \\ud83d of \xf0\x9f\x98\x80" in body
    assert json.loads(body.decode("utf-8"))["input"] == record


def test_an_emoji_split_in_two_is_recorded_as_the_emoji() -> None:
    split = {"text": "x \ud83d" + "\ude00 y"}
    whole = {"text": "x 😀 y"}

    assert recorder._render("compile_markdown", split, {}) == recorder._render("compile_markdown", whole, {})
    assert recorder._hash("compile_markdown", split) == recorder._hash("compile_markdown", whole)


def test_committed_goldens_keep_their_names() -> None:
    goldens = list(recorder.PARITY_DIR.glob("*/*.json"))

    assert len(goldens) > 500
    for path in goldens:
        case = json.loads(path.read_text(encoding="utf-8"))
        assert recorder._hash(case["entry"], case["input"]) == path.stem
        assert recorder._render(case["entry"], case["input"], case["expected"]) == path.read_bytes()


def test_the_manifest_names_installed_packages() -> None:
    assert all(importlib.metadata.version(name) for name in recorder.PACKAGES)
