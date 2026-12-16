#!/usr/bin/env python3
"""Check or write a content-hashed build freshness stamp for local and CI build scripts."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import secrets
import sys

DEFAULT_EXCLUDE_DIRS = frozenset(
    {
        ".git",
        ".gradle",
        ".mypy_cache",
        ".pytest_cache",
        ".ruff_cache",
        ".venv",
        "__pycache__",
        "node_modules",
        "target",
    }
)


def _iter_files(path: Path, exclude_dirs: frozenset[str]) -> list[tuple[str, Path]]:
    if path.is_file():
        return [(path.name, path)]
    if not path.is_dir():
        return []
    discovered: list[tuple[str, Path]] = []
    for root, dirnames, filenames in os.walk(path):
        dirnames[:] = sorted(name for name in dirnames if name not in exclude_dirs)
        root_path = Path(root)
        for filename in sorted(filenames):
            file_path = root_path / filename
            if file_path.is_file():
                rel = file_path.relative_to(path).as_posix()
                discovered.append((rel, file_path))
    return discovered


def _hash_paths(
    paths: list[Path],
    *,
    exclude_dirs: frozenset[str],
    extra_keys: list[str] | None = None,
    require_exists: bool = False,
    require_non_empty: bool = False,
) -> str | None:
    hasher = hashlib.sha256()
    for key in extra_keys or []:
        encoded = key.encode("utf-8")
        hasher.update(b"K")
        hasher.update(str(len(encoded)).encode("ascii"))
        hasher.update(b":")
        hasher.update(encoded)
        hasher.update(b"\n")

    for index, raw_path in enumerate(paths):
        path = raw_path.resolve()
        if not path.exists():
            if require_exists:
                return None
            hasher.update(f"M{index}:missing\n".encode("ascii"))
            continue
        files = _iter_files(path, exclude_dirs)
        if require_non_empty and not files:
            return None
        for rel, file_path in files:
            rel_bytes = rel.encode("utf-8")
            try:
                data = file_path.read_bytes()
            except OSError:
                if require_exists:
                    return None
                hasher.update(f"E{index}:{rel}\n".encode("utf-8"))
                continue
            hasher.update(f"F{index}:".encode("ascii"))
            hasher.update(str(len(rel_bytes)).encode("ascii"))
            hasher.update(b":")
            hasher.update(rel_bytes)
            hasher.update(b":")
            hasher.update(str(len(data)).encode("ascii"))
            hasher.update(b":")
            hasher.update(data)
            hasher.update(b"\n")
    return hasher.hexdigest()


def compute_inputs_digest(
    *,
    inputs: list[Path],
    exclude_dirs: frozenset[str],
    extra_keys: list[str],
    allow_missing_inputs: bool = False,
) -> str | None:
    return _hash_paths(
        inputs,
        exclude_dirs=exclude_dirs,
        extra_keys=extra_keys,
        require_exists=not allow_missing_inputs,
        require_non_empty=False,
    )


def compute_stamp(
    *,
    inputs: list[Path],
    outputs: list[Path],
    exclude_dirs: frozenset[str],
    extra_keys: list[str],
    allow_missing_inputs: bool = False,
    input_digest: str | None = None,
) -> dict[str, str] | None:
    outputs_hash = _hash_paths(
        outputs,
        exclude_dirs=exclude_dirs,
        require_exists=True,
        require_non_empty=True,
    )
    if outputs_hash is None:
        return None
    if input_digest is not None:
        inputs_hash: str | None = input_digest
    else:
        inputs_hash = compute_inputs_digest(
            inputs=inputs,
            exclude_dirs=exclude_dirs,
            extra_keys=extra_keys,
            allow_missing_inputs=allow_missing_inputs,
        )
    if inputs_hash is None:
        return None
    return {"schema": "1", "inputs_sha256": inputs_hash, "outputs_sha256": outputs_hash}


def check_stamp(
    *,
    stamp_path: Path,
    inputs: list[Path],
    outputs: list[Path],
    exclude_dirs: frozenset[str],
    extra_keys: list[str],
    allow_missing_inputs: bool = False,
) -> bool:
    if not stamp_path.is_file():
        return False
    try:
        recorded = json.loads(stamp_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    if not isinstance(recorded, dict):
        return False
    current = compute_stamp(
        inputs=inputs,
        outputs=outputs,
        exclude_dirs=exclude_dirs,
        extra_keys=extra_keys,
        allow_missing_inputs=allow_missing_inputs,
    )
    if current is None:
        return False
    return (
        recorded.get("schema") == current["schema"]
        and recorded.get("inputs_sha256") == current["inputs_sha256"]
        and recorded.get("outputs_sha256") == current["outputs_sha256"]
    )


def write_stamp(
    *,
    stamp_path: Path,
    inputs: list[Path],
    outputs: list[Path],
    exclude_dirs: frozenset[str],
    extra_keys: list[str],
    allow_missing_inputs: bool = False,
    input_digest: str | None = None,
) -> bool:
    current = compute_stamp(
        inputs=inputs,
        outputs=outputs,
        exclude_dirs=exclude_dirs,
        extra_keys=extra_keys,
        allow_missing_inputs=allow_missing_inputs,
        input_digest=input_digest,
    )
    if current is None:
        return False
    stamp_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = stamp_path.with_name(f"{stamp_path.name}.{os.getpid()}.{secrets.token_hex(4)}.tmp")
    tmp_path.write_text(json.dumps(current, sort_keys=True) + "\n", encoding="utf-8")
    tmp_path.replace(stamp_path)
    return True


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["check", "write", "hash-inputs"])
    parser.add_argument("--stamp", type=Path, default=None)
    parser.add_argument("--input", dest="inputs", action="append", type=Path, required=True)
    parser.add_argument("--output", dest="outputs", action="append", type=Path, default=None)
    parser.add_argument("--exclude-dir", dest="exclude_dirs", action="append", default=[])
    parser.add_argument("--extra-key", dest="extra_keys", action="append", default=[])
    parser.add_argument("--allow-missing-input", action="store_true", default=False)
    parser.add_argument(
        "--input-digest",
        default=None,
        help="Pre-build inputs SHA-256 captured via `hash-inputs` before running the build.",
    )
    args = parser.parse_args(argv)

    exclude_dirs = DEFAULT_EXCLUDE_DIRS | frozenset(args.exclude_dirs)
    if args.action == "hash-inputs":
        digest = compute_inputs_digest(
            inputs=args.inputs,
            exclude_dirs=exclude_dirs,
            extra_keys=args.extra_keys,
            allow_missing_inputs=args.allow_missing_input,
        )
        if digest is None:
            print("check-build-stamp: missing input while hashing inputs", file=sys.stderr)
            return 1
        print(digest)
        return 0

    if args.stamp is None or not args.outputs:
        parser.error("--stamp and at least one --output are required for check/write")

    if args.action == "check":
        return 0 if check_stamp(
            stamp_path=args.stamp,
            inputs=args.inputs,
            outputs=args.outputs,
            exclude_dirs=exclude_dirs,
            extra_keys=args.extra_keys,
            allow_missing_inputs=args.allow_missing_input,
        ) else 1
    if not write_stamp(
        stamp_path=args.stamp,
        inputs=args.inputs,
        outputs=args.outputs,
        exclude_dirs=exclude_dirs,
        extra_keys=args.extra_keys,
        allow_missing_inputs=args.allow_missing_input,
        input_digest=args.input_digest,
    ):
        print("check-build-stamp: missing input or output while writing stamp", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
