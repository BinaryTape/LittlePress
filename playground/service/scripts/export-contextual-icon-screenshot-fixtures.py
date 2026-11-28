#!/usr/bin/env python3
"""Generate contextual-icon screenshot fixtures through the formal offline ``/v1`` API."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
from pathlib import Path

from littlepress_integrations import CloudGenerator

from bake_widget_presets import public_artifact, read_catalog


ROOT = Path(__file__).resolve().parents[3]
CATALOG = ROOT / "playground/web/public/presets/chat-widget/catalog.json"
SCENARIO_IDS = (
    "restaurant-booking",
    "flight-status",
    "medical-appointment",
    "package-tracking",
)
FOOTPRINTS = ("narrow", "medium", "wide")


async def export(base_url: str, api_token: str) -> dict[str, object]:
    catalog = read_catalog(CATALOG)
    scenarios = {scenario["id"]: scenario for scenario in catalog["scenarios"]}
    missing = sorted(set(SCENARIO_IDS) - set(scenarios))
    if missing:
        raise ValueError(f"Missing screenshot scenarios: {', '.join(missing)}")
    generator = CloudGenerator(base_url=base_url, api_token=api_token, engine="offline")
    artifacts: dict[str, object] = {}
    for scenario_id in SCENARIO_IDS:
        for footprint in FOOTPRINTS:
            key = f"{scenario_id}:{footprint}"
            artifact = await public_artifact(
                scenarios[scenario_id],
                generator.generate,
                footprint=footprint,
            )
            artifacts[key] = artifact.model_dump(mode="json", exclude_none=True)
    return {
        "scenarios": [scenarios[scenario_id] for scenario_id in SCENARIO_IDS],
        "artifacts": artifacts,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://127.0.0.1:8000")
    parser.add_argument("--api-token-env", default="LITTLEPRESS_API_KEY")
    args = parser.parse_args(argv)
    api_token = os.environ.get(args.api_token_env)
    if not api_token:
        parser.error(
            f"{args.api_token_env} must hold the server credential for the formal offline API"
        )
    payload = asyncio.run(export(args.base_url, api_token))
    print(json.dumps(payload, ensure_ascii=False, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
