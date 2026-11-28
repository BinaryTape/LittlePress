"""Shared Answer span cases for Markdown emphasis next to CJK punctuation."""

import json
from pathlib import Path
from typing import Any

import pytest

from littlepress_foundation.contracts.generation import AnswerFormat
from littlepress_generation.answer.streaming import compile_partial

CASES = json.loads(
    (Path(__file__).parent / "fixtures/answer/cjk-emphasis.json").read_text(encoding="utf-8")
)


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["id"])
@pytest.mark.parametrize("final", [False, True], ids=["streaming", "finished"])
@pytest.mark.parametrize("format", ["markdown", "lp-mdx"])
def test_answer_emphasis(case: dict[str, Any], final: bool, format: AnswerFormat) -> None:
    compiled = compile_partial(case["source"], final=final, format=format)
    assert compiled.components["b1"]["content"] == case["spans"]
