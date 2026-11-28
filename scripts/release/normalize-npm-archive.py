#!/usr/bin/env python3
"""Normalize the platform byte in a pnpm-produced gzip archive."""

from __future__ import annotations

import argparse
from pathlib import Path


GZIP_HEADER_SIZE = 10
GZIP_OS_OFFSET = 9
GZIP_OS_UNIX = 3


def normalize_npm_archive(archive_path: str | Path) -> None:
    path = Path(archive_path)
    with path.open("r+b") as archive:
        header = archive.read(GZIP_HEADER_SIZE)
        if (
            len(header) != GZIP_HEADER_SIZE
            or header[0] != 0x1F
            or header[1] != 0x8B
            or header[2] != 0x08
            or header[3] != 0
        ):
            raise ValueError(f"{path} is not a supported gzip archive")
        if header[GZIP_OS_OFFSET] != GZIP_OS_UNIX:
            archive.seek(GZIP_OS_OFFSET)
            if archive.write(bytes([GZIP_OS_UNIX])) != 1:
                raise OSError(f"Could not normalize {path}")


def main(arguments: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=__doc__,
        usage="%(prog)s ARCHIVE.tgz [ARCHIVE.tgz ...]",
    )
    parser.add_argument("archives", nargs="+", type=Path)
    args = parser.parse_args(arguments)
    try:
        for archive_path in args.archives:
            normalize_npm_archive(archive_path)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
