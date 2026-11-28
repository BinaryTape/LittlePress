from __future__ import annotations

import argparse
import json
from pathlib import Path

from littlepress_api.core.config import Settings
from littlepress_api.main import create_app


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    target = Path(__file__).resolve().parents[2] / "contracts" / "openapi.json"
    # A throwaway token: building the document must not generate or read this machine's own.
    app = create_app(Settings(token="openapi-export-only-0000"))
    rendered = json.dumps(app.openapi(), indent=2, sort_keys=True) + "\n"
    if args.check:
        if not target.is_file() or target.read_text(encoding="utf-8") != rendered:
            raise SystemExit(f"{target} is stale; run this exporter without --check.")
        return 0
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(rendered, encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
