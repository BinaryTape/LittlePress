#!/usr/bin/env python3
"""Generate the approved VI package only; website rollout is a separate step."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[2]
BASE = Path("docs/brand/vi")


def svg(view_box: str, body: str) -> str:
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{view_box}">'
        f'<title>LittlePress</title>{body}</svg>\n'
    )


def render(source: str, width: int, height: int | None = None) -> bytes:
    command = ["rsvg-convert", "--width", str(width)]
    if height is not None:
        command.extend(["--height", str(height)])
    return subprocess.run(command, input=source.encode(), stdout=subprocess.PIPE, check=True).stdout


def text(x: int, y: int, value: str, size: int = 16, color: str = "#666") -> str:
    return (
        f'<text x="{x}" y="{y}" font-family="Helvetica Neue,Arial,sans-serif" '
        f'font-size="{size}" fill="{color}">{value}</text>'
    )


def sample(body: str, x: int, y: int, scale: float = 1) -> str:
    return f'<g transform="translate({x} {y}) scale({scale})">{body}</g>'


def generate() -> dict[str, bytes]:
    logo = (REPO_ROOT / BASE / "logo.svg").read_text(encoding="utf-8")

    def section(name: str) -> str:
        match = re.search(rf"<!-- {name}:start -->([\s\S]+?)<!-- {name}:end -->", logo)
        if match is None:
            raise ValueError(f"Missing {name} section in logo.svg")
        return match[1].strip()

    mark, wordmark = section("mark"), section("wordmark")
    # All contexts now use the same optically centered folded-ribbon lockup.
    centered_logo = logo
    mark_svg = svg("-12 0 260 260", mark)
    word_svg = svg("266 62 788 160", wordmark)
    # The favicon uses the standard mark, without a separate optical redraw.
    favicon_shape = mark.replace("#111", "currentColor")
    favicon = svg(
        "-12 0 260 260",
        '<style>:root{color:#111}@media(prefers-color-scheme:dark){:root{color:#fff}}</style>'
        + favicon_shape,
    )

    def favicon_group(color: str) -> str:
        return f'<g color="{color}" transform="scale({16 / 260}) translate(12 0)">{favicon_shape}</g>'

    overview = svg(
        "0 0 1100 620",
        '<rect width="1100" height="620" fill="#F3F1ED"/>'
        '<rect x="32" y="32" width="1036" height="556" fill="white"/>'
        + text(64, 78, "LITTLEPRESS / VISUAL IDENTITY", 24, "#111")
        + sample(mark + wordmark, 80, 115, .88)
        + text(80, 370, "STANDARD / 48 PX", 13) + sample(mark + wordmark, 80, 402, 48 / 260)
        + text(550, 370, "FAVICON / 16, 32 PX", 13)
        + sample(favicon_group("#111"), 550, 421)
        + sample(favicon_group("#111"), 606, 405, 2)
        + '<rect x="735" y="390" width="240" height="66" fill="#242424"/>'
        + sample(favicon_group("#FFF"), 756, 421)
        + sample(favicon_group("#FFF"), 812, 405, 2)
        + text(80, 534, "FOLDED RIBBON / CONNECTED SURFACES / LITTLEPRESS", 14),
    )
    outputs = {
        "favicon.svg": favicon.encode(),
        "exports/mark.svg": mark_svg.encode(),
        "exports/wordmark.svg": word_svg.encode(),
        "exports/logo-centered.svg": centered_logo.encode(),
        "exports/mark-white.svg": mark_svg.replace("#111", "#FFF").encode(),
        "exports/logo-white.svg": logo.replace("#111", "#FFF").encode(),
        "exports/mark-512.png": render(mark_svg, 512, 512),
        "exports/mark-1024.png": render(mark_svg, 1024, 1024),
        "exports/logo-1600.png": render(logo, 1600),
        "exports/overview.svg": overview.encode(),
        "exports/overview.png": render(overview, 1100, 620),
    }
    for size in (16, 32):
        outputs[f"exports/favicon-{size}.png"] = render(svg("0 0 16 16", favicon_group("#111")), size, size)
        outputs[f"exports/favicon-{size}-white.png"] = render(svg("0 0 16 16", favicon_group("#FFF")), size, size)
    manifest = {
        "version": 1,
        "sources": {
            "logo.svg": hashlib.sha256(logo.encode()).hexdigest(),
        },
        "files": {path: hashlib.sha256(data).hexdigest() for path, data in outputs.items()},
    }
    outputs["manifest.json"] = (json.dumps(manifest, indent=2) + "\n").encode()
    return outputs


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Verify outputs without writing files")
    args = parser.parse_args()
    outputs = generate()
    failures = 0
    for path, expected in outputs.items():
        absolute = REPO_ROOT / BASE / path
        if args.check:
            try:
                actual = absolute.read_bytes()
            except FileNotFoundError:
                actual = None
            if actual != expected:
                print(f"Out of date: {BASE / path}")
                failures += 1
        else:
            absolute.parent.mkdir(parents=True, exist_ok=True)
            absolute.write_bytes(expected)
    if failures:
        return 1
    print(f"{'Verified' if args.check else 'Generated'} {len(outputs)} VI assets.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
