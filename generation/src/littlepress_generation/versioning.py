from __future__ import annotations

from functools import lru_cache
from importlib.metadata import version
from pathlib import Path

_REPOSITORY_MARKER = "docs/architecture/module-boundaries.toml"


def find_repo_root(start_path: Path) -> Path:
    for candidate in (start_path, *start_path.parents):
        if (candidate / _REPOSITORY_MARKER).is_file():
            return candidate
    raise RuntimeError(f"Unable to locate repo root from {start_path}.")


@lru_cache(maxsize=1)
def load_workflow_version() -> str:
    return version("littlepress-generation-core")
