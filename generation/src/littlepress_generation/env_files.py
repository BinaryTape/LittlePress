from __future__ import annotations

import os
from pathlib import Path

from littlepress_generation.versioning import find_repo_root

ENV_FILE_OVERRIDE_VARIABLE = "LITTLEPRESS_ENV_FILE"
#: A directory holding one secret per file, each named after its variable (for example
#: ``LITTLEPRESS_MODEL_API_KEY``): how docker compose (``/run/secrets``) and
#: Kubernetes mount secrets. Read by every settings class through pydantic-settings'
#: ``secrets_dir``; environment variables and env files win over it.
SECRETS_DIR_VARIABLE = "LITTLEPRESS_SECRETS_DIR"


def secrets_dir() -> str | None:
    """The secrets directory ``LITTLEPRESS_SECRETS_DIR`` names, or None when it is not set."""
    value = os.environ.get(SECRETS_DIR_VARIABLE, "").strip()
    return value or None


def resolve_env_files(
    *,
    repo_root: Path | None = None,
    working_dir: Path | None = None,
    override: str | None = None,
) -> tuple[Path, ...]:
    """Env files every LittlePress service reads, lowest priority first.

    The repo-root file is anchored to the package location, not the working
    directory, so provider keys are configured once no matter which service or
    script starts the process. pydantic-settings applies the tuple in order and
    lets later entries win, so a service-local `.env` can override single values
    without copying the rest.
    """
    root = repo_root
    if root is None:
        try:
            root = find_repo_root(Path(__file__).resolve())
        except RuntimeError:
            root = None
    files = [(root / ".env").resolve()] if root is not None else []

    cwd = (working_dir if working_dir is not None else Path.cwd()).resolve()
    local = cwd / ".env"
    if local not in files:
        files.append(local)

    explicit = override if override is not None else os.environ.get(ENV_FILE_OVERRIDE_VARIABLE)
    if explicit:
        explicit_path = Path(explicit).expanduser().resolve()
        if explicit_path in files:
            files.remove(explicit_path)
        files.append(explicit_path)

    return tuple(files)
