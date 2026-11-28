from __future__ import annotations

from functools import lru_cache
from importlib.resources import files
import json
from typing import Any


CATALOG_EXTENSION_FILENAME = "catalog-extension.json"


@lru_cache(maxsize=1)
def load_catalog_extension() -> dict[str, Any]:
    """Load the generated Atlas component catalog bundled in this package."""

    resource = files("littlepress_atlas.resources").joinpath(CATALOG_EXTENSION_FILENAME)
    payload = json.loads(resource.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError("Atlas catalog extension must contain a JSON object.")
    return payload
