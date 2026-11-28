#!/usr/bin/env bash
# Download the CJK font the local previews use, then keep only its CJK glyphs.
#
# The Compose preview worker runs on this machine's JVM, so without this font its
# Chinese text falls back to the host OS font (PingFang on macOS) instead of the
# Noto Sans CJK a real Android device uses. Latin glyphs are removed on purpose:
# the renderer then falls back to the platform font for Latin, as it does today.
#
# Output lives in build/ and is never committed. Re-running is a no-op unless the
# output is missing or --force is passed. This downloads a font, not a model.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT_DIR="${LITTLEPRESS_PREVIEW_FONT_DIR:-$REPO_ROOT/build/preview-fonts}"
SOURCE_NAME="NotoSansCJKsc-Regular.otf"
SOURCE_SHA256="2c76254f6fc379fddfce0a7e84fb5385bb135d3e399294f6eeb6680d0365b74b"
CJK_NAME="NotoSansCJKsc-CJK.otf"
# Primary mirror first: jsDelivr answers from mainland China, GitHub often does not.
MIRRORS=(
  "https://fastly.jsdelivr.net/gh/notofonts/noto-cjk@main/Sans/OTF/SimplifiedChinese/$SOURCE_NAME"
  "https://raw.githubusercontent.com/notofonts/noto-cjk/main/Sans/OTF/SimplifiedChinese/$SOURCE_NAME"
)

force=0
case "${1:-}" in
  "") ;;
  --force) force=1 ;;
  *) printf 'Usage: %s [--force]\n' "$0" >&2; exit 2 ;;
esac

mkdir -p "$OUT_DIR"
if [[ $force -eq 0 && -f "$OUT_DIR/$CJK_NAME" ]]; then
  printf 'Preview CJK font ready: %s\n' "$OUT_DIR/$CJK_NAME"
  exit 0
fi

source_path="$OUT_DIR/$SOURCE_NAME"
if [[ $force -eq 1 || ! -f "$source_path" ]] \
  || [[ "$(shasum -a 256 "$source_path" | cut -d' ' -f1)" != "$SOURCE_SHA256" ]]; then
  downloaded=0
  for url in "${MIRRORS[@]}"; do
    printf 'Downloading %s\n' "$url"
    if curl -fsSL --max-time 300 -o "$source_path.part" "$url"; then
      downloaded=1
      break
    fi
    printf 'Mirror failed, trying the next one.\n' >&2
  done
  [[ $downloaded -eq 1 ]] || { printf 'error: every mirror failed\n' >&2; exit 1; }
  actual="$(shasum -a 256 "$source_path.part" | cut -d' ' -f1)"
  if [[ "$actual" != "$SOURCE_SHA256" ]]; then
    rm -f "$source_path.part"
    printf 'error: %s checksum mismatch (expected %s, got %s)\n' "$SOURCE_NAME" "$SOURCE_SHA256" "$actual" >&2
    exit 1
  fi
  mv "$source_path.part" "$source_path"
fi

printf 'Removing Latin glyphs so the preview keeps its platform font for Latin...\n'
uv run --no-project --with "fonttools==4.60.1" python - "$source_path" "$OUT_DIR/$CJK_NAME" <<'PYTHON'
import sys
from fontTools import subset
from fontTools.ttLib import TTFont

source, target = sys.argv[1], sys.argv[2]
options = subset.Options()
options.layout_features = ["*"]
options.name_IDs = ["*"]
options.notdef_outline = True
font = TTFont(source)
subsetter = subset.Subsetter(options=options)
subsetter.populate(unicodes=[
    *range(0x2E80, 0xA000),   # radicals, CJK punctuation, kana, unified ideographs
    *range(0xF900, 0xFB00),   # compatibility ideographs
    *range(0xFE30, 0xFE50),   # vertical and compatibility forms
    *range(0xFF00, 0xFFF0),   # fullwidth forms
])
subsetter.subset(font)
font.save(target)
PYTHON

printf 'Preview CJK font ready: %s\n' "$OUT_DIR/$CJK_NAME"
