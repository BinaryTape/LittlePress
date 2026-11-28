"""Every saved result only uses components the Foundation catalog can render."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Iterator

import pytest

from littlepress_foundation.catalog import catalog_component_names


PRESETS = Path(__file__).resolve().parents[2] / "web/public/presets"


def components(value: Any) -> Iterator[str]:
    if isinstance(value, dict):
        name = value.get("component")
        if isinstance(name, str):
            yield name
        for child in value.values():
            yield from components(child)
    elif isinstance(value, list):
        for child in value:
            yield from components(child)


@pytest.mark.parametrize("surface", ["chat-widget", "report"])
def test_saved_results_use_only_promised_components(surface: str) -> None:
    catalog = json.loads((PRESETS / surface / "catalog.json").read_text(encoding="utf-8"))
    used = {name for entry in catalog["entries"] for name in components(entry.get("artifact", entry.get("result")))}
    renderable = set(catalog_component_names())
    assert used, f"no {surface} preset carries a compiled surface"
    assert used <= renderable, sorted(used - renderable)
