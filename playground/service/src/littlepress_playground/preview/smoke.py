"""Render a fixed Chinese card through the internal Compose worker, without a model call."""

import argparse
import json
import struct
from dataclasses import asdict
from pathlib import Path
from urllib.request import ProxyHandler, Request, build_opener

from littlepress_foundation.contracts import SurfaceArtifact, pinned_protocol_descriptor
from littlepress_playground.preview.native import COMPOSE, _worker_url


def smoke(output: Path | None = None) -> list[dict[str, int | str]]:
    """Check the actual PNG bytes for all three public device profiles."""
    catalog = "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json"
    artifact = {
        "contract_version": "1.0",
        "artifact_id": "smoke.compose.artifact",
        "request_id": "smoke.compose.request",
        "run_id": "smoke.compose.run",
        "surface_id": "smoke.compose.surface",
        "revision": 0,
        "protocol": asdict(pinned_protocol_descriptor()),
        "catalog": {"id": catalog, "version": "1.0.0"},
        "source": {"id": "littlepress.playground.smoke", "version": "1"},
        "messages": [
            {
                "version": "v1.0",
                "createSurface": {
                    "surfaceId": "smoke.compose.surface",
                    "catalogId": catalog,
                    "components": [
                        {"id": "root", "component": "LPText_Default", "text": "线上中文预览"}
                    ],
                },
            }
        ],
    }
    SurfaceArtifact.model_validate(artifact)
    profiles = {
        "pixel-10-pro": (1280, 2856),
        "pixel-11-pro-fold-folded": (1080, 2342),
        "pixel-11-pro-fold-unfolded": (2076, 2152),
    }
    if output:
        output.mkdir(parents=True, exist_ok=True)
    results: list[dict[str, int | str]] = []
    for profile, expected in profiles.items():
        request = Request(
            _worker_url("/render", COMPOSE),
            data=json.dumps(
                {"surface": artifact, "device_profile": profile}, ensure_ascii=False
            ).encode(),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        # Internal traffic must not inherit an operator's HTTP proxy configuration.
        with build_opener(ProxyHandler({})).open(request, timeout=20) as response:
            image = response.read(24 * 1024 * 1024 + 1)
            if response.headers.get_content_type() != "image/png" or len(image) > 24 * 1024 * 1024:
                raise ValueError("Compose worker did not return a bounded PNG")
            if len(image) < 24 or image[:8] != b"\x89PNG\r\n\x1a\n" or image[12:16] != b"IHDR":
                raise ValueError("Invalid Compose PNG")
            if struct.unpack(">II", image[16:24]) != expected:
                raise ValueError("Unexpected Compose device dimensions")
            if json.loads(response.headers.get("X-LittlePress-Preview-Diagnostics", "null")) != []:
                raise ValueError("Compose smoke returned rendering diagnostics")
        if output:
            (output / f"{profile}.png").write_bytes(image)
        results.append(
            {"profile": profile, "width": expected[0], "height": expected[1], "bytes": len(image)}
        )
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    print(json.dumps({"renderer": "compose", "images": smoke(args.output)}))
