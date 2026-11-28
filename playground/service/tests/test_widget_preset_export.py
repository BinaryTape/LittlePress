"""Keep native sample assets complete, reproducible, and free of debug traces."""

from pathlib import Path
import runpy
from typing import Any

import pytest

EXPORTER = runpy.run_path(str(Path(__file__).parents[1] / "scripts/export_widget_presets.py"))


def test_saved_presets_export_exact_a2ui_bundles(tmp_path: Path) -> None:
    import hashlib
    import json

    source = EXPORTER["CATALOG"]
    export = EXPORTER["export_assets"]
    export(source, tmp_path)
    export(source, tmp_path, check=True)
    catalog = json.loads(source.read_bytes())
    index = json.loads((tmp_path / "index.json").read_bytes())
    assert index["sourceSha256"] == hashlib.sha256(source.read_bytes()).hexdigest()
    def bundle(entry: dict[str, Any]) -> Any:
        return entry["artifact"]

    originals = {entry["scenarioId"]: bundle(entry) for entry in catalog["entries"]
        if EXPORTER["native_supports"](bundle(entry))}
    sources = {
        entry["scenarioId"]: (entry["providerId"], entry["model"])
        for entry in catalog["entries"]
    }
    assert {entry["id"] for entry in index["entries"]} == set(originals)
    for entry in index["entries"]:
        payload = (tmp_path / Path(entry["assetPath"]).name).read_bytes()
        assert hashlib.sha256(payload).hexdigest() == entry["sha256"]
        original = originals[entry["id"]]
        assert json.loads(payload) == original
        assert "trace" not in json.loads(payload)
        assert (entry["providerId"], entry["model"]) == sources[entry["id"]]
    assert {entry["providerId"] for entry in index["entries"]} >= {"deterministic"}
    # Compose and SwiftUI calculate locally, so the quote ships with every other example.
    assert "interactive-quote" in {entry["id"] for entry in index["entries"]}
    assert len(index["entries"]) == len(catalog["entries"])
    (tmp_path / "flight-status.json").write_text("{}")
    with pytest.raises(ValueError, match="Outdated generated preset"):
        export(source, tmp_path, check=True)


def test_native_samples_exclude_artifacts_requiring_unimplemented_capabilities(tmp_path: Path) -> None:
    import json

    catalog = json.loads(EXPORTER["CATALOG"].read_bytes())
    entry = catalog["entries"][0]
    identifier = entry["scenarioId"]
    create = entry["artifact"]["messages"][0]["createSurface"]
    create.setdefault("metadata", {}).setdefault("extensions", {}).setdefault("littlepress", {})[
        "requiredCapabilities"
    ] = ["local-calculation-v1", "future-capability-v9"]
    source = tmp_path / "catalog.json"
    source.write_text(json.dumps(catalog))
    output = tmp_path / "native"
    EXPORTER["export_assets"](source, output)
    index = json.loads((output / "index.json").read_text())
    assert identifier not in {item["id"] for item in index["entries"]}
    assert not (output / f"{identifier}.json").exists()
    assert index["entries"], "supported examples must still be exported"
