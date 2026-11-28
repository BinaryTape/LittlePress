"""Locate the CJK font the local Web and Compose previews share.

The file is downloaded by ``playground/scripts/fetch-preview-fonts.sh`` into ``build/``
and never committed. It carries no Latin glyphs on purpose, so Latin keeps following the
platform font in both previews.
"""

import os
from pathlib import Path

CJK_FONT_NAME = "NotoSansCJKsc-CJK.otf"
_REPO_ROOT = Path(__file__).resolve().parents[5]


def preview_cjk_font_path() -> Path | None:
    """Return the downloaded CJK preview font, or None when it is missing."""

    override = os.environ.get("LITTLEPRESS_PREVIEW_CJK_FONT")
    candidates = [Path(override)] if override else []
    candidates.append(_REPO_ROOT / "build" / "preview-fonts" / CJK_FONT_NAME)
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None
