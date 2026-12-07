"""Markdown parser edge cases where the Rust core once differed from markdown-it, found by differential fuzzing."""

import json
from pathlib import Path
from typing import Any

import pytest

from littlepress_generation.answer.streaming import compile_partial

CASES = json.loads((Path(__file__).parent / "fixtures/answer/parser-parity.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["id"])
def test_parser_parity(case: dict[str, Any]) -> None:
    for key, expected in case["expected"].items():
        format, frame = key.split("/")
        compiled = compile_partial(case["source"], final=frame == "final", format=format)
        assert {"top": list(compiled.top), "components": compiled.components} == expected, key
