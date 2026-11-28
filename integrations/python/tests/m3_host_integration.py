"""Replay the m3 integration's renderer taps through the Python HostBridge.

`typescript/test/m3-cloud-dsh.integration.mjs` (run by `scripts/ci/check-m3-integration.sh`)
calls this after its TypeScript HostBridge passed. That script generated a real Cloud
artifact, let the Web renderer resolve every action on it, and wrote the request, the
artifact and the resolved taps to the file named on the command line. A Python Host
attaches the same artifact here and dispatches the same taps, so both HostBridges are
checked against what a renderer actually sends rather than a hand-written payload.
"""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

from littlepress_foundation.contracts import ActionEvent, GenerateRequest, SurfaceArtifact
from littlepress_integrations.host import ActionInvocation, HostBridge
from littlepress_integrations import CloudGenerator


def main(handoff_path: Path, base_url: str | None = None) -> None:
    handoff = json.loads(handoff_path.read_text(encoding="utf-8"))
    request = GenerateRequest.model_validate(handoff["request"])
    artifact = SurfaceArtifact.model_validate(handoff["artifact"])
    taps = handoff["taps"]
    assert taps, "the TypeScript half resolved no actions"

    handled: list[ActionEvent] = []
    host = HostBridge()
    for action in request.actions.allowed:
        host.register(action.name, handled.append)

    async def tap_all() -> SurfaceArtifact:
        current = artifact
        if base_url is not None:
            client = CloudGenerator(base_url=base_url, api_token="m3-integration-token-0001")
            current = await client.update_data(request, artifact.run_id, handoff["refresh_data"])
            assert current.revision == artifact.revision + 1
            assert "UNUSED-PRIVATE-TOKEN" not in current.model_dump_json()
        surface = host.attach(request, current)
        for tap in taps:
            await surface.dispatch(
                ActionInvocation(
                    action_name=tap["actionName"],
                    payload=tap["payload"],
                    item_id=tap.get("itemId"),
                )
            )

        return current

    artifact = asyncio.run(tap_all())

    assert [event.action_name for event in handled] == [tap["actionName"] for tap in taps]
    assert [event.payload for event in handled] == [tap["payload"] for tap in taps]
    for event in handled:
        assert event.request_id == request.request_id
        assert event.surface_id == artifact.surface_id
        assert event.revision == artifact.revision
    print("[check-m3-integration] The same taps passed the Python HostBridge.")


if __name__ == "__main__":
    main(Path(sys.argv[1]), sys.argv[2] if len(sys.argv) > 2 else None)
