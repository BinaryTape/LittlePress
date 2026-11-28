"""Export saved Widget results as versioned, model-free native sample assets."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re
from typing import Any

from littlepress_foundation.catalog import LOCAL_CALCULATION_CAPABILITY
from littlepress_foundation.contracts import SurfaceArtifact

ROOT = Path(__file__).resolve().parents[3]
CATALOG = ROOT / "playground/web/public/presets/chat-widget/catalog.json"
# What the Compose and SwiftUI renderers declare in `LittlePressRendererCapabilities.all`.
NATIVE_CAPABILITIES = frozenset({LOCAL_CALCULATION_CAPABILITY, "list-row-thumbnail", "list-row-tap"})


def encoded(value: Any) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def required_capabilities(bundle: dict[str, Any]) -> list[str]:
    """Read capabilities the saved artifact needs before a renderer can display it."""
    create = bundle["messages"][0]["createSurface"]
    required = create.get("metadata", {}).get("extensions", {}).get("littlepress", {}).get("requiredCapabilities", [])
    if not isinstance(required, list) or not all(isinstance(value, str) for value in required):
        raise ValueError("Invalid required capabilities in preset")
    return required


def native_supports(bundle: dict[str, Any]) -> bool:
    """Whether the native renderers implement every capability the saved artifact needs."""
    return set(required_capabilities(bundle)) <= NATIVE_CAPABILITIES


def export_assets(source: Path, target: Path, *, check: bool = False) -> None:
    raw = source.read_bytes()
    catalog = json.loads(raw)
    if catalog["version"] != 1:
        raise ValueError("Unsupported preset catalog version")
    scenarios = {item["id"]: item for item in catalog["scenarios"]}
    entries: list[dict[str, Any]] = []
    outputs: dict[str, bytes] = {}
    seen: set[str] = set()
    for entry in catalog["entries"]:
        identifier = entry["scenarioId"]
        if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", identifier):
            raise ValueError(f"Unsafe preset ID: {identifier}")
        filename = f"{identifier}.json"
        if identifier in seen:
            raise ValueError(f"Duplicate preset: {identifier}")
        seen.add(identifier)
        artifact = SurfaceArtifact.model_validate(entry["artifact"])
        bundle = artifact.model_dump(mode="json", exclude_none=True)
        payload = encoded(bundle)
        model = entry["model"]
        # A native sample cannot show what its renderer does not implement: keep an example
        # needing any other capability out of the assets instead of showing it inert.
        if not native_supports(bundle):
            continue
        outputs[filename] = payload
        scenario = scenarios[identifier]
        entries.append({
            "id": identifier,
            "title": scenario["title"],
            "description": scenario["description"],
            "prompt": scenario["prompt"],
            "assetPath": f"presets/{filename}",
            "sha256": hashlib.sha256(payload).hexdigest(),
            # Which engine made this result. The catalog-level `model` names only the paid
            # bake; scenarios added later come from the offline deterministic engine.
            "providerId": entry["providerId"],
            "model": model,
        })
    if set(scenarios) != seen:
        raise ValueError("Every scenario must have exactly one saved result")
    outputs["index.json"] = encoded({
        "version": 1,
        "sourceSha256": hashlib.sha256(raw).hexdigest(),
        "model": catalog["model"],
        "entries": entries,
    })
    if check:
        for filename, payload in outputs.items():
            path = target / filename
            if not path.is_file() or path.read_bytes() != payload:
                raise ValueError(f"Outdated generated preset: {path}")
        if {p.name for p in target.glob("*.json")} != set(outputs):
            raise ValueError("Unexpected generated preset assets")
    else:
        target.mkdir(parents=True, exist_ok=True)
        for filename, payload in outputs.items():
            path = target / filename
            temporary = path.with_suffix(".tmp")
            temporary.write_bytes(payload)
            temporary.replace(path)
    print(f"{'Checked' if check else 'Exported'} {len(entries)} Widget presets")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    export_assets(CATALOG, args.output.resolve(), check=args.check)


if __name__ == "__main__":
    main()
