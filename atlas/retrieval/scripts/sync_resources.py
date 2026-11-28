from __future__ import annotations

import argparse
from pathlib import Path
import shutil


FILENAMES = (
    "catalog-extension.json",
    "icon-authoring-index.json",
    "icon-semantic-index.json",
    "icon-semantic-vectors.npy",
)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Sync installable Atlas matcher resources from the canonical catalog export."
    )
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()

    atlas_root = Path(__file__).resolve().parents[2]
    source_root = atlas_root / "catalog" / "generated"
    target_root = atlas_root / "retrieval" / "src" / "littlepress_atlas" / "resources"
    for filename in FILENAMES:
        source = source_root / filename
        target = target_root / filename
        if args.check:
            if not target.is_file() or target.read_bytes() != source.read_bytes():
                raise SystemExit(f"{target} is stale; run this script without --check.")
        else:
            target_root.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
