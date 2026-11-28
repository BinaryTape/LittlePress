"""Chat Widget preset baking uses only the public generation contract."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import sys
from types import ModuleType
from typing import Any

import pytest

from littlepress_foundation.contracts import GenerationEvent, SurfaceArtifact


SCRIPTS = Path(__file__).parents[1] / "scripts"


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("bake_widget_presets", SCRIPTS / "bake_widget_presets.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


BAKE = _load()


def _artifact(scenario: dict[str, Any], *, request_id: str = "request-1") -> SurfaceArtifact:
    messages = json.loads(BAKE.CATALOG.read_text())["entries"][0]["artifact"]["messages"]
    create = messages[0]["createSurface"]
    return SurfaceArtifact.model_validate(
        {
            "contract_version": "1.0",
            "artifact_id": "artifact-1",
            "request_id": request_id,
            "run_id": "run-1",
            "surface_id": create["surfaceId"],
            "revision": 0,
            "protocol": {
                "version": "v1.0",
                "schema": "agent_to_renderer",
                "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
                "media_type": "application/a2ui+json",
            },
            "catalog": {
                "id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
                "version": "1.0.0",
            },
            "messages": messages,
            "source": {"id": "offline", "version": "test"},
            "authoring": {"id": "lpml", "version": "test"},
        }
    )


def test_public_request_keeps_only_the_scenario_renderer_capabilities() -> None:
    scenario = json.loads(BAKE.CATALOG.read_text())["scenarios"][0]
    scenario["request"]["render_capabilities"] = ["list-row-thumbnail"]
    assert BAKE.public_request(scenario, model_id=None).render_target.capabilities == ["list-row-thumbnail"]
    del scenario["request"]["render_capabilities"]
    assert BAKE.public_request(scenario, model_id=None).render_target.capabilities == []


def test_the_committed_catalog_passes_validation() -> None:
    assert BAKE.check() == []


def test_legacy_result_entries_are_rejected(tmp_path: Path) -> None:
    before = json.loads(BAKE.CATALOG.read_text())
    entry = before["entries"][0]
    entry["result"] = {"a2ui": {"messages": entry.pop("artifact")["messages"]}}
    path = tmp_path / "catalog.json"
    path.write_bytes(BAKE.encoded(before))
    problems = BAKE.check(path)
    assert problems and "legacy result/simulation" in problems[0]


@pytest.mark.anyio
async def test_offline_bake_uses_the_formal_sdk_and_keeps_other_entries(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    before = json.loads(BAKE.CATALOG.read_text())
    catalog_path = tmp_path / "catalog.json"
    catalog_path.write_text(json.dumps(before, ensure_ascii=False, indent=2) + "\n")
    selected = before["scenarios"][0]
    received: list[Any] = []

    class FakeCloudGenerator:
        def __init__(self, **kwargs: Any) -> None:
            assert kwargs["base_url"] == "https://cloud.example.test"
            assert kwargs["api_token"] == "server-token"
            assert kwargs["engine"] == "offline"

        async def generate(self, request: Any) -> Any:
            received.append(request)
            artifact = _artifact(selected, request_id=request.request_id)
            yield GenerationEvent.model_validate(
                {
                    "contract_version": "1.0",
                    "event": "completed",
                    "request_id": request.request_id,
                    "run_id": artifact.run_id,
                    "sequence": 1,
                    "stage": "completed",
                    "artifact": artifact.model_dump(mode="json"),
                }
            )

    monkeypatch.setattr(BAKE, "CloudGenerator", FakeCloudGenerator)
    changed = await BAKE.bake(
        catalog_path=catalog_path,
        base_url="https://cloud.example.test",
        api_token="server-token",
        offline=True,
        model_id=None,
        only={selected["id"]},
        replace=True,
    )

    assert changed == [selected["id"]]
    assert len(received) == 1
    assert received[0].model is None
    after = json.loads(catalog_path.read_text())
    replaced = next(item for item in after["entries"] if item["scenarioId"] == selected["id"])
    assert "artifact" in replaced and "result" not in replaced and "simulation" not in replaced
    assert replaced["artifact"]["run_id"] == "run-1"
    old_entries = {item["scenarioId"]: item for item in before["entries"]}
    for entry in after["entries"]:
        if entry["scenarioId"] != selected["id"]:
            assert entry == old_entries[entry["scenarioId"]]


def test_paid_mode_is_refused_before_baking_without_explicit_spend(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    called = False

    async def unexpected(**kwargs: Any) -> list[str]:
        nonlocal called
        called = True
        return []

    monkeypatch.setattr(BAKE, "bake", unexpected)
    with pytest.raises(SystemExit, match="2"):
        BAKE.main(["--generate", "--model-id", "gemini:test"])
    assert called is False
