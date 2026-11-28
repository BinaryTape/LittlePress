"""The one shared secret: `LITTLEPRESS_TOKEN`, or one this machine keeps for itself.

Every route except `GET /health` requires it (`api.auth.require_principal`). A deployment sets
`LITTLEPRESS_TOKEN`. A developer running the studio on their own machine may leave it unset;
then the server keeps a random token in `<data dir>/token` (mode 0600), so the Playground, the
SDK examples and scripts on the same machine can read it, and a restart keeps the same token.
Such a token is only good for loopback: the server refuses to listen on any other address
unless `LITTLEPRESS_TOKEN` is set explicitly (`littlepress_api.server`).
"""

from __future__ import annotations

from dataclasses import dataclass
import ipaddress
import logging
import os
from pathlib import Path
import secrets

from littlepress_api.core.config import Settings

logger = logging.getLogger(__name__)

TOKEN_FILE_NAME = "token"
#: Shorter values are refused: a guessable token is no token. `secrets.token_urlsafe(32)`
#: gives 43 characters.
MIN_TOKEN_LENGTH = 16


@dataclass(frozen=True, slots=True)
class ResolvedToken:
    value: str
    #: The file it came from when `LITTLEPRESS_TOKEN` was not set, else None.
    path: Path | None

    @property
    def explicit(self) -> bool:
        return self.path is None


def resolve_token(settings: Settings) -> ResolvedToken:
    """The configured token, or the one kept in `<data dir>/token` (made on first use)."""
    if settings.token is not None:
        return ResolvedToken(settings.token, None)
    path = settings.data_dir / TOKEN_FILE_NAME
    existing = _read_token(path)
    if existing is not None:
        logger.info(
            "event=token.local LITTLEPRESS_TOKEN is not set; using the token kept in %s.", path
        )
        return ResolvedToken(existing, path)
    value = secrets.token_urlsafe(32)
    write_private(path, value)
    logger.warning(
        "event=token.generated LITTLEPRESS_TOKEN is not set; generated one and wrote it to %s "
        "(mode 0600). Send it as `Authorization: Bearer <token>`.",
        path,
    )
    return ResolvedToken(value, path)


def is_loopback(host: str) -> bool:
    """Whether `host` only accepts connections from this machine."""
    if host.strip().lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host.strip().strip("[]")).is_loopback
    except ValueError:
        return False


def _read_token(path: Path) -> str | None:
    try:
        value = path.read_text(encoding="utf-8").strip()
    except FileNotFoundError:
        return None
    except (OSError, UnicodeError) as exc:
        raise RuntimeError(
            f"Cannot read the token kept in {path} ({type(exc).__name__}). Fix its permissions, "
            "delete it to have a new one made, or set LITTLEPRESS_TOKEN."
        ) from exc
    if len(value) < MIN_TOKEN_LENGTH:
        raise RuntimeError(
            f"The token kept in {path} is shorter than {MIN_TOKEN_LENGTH} characters. Delete "
            "it to have a new one made, or set LITTLEPRESS_TOKEN."
        )
    return value


def write_private(path: Path, value: str) -> None:
    """Create a file readable by this user only, without a moment where it is wider.

    Also used for `<data_dir>/provider-keys.json` (`littlepress_api.local_keys.store`): the
    keys saved through a local studio are this user's secret too.
    """
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as output:
            output.write(value + "\n")
            output.flush()
            # On disk before the rename, so a crash cannot leave an empty file in its place.
            os.fsync(output.fileno())
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


__all__ = [
    "MIN_TOKEN_LENGTH",
    "ResolvedToken",
    "TOKEN_FILE_NAME",
    "is_loopback",
    "resolve_token",
    "write_private",
]
