"""The Rust core's error surface: callback exceptions propagate, bad data is a compile error,
and `AnswerStream` options follow reassignment."""

from __future__ import annotations

from decimal import Decimal

import pytest

from littlepress_contracts.contracts import AnswerAction
from littlepress_generation.answer.checks import AnswerCompileError
from littlepress_generation.answer.compiler import compile_answer
from littlepress_generation.answer.scripts import ScriptCheck, ScriptChecker
from littlepress_generation.answer.streaming import AnswerStream, compile_partial

CATALOG = "https://littlepress.ai/catalogs/base"
BLOCK = '<script-block fallback="A button.">\nfunction App() { return <Button>x</Button>; }\n</script-block>'


class Exploding(ScriptChecker):
    """A checker whose process layer fails: the exception must reach the caller."""

    def __init__(self) -> None:
        super().__init__([])

    def _run(self, program: str) -> ScriptCheck:
        raise OSError("checker host went away")


def test_script_checker_exception_is_not_swallowed_by_the_core() -> None:
    with pytest.raises(OSError, match="checker host went away"):
        compile_answer(BLOCK, surface_id="ans", catalog_id=CATALOG, format="lp-mdx", scripts=Exploding())


def test_non_json_data_is_a_compile_error() -> None:
    with pytest.raises(AnswerCompileError, match="not JSON-serializable"):
        compile_partial("hi", final=True, format="lp-mdx", data={"x": Decimal("1.5")})


def test_answer_stream_uses_reassigned_actions() -> None:
    stream = AnswerStream("ans", CATALOG, min_interval=0, format="lp-mdx")
    stream.feed("Intro\n\n")
    stream.actions = [
        AnswerAction.model_validate(
            {
                "name": "go",
                "risk": "low",
                "loading_behavior": "component",
                "invokes_model": False,
                "payload_schema": {"type": "object", "additionalProperties": False, "properties": {}},
            }
        )
    ]
    frames = stream.feed('<button action="go" payload="{}">Go</button>')
    assert any(c["component"] == "LPButton_Default" for frame in frames
               for c in frame.get("updateComponents", {}).get("components", []))
