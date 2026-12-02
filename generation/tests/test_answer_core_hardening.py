"""The Rust core's error surface: a host callback exception reaches the caller."""

from __future__ import annotations

import pytest

from littlepress_generation.answer.compiler import compile_answer
from littlepress_generation.answer.scripts import ScriptCheck, ScriptChecker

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
