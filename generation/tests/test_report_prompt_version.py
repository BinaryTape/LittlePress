"""Tie ``REPORT_PROMPT_VERSION`` to the wording it names.

A benchmark result records the version label and the developer prompt's SHA-256, so two
runs can be compared by prompt. The label is only useful if it changes whenever the
wording does. This pins the pair in one line: a change to the Report prompt or to the
shared component guide fails here until ``REPORT_PROMPT_VERSION`` is bumped and the line
is regenerated with ``UPDATE_PROMPT_GOLDENS=1 uv run pytest tests/test_report_prompt_version.py``.

The prompt text itself is not pinned. Whether a wording change helps is a question for the
model on the same fixed inputs before and after (design section 10.8), not for a diff.
"""

from __future__ import annotations

import os
from pathlib import Path

from littlepress_generation.report.prompts import (
    REPORT_PROMPT_VERSION,
    report_prompt_sha256,
)

PIN = Path(__file__).resolve().parent / "goldens" / "report_prompts" / "version.txt"


def test_prompt_version_names_the_current_wording() -> None:
    rendered = f"{REPORT_PROMPT_VERSION} sha256:{report_prompt_sha256()}\n"
    if os.environ.get("UPDATE_PROMPT_GOLDENS") == "1":
        PIN.write_text(rendered, encoding="utf-8")
    pinned = PIN.read_text(encoding="utf-8")
    assert rendered == pinned, (
        "the Report prompt wording changed; bump REPORT_PROMPT_VERSION and regenerate the pin "
        "(see module docstring)"
    )
    pinned_version = pinned.split(" ", 1)[0]
    assert pinned_version == REPORT_PROMPT_VERSION
