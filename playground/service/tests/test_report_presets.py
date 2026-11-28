"""Report preset baking uses the formal SDK and keeps legacy catalogs readable."""

from __future__ import annotations

import copy
import importlib.util
import json
from pathlib import Path
import sys
from types import ModuleType
from typing import Any

import pytest

from littlepress_integrations import ReportReady


def _load() -> ModuleType:
    path = Path(__file__).parents[1] / "scripts/bake_report_presets.py"
    spec = importlib.util.spec_from_file_location("bake_report_presets", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


BAKE = _load()


def test_the_committed_legacy_catalog_is_still_readable() -> None:
    assert BAKE.check() == []
    assert BAKE.check(BAKE.CATALOG.with_name("catalog.zh.json")) == []


def test_offline_bake_uses_the_formal_sdk_and_keeps_other_entries(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    before = json.loads(BAKE.CATALOG.read_text())
    catalog_path = tmp_path / "catalog.json"
    catalog_path.write_text(json.dumps(before, ensure_ascii=False, indent=2) + "\n")
    selected_entry = next(item for item in before["entries"] if item["provenance"] == "model")
    identifier = selected_entry["scenarioId"]
    offline_document = copy.deepcopy(selected_entry["result"]["document"])
    offline_document["provenance"].update(
        method="offline_compile", model_run=None, note="Offline result for this SDK test."
    )
    received: list[Any] = []

    class FakeCloudReportClient:
        def __init__(self, **kwargs: Any) -> None:
            assert kwargs["base_url"] == "https://cloud.example.test"
            assert kwargs["api_token"] == "server-token"
            assert kwargs["engine"] == "offline"

        async def generate(self, request: Any) -> ReportReady:
            received.append(request)
            return ReportReady(
                request_id=request.request_id,
                run_id="report-run-1",
                report=offline_document,
                answer=selected_entry["result"]["answer"],
            )

    monkeypatch.setattr(BAKE, "CloudReportClient", FakeCloudReportClient)
    changed = BAKE.bake(
        "https://cloud.example.test",
        "server-token",
        offline=True,
        model_id=None,
        catalog_path=catalog_path,
        only={identifier},
        replace=True,
    )

    assert changed == [identifier]
    assert len(received) == 1
    assert received[0].model is None
    after = json.loads(catalog_path.read_text())
    replaced = next(item for item in after["entries"] if item["scenarioId"] == identifier)
    assert set(replaced["result"]) == {"document", "answer", "request_id", "run_id"}
    assert replaced["result"]["run_id"] == "report-run-1"
    old_entries = {item["scenarioId"]: item for item in before["entries"]}
    for entry in after["entries"]:
        if entry["scenarioId"] != identifier:
            assert entry == old_entries[entry["scenarioId"]]


def test_display_validation_rejects_a_section_targeting_missing_content() -> None:
    catalog = json.loads(BAKE.CATALOG.read_text())
    result = copy.deepcopy(catalog["entries"][0]["result"])
    result["document"]["sections"][0]["target"]["component_id"] = "missing"
    with pytest.raises(BAKE.PresetError, match="missing component"):
        BAKE.checked_result("broken", result)


def test_paid_mode_is_refused_before_baking_without_explicit_spend(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    called = False

    def unexpected(*args: Any, **kwargs: Any) -> list[str]:
        nonlocal called
        called = True
        return []

    monkeypatch.setattr(BAKE, "bake", unexpected)
    with pytest.raises(SystemExit, match="2"):
        BAKE.main(["--generate", "--model-id", "gemini:test"])
    assert called is False


@pytest.mark.parametrize("switch", ["--samples", "--recompile", "--from-benchmark"])
def test_retired_switches_explain_the_public_replacement(
    switch: str,
    capsys: pytest.CaptureFixture[str],
) -> None:
    arguments = [switch]
    if switch == "--from-benchmark":
        arguments.append("old-run")
    with pytest.raises(SystemExit, match="2"):
        BAKE.main(arguments)
    error = capsys.readouterr().err
    assert "public /v1" in error
