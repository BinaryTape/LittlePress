#!/usr/bin/env python3
"""Generate website and native sample brand assets from the approved VI using only the Python standard library."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[2]
FAVICON_SOURCE = "docs/brand/vi/favicon.svg"
LOCKUP_SOURCE = "docs/brand/vi/exports/logo-centered.svg"


def render(svg: bytes, width: int, height: int | None = None) -> bytes:
    return subprocess.run(
        ["rsvg-convert", "--width", str(width), "--height", str(height or width)],
        input=svg, stdout=subprocess.PIPE, check=True,
    ).stdout


def generate() -> dict[str, bytes]:
    logo = (REPO_ROOT / "docs/brand/vi/exports/mark.svg").read_bytes()
    favicon = (REPO_ROOT / FAVICON_SOURCE).read_bytes()
    lockup = (REPO_ROOT / LOCKUP_SOURCE).read_bytes()
    # Nest the approved vector lockup to preserve its viewBox and custom lettering.
    nested = lockup.decode().replace('<svg ', '<svg x="172" y="205" width="936" height="230" ', 1)
    preview = (
        '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="640" viewBox="0 0 1280 640">'
        '<rect width="1280" height="640" fill="#FFFFFF"/>'
        f'{nested}</svg>\n'
    ).encode()
    png32 = render(logo, 32)
    outputs = {
        "docs/brand/logo.svg": logo,
        "docs/brand/logo-512.png": render(logo, 512),
        "docs/brand/logo-1024.png": render(logo, 1024),
        "docs/brand/github-social-preview.svg": preview,
        "docs/brand/github-social-preview.png": render(preview, 1280, 640),
        "atlas/catalog/assets/favicon.svg": favicon,
        "atlas/catalog/assets/favicon-32.png": png32,
        "atlas/catalog/assets/logo-lockup.svg": lockup,
    }
    for app in ("playground/web", "website"):
        outputs[f"{app}/public/brand/logo.svg"] = logo
        outputs[f"{app}/public/brand/logo-lockup.svg"] = lockup
        outputs[f"{app}/public/brand/favicon.svg"] = favicon
        outputs[f"{app}/public/brand/favicon-32.png"] = png32
    # Keep the existing Playground URLs compatible with saved pages.
    outputs["playground/web/public/brand/favicon-diagonal.svg"] = favicon
    # The SVG responds to browser theme; raster fallbacks use the light-background color.
    fallback = re.sub(rb"<style>.*?</style>", b"", favicon, flags=re.S)
    fallback = fallback.replace(b'"currentColor"', b'"#111"')
    for size in (16, 32):
        outputs[f"playground/web/public/brand/favicon-diagonal-{size}.png"] = render(fallback, size)
    # Native launchers need safe padding; only adaptive foregrounds are transparent.
    def app_icon(size: int, *, adaptive: bool = False, rounded: bool = False) -> bytes:
        inset = 28 if adaptive else 18
        extent = 100 - 2 * inset
        background = "" if adaptive else (
            '<circle cx="50" cy="50" r="50" fill="#FFF"/>' if rounded
            else '<rect width="100" height="100" fill="#FFF"/>'
        )
        nested_mark = logo.decode().replace(
            '<svg ', f'<svg x="{inset}" y="{inset}" width="{extent}" height="{extent}" ', 1
        )
        source = (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">'
            f'{background}{nested_mark}</svg>'
        ).encode()
        return render(source, size)

    android = "ui-foundation/android/demo-app/src/main/res"
    outputs[f"{android}/drawable-nodpi/littlepress_icon.png"] = app_icon(1024)
    outputs[f"{android}/drawable-nodpi/littlepress_icon_foreground.png"] = app_icon(432, adaptive=True)
    for density, size in (("mdpi", 48), ("hdpi", 72), ("xhdpi", 96), ("xxhdpi", 144), ("xxxhdpi", 192)):
        outputs[f"{android}/mipmap-{density}/ic_launcher.png"] = app_icon(size)
        outputs[f"{android}/mipmap-{density}/ic_launcher_round.png"] = app_icon(size, rounded=True)

    # The side menus tint the lockup, so only its shape matters; 4 px per dp covers the densest screens.
    lockup_box = [float(value) for value in re.search(rb'viewBox="([^"]+)"', lockup)[1].split()]
    outputs[f"{android}/drawable-nodpi/littlepress_lockup.png"] = render(lockup, round(96 * lockup_box[2] / lockup_box[3]), 96)

    ios = "ui-foundation/ios/DemoApp/Sources/Assets.xcassets"
    for image in json.loads((REPO_ROOT / ios / "AppIcon.appiconset/Contents.json").read_text())["images"]:
        size = round(float(image["size"].split("x")[0]) * int(image["scale"].removesuffix("x")))
        outputs[f"{ios}/AppIcon.appiconset/{image['filename']}"] = app_icon(size)
    for scale in (1, 2, 3):
        outputs[f"{ios}/LittlePressIcon.imageset/littlepress-icon@{scale}x.png"] = app_icon(256 * scale)
        # The side menu draws it 24 pt tall, as a template in its own colour.
        outputs[f"{ios}/LittlePressLockup.imageset/littlepress-lockup@{scale}x.png"] = render(
            lockup, round(24 * scale * lockup_box[2] / lockup_box[3]), 24 * scale)

    manifest = {
        "version": 2,
        "source": "docs/brand/vi/logo.svg",
        "additional_sources": {
            "docs/brand/vi/exports/mark.svg": hashlib.sha256(logo).hexdigest(),
            FAVICON_SOURCE: hashlib.sha256(favicon).hexdigest(),
            LOCKUP_SOURCE: hashlib.sha256(lockup).hexdigest(),
        },
        "files": {path: hashlib.sha256(data).hexdigest() for path, data in outputs.items()},
    }
    outputs["docs/brand/manifest.json"] = (json.dumps(manifest, indent=2) + "\n").encode()
    return outputs


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Verify outputs without writing files")
    args = parser.parse_args()
    outputs = generate()
    failures = 0
    for path, expected in outputs.items():
        absolute = REPO_ROOT / path
        if args.check:
            try:
                actual = absolute.read_bytes()
            except FileNotFoundError:
                actual = None
            if actual != expected:
                print(f"Out of date: {path}")
                failures += 1
        else:
            absolute.parent.mkdir(parents=True, exist_ok=True)
            absolute.write_bytes(expected)
    if failures:
        return 1
    print(f"{'Verified' if args.check else 'Generated'} {len(outputs)} brand assets.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
