"""Check full-page (`fit_content`) captures against a running Catalyst worker.

The SwiftPM tests only cover request parsing; only the running app can show that the image
really is as tall as the content. Start the worker first (./playground/swiftui-preview/scripts/dev-swiftui-preview.sh),
then run: uv run --directory playground/service python ../swiftui-preview/Tests/check_full_page.py
It reads LITTLEPRESS_SWIFTUI_PREVIEW_PORT (default 8211) and calls no model.
"""
import http.client
import json
import math
import os
import struct
import subprocess
from pathlib import Path

PORT = int(os.environ.get("LITTLEPRESS_SWIFTUI_PREVIEW_PORT", "8211"))
PARAGRAPH = "A report paragraph that wraps across several lines at phone width. " * 20
CAPTURES: list[Path] = []
EVIDENCE = Path(__file__).resolve().parents[1] / "build/full-page"


def surface(paragraphs: int) -> dict:
    """A report-like surface: a title, long paragraphs, and an input field as the last component."""
    ids = [f"p{index}" for index in range(paragraphs)]
    components = [
        {"id": "root", "component": "lp.stack", "axis": "vertical", "children": ["title", *ids, "input"]},
        {"id": "title", "component": "lp.text", "role": "title", "text": "Full page"},
        *({"id": id, "component": "lp.text", "role": "body", "text": PARAGRAPH} for id in ids),
        {"id": "input", "component": "lp.input-field", "label": "Name", "value": "Read only"},
    ]
    return {
        "surface_id": "test", "catalog": {"id": "base"},
        "protocol": {
            "version": "v1.0", "schema": "agent_to_renderer",
            "schema_commit": "05437cb7283a5f6e09eec4c4cd627d3f88072e48", "media_type": "application/a2ui+json",
        },
        "messages": [{"version": "v1.0", "createSurface": {"surfaceId": "test", "catalogId": "base", "components": components}}],
    }


def render(body: dict) -> tuple[int, int, dict[str, str]]:
    connection = http.client.HTTPConnection("127.0.0.1", PORT, timeout=30)
    try:
        connection.request("POST", "/render", body=json.dumps(body), headers={"Content-Type": "application/json"})
        response = connection.getresponse()
        data = response.read()
        assert response.status == 200, (response.status, data[:200])
        assert data[:8] == b"\x89PNG\r\n\x1a\n" and data[12:16] == b"IHDR"
        width, height = struct.unpack(">II", data[16:24])
        EVIDENCE.mkdir(parents=True, exist_ok=True)
        path = EVIDENCE / f"capture-{len(CAPTURES)}.png"
        path.write_bytes(data)
        CAPTURES.append(path)
        return width, height, {key.lower(): value for key, value in response.getheaders()}
    finally:
        connection.close()


def overset(headers: dict[str, str]) -> bool:
    return any(item.startswith("viewport_overset") for item in json.loads(headers["x-littlepress-preview-diagnostics"]))


# Taller than a phone screen, shorter than the cap: the image is the content height at 2x.
width, height, headers = render({"surface": surface(4), "width_pt": 402, "fit_content": True})
content = float(headers["x-littlepress-preview-content-height"])
assert 874 < content < 4000, content
# The canvas is the content height rounded up to a whole point; the header keeps two decimals.
assert width == 804 and abs(height - content * 2) <= 2, (width, height, content)
assert headers["x-littlepress-preview-density"] in {"2", "2.0"}
assert not overset(headers), headers

# Above the cap the image stops at 4000 pt and the cut is reported.
width, height, headers = render({"surface": surface(30), "width_pt": 402, "fit_content": True})
assert (width, height) == (804, 8000), (width, height)
assert float(headers["x-littlepress-preview-content-height"]) > 4000
assert overset(headers), headers

# Without fit_content the fixed canvas is unchanged and carries no content height.
width, height, headers = render({"surface": surface(4), "device_profile": "iphone-17-pro"})
assert (width, height) == (1206, 2622), (width, height)
assert "x-littlepress-preview-content-height" not in headers
assert overset(headers)
print(f"SwiftUI full page: {content} pt of content at 804 x {math.ceil(content) * 2} px, 4000 pt cap with overset, fixed canvas unchanged")

# More than 512 definitions and root children: the old decoder rejected this before layout.
long_surface = surface(520)
for component in long_surface["messages"][0]["createSurface"]["components"]:
    if component["id"].startswith("p"):
        component["text"] = "Report paragraph " + component["id"]
for width_pt in (402, 800):
    width, height, headers = render({"surface": long_surface, "width_pt": width_pt, "fit_content": True})
    assert width == width_pt * 2 and height == 8000, (width, height)
    assert float(headers["x-littlepress-preview-content-height"]) > 4000
    assert overset(headers), headers
print("SwiftUI long input: 523 definitions rendered at 402 and 800 pt; 4000 pt cap reported")

# Inspect actual PNGs: dimensions and overset diagnostics alone miss a centered crop.
subprocess.run(
    ["xcrun", "swift", "-module-cache-path", str(EVIDENCE / "module-cache"),
     str(Path(__file__).with_name("check_full_page_snapshot.swift")), *map(str, CAPTURES)],
    check=True,
)
