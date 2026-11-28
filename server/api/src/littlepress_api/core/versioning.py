from __future__ import annotations

from functools import lru_cache
from importlib.metadata import version


@lru_cache(maxsize=1)
def load_workflow_version() -> str:
    return version("littlepress-cloud-platform")
