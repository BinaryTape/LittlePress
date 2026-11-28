#!/usr/bin/env python3
"""Validate one clean, five-role LittlePress client artifact batch."""

from __future__ import annotations

import argparse
from email.parser import Parser
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import tarfile
from typing import Any
import zipfile


EXPECTED_PACKAGES = {
    "foundation-wheel": "littlepress-ui-foundation",
    "python-sdk-wheel": "littlepress-harness-integrations",
    "typescript-contracts": "@littlepress/ui-foundation-contracts",
    "typescript-sdk": "@littlepress/harness-integrations",
    "renderer-web": "@littlepress/renderer-web",
}
WHEEL_ROLES = frozenset({"foundation-wheel", "python-sdk-wheel"})
# Committed source of each package's legal files. npm packages copy theirs in `prepack`
# into ignored package paths, so validation reads the tracked originals at the source
# commit, never ignored working-tree copies.
LEGAL_SOURCES: dict[str, tuple[dict[str, str], str | None]] = {
    "foundation-wheel": (
        {
            "LICENSE": "ui-foundation/surface/python/LICENSE",
            "NOTICE": "ui-foundation/surface/python/NOTICE",
            "licenses/APACHE-2.0.txt": "ui-foundation/surface/python/licenses/APACHE-2.0.txt",
        },
        "littlepress_foundation",
    ),
    "python-sdk-wheel": (
        {
            "LICENSE": "integrations/python/LICENSE",
            "NOTICE": "integrations/python/NOTICE",
        },
        "littlepress_integrations",
    ),
    "typescript-contracts": (
        {
            "LICENSE": "ui-foundation/surface/LICENSE",
            "NOTICE": "ui-foundation/surface/licenses/CONTRACTS-NOTICE",
            "licenses/APACHE-2.0.txt": "ui-foundation/surface/licenses/APACHE-2.0.txt",
        },
        None,
    ),
    "typescript-sdk": (
        {
            "LICENSE": "integrations/LICENSE",
            "NOTICE": "integrations/NOTICE",
        },
        None,
    ),
    "renderer-web": (
        {
            "LICENSE": "ui-foundation/surface/typescript/packages/renderer-web/LICENSE",
            "NOTICE": "ui-foundation/surface/typescript/packages/renderer-web/NOTICE",
        },
        None,
    ),
}
SHA256 = re.compile(r"[0-9a-f]{64}")
COMMIT = re.compile(r"[0-9a-f]{40}")


class ValidationError(ValueError):
    """The manifest, source checkout, or one artifact is not the declared batch."""


def _committed_text(repo: Path, role: str, source: str) -> bytes:
    result = subprocess.run(
        ["git", "-C", str(repo), "show", f"HEAD:{source}"],
        check=False,
        capture_output=True,
    )
    if result.returncode != 0:
        raise ValidationError(f"Cannot read committed legal file {source} for {role}.")
    return result.stdout


def _source_legal_texts(repo: Path, role: str) -> tuple[dict[str, bytes], str | None]:
    sources, module = LEGAL_SOURCES[role]
    texts = {name: _committed_text(repo, role, sources[name]) for name in ("LICENSE", "NOTICE")}
    if not texts["LICENSE"].strip() or not texts["NOTICE"].strip():
        raise ValidationError(f"Source legal files for {role} must not be empty.")
    if b"licenses/APACHE-2.0.txt" in texts["NOTICE"]:
        if "licenses/APACHE-2.0.txt" not in sources:
            raise ValidationError(f"{role} NOTICE references a licence text it does not ship.")
        texts["licenses/APACHE-2.0.txt"] = _committed_text(
            repo, role, sources["licenses/APACHE-2.0.txt"]
        )
    return texts, module


def _require_exact_legal_files(
    path: Path,
    archive_texts: dict[str, bytes],
    expected: dict[str, bytes],
) -> None:
    for required in ("LICENSE", "NOTICE"):
        required_paths = [name for name in expected if Path(name).name == required]
        if any(not archive_texts.get(name, b"").strip() for name in required_paths):
            raise ValidationError(f"{path.name} must include a non-empty {required} file.")
    legal_names = {
        name for name in archive_texts
        if Path(name).name in {"LICENSE", "NOTICE", "APACHE-2.0.txt"}
    }
    missing_apache = [
        name for name in expected
        if Path(name).name == "APACHE-2.0.txt" and name not in legal_names
    ]
    if missing_apache:
        raise ValidationError(
            f"{path.name} NOTICE references licenses/APACHE-2.0.txt, but the exact "
            "APACHE-2.0.txt archive paths are missing."
        )
    if legal_names != set(expected):
        raise ValidationError(f"{path.name} must use the exact legal file paths for its package.")
    for name, source_text in expected.items():
        if archive_texts[name] != source_text:
            raise ValidationError(f"{path.name}:{name} must match its source legal file.")


def _git(repo: Path, *arguments: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(repo), *arguments],
        check=True,
        capture_output=True,
        text=True,
    )
    return result.stdout.strip()


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _wheel_identity(repo: Path, role: str, path: Path) -> tuple[str, str]:
    try:
        with zipfile.ZipFile(path) as archive:
            metadata_files = [
                name for name in archive.namelist() if name.endswith(".dist-info/METADATA")
            ]
            if len(metadata_files) != 1:
                raise ValidationError(f"{path.name} must contain one wheel METADATA file.")
            metadata = Parser().parsestr(archive.read(metadata_files[0]).decode("utf-8"))
    except (OSError, UnicodeDecodeError, zipfile.BadZipFile) as exc:
        raise ValidationError(f"Cannot read wheel identity from {path.name}.") from exc
    name = metadata.get("Name", "")
    version = metadata.get("Version", "")
    if not name or not version:
        raise ValidationError(f"{path.name} has incomplete wheel identity metadata.")
    source_texts, module = _source_legal_texts(repo, role)
    assert module is not None
    dist_info = f"{name.replace('-', '_')}-{version}.dist-info"
    expected = {
        f"{module}/LICENSE": source_texts["LICENSE"],
        f"{module}/NOTICE": source_texts["NOTICE"],
        f"{dist_info}/licenses/LICENSE": source_texts["LICENSE"],
        f"{dist_info}/licenses/NOTICE": source_texts["NOTICE"],
    }
    if "licenses/APACHE-2.0.txt" in source_texts:
        apache = source_texts["licenses/APACHE-2.0.txt"]
        expected[f"{module}/licenses/APACHE-2.0.txt"] = apache
        expected[f"{dist_info}/licenses/licenses/APACHE-2.0.txt"] = apache
    with zipfile.ZipFile(path) as archive:
        legal_members = [
            member for member in archive.infolist()
            if not member.is_dir()
            and Path(member.filename).name in {"LICENSE", "NOTICE", "APACHE-2.0.txt"}
        ]
        if len({member.filename for member in legal_members}) != len(legal_members):
            raise ValidationError(f"{path.name} contains duplicate legal file paths.")
        _require_exact_legal_files(
            path,
            {member.filename: archive.read(member) for member in legal_members},
            expected,
        )
    return name, version


def _npm_identity(repo: Path, role: str, path: Path) -> tuple[str, str]:
    try:
        with tarfile.open(path, "r:*") as archive:
            legal_members = [
                member for member in archive.getmembers()
                if member.isfile()
                and Path(member.name).name in {"LICENSE", "NOTICE", "APACHE-2.0.txt"}
            ]
            if len({member.name for member in legal_members}) != len(legal_members):
                raise ValidationError(f"{path.name} contains duplicate legal file paths.")
            legal_texts = {}
            for legal in legal_members:
                legal_source = archive.extractfile(legal)
                if legal_source is not None:
                    legal_texts[legal.name] = legal_source.read()
            member = archive.getmember("package/package.json")
            if not member.isfile():
                raise ValidationError(f"{path.name} package.json is not a regular file.")
            source = archive.extractfile(member)
            if source is None:
                raise ValidationError(f"Cannot read package.json from {path.name}.")
            package = json.loads(source.read())
    except (OSError, KeyError, json.JSONDecodeError, tarfile.TarError) as exc:
        raise ValidationError(f"Cannot read npm identity from {path.name}.") from exc
    name = package.get("name") if isinstance(package, dict) else None
    version = package.get("version") if isinstance(package, dict) else None
    if not isinstance(name, str) or not name or not isinstance(version, str) or not version:
        raise ValidationError(f"{path.name} has incomplete npm identity metadata.")
    source_texts, _module = _source_legal_texts(repo, role)
    expected = {
        "package/LICENSE": source_texts["LICENSE"],
        "package/NOTICE": source_texts["NOTICE"],
    }
    if "licenses/APACHE-2.0.txt" in source_texts:
        expected["package/licenses/APACHE-2.0.txt"] = source_texts[
            "licenses/APACHE-2.0.txt"
        ]
    _require_exact_legal_files(
        path,
        legal_texts,
        expected,
    )
    return name, version


def validate_client_artifacts(repo: Path, manifest_path: Path) -> dict[str, Any]:
    """Return normalized batch metadata after checking source, identity, and bytes."""

    if manifest_path.is_symlink() or not manifest_path.is_file():
        raise ValidationError("Client manifest must be a regular file, not a symlink.")
    try:
        repo = repo.resolve(strict=True)
        manifest_path = manifest_path.resolve(strict=True)
    except OSError as exc:
        raise ValidationError("Source checkout or client manifest does not exist.") from exc
    if not repo.is_dir():
        raise ValidationError(f"Repository is not a directory: {repo}")

    try:
        head = _git(repo, "rev-parse", "HEAD")
        dirty = _git(repo, "status", "--porcelain", "--untracked-files=normal")
    except (OSError, subprocess.CalledProcessError) as exc:
        raise ValidationError(f"Cannot inspect source checkout: {repo}") from exc
    if dirty:
        raise ValidationError("Client artifacts require a clean source checkout.")

    try:
        document = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValidationError("Client manifest is not valid UTF-8 JSON.") from exc
    if not isinstance(document, dict):
        raise ValidationError("Client manifest must be one JSON object.")
    source_commit = document.get("source_commit")
    if (
        document.get("schema_version") != 1
        or document.get("source_clean") is not True
        or not isinstance(source_commit, str)
        or COMMIT.fullmatch(source_commit) is None
        or source_commit != head
    ):
        raise ValidationError("Client manifest must name this clean source commit.")
    artifacts = document.get("artifacts")
    if not isinstance(artifacts, list) or len(artifacts) != len(EXPECTED_PACKAGES):
        raise ValidationError("Client manifest must contain exactly five artifacts.")
    files_directory = manifest_path.parent / "files"
    if files_directory.is_symlink() or not files_directory.is_dir():
        raise ValidationError("Client artifact files directory must not be a symlink.")

    normalized: dict[str, dict[str, Any]] = {}
    seen_files: set[str] = set()
    for item in artifacts:
        if not isinstance(item, dict):
            raise ValidationError("Every client artifact entry must be one JSON object.")
        role = item.get("role")
        file_name = item.get("file")
        package = item.get("package")
        size = item.get("size")
        digest = item.get("sha256")
        if not isinstance(role, str) or role not in EXPECTED_PACKAGES or role in normalized:
            raise ValidationError(f"Unknown or duplicate client artifact role: {role!r}")
        if (
            not isinstance(file_name, str)
            or Path(file_name).parts != ("files", Path(file_name).name)
            or not re.fullmatch(r"files/[A-Za-z0-9._-]+", file_name)
            or file_name in seen_files
        ):
            raise ValidationError(f"Unsafe or duplicate client artifact path: {file_name!r}")
        if not isinstance(package, dict):
            raise ValidationError(f"Client artifact {role} has no package identity.")
        name = package.get("name")
        version = package.get("version")
        if name != EXPECTED_PACKAGES[role] or not isinstance(version, str) or not version:
            raise ValidationError(f"Client artifact {role} has the wrong package identity.")
        if not isinstance(size, int) or isinstance(size, bool) or size < 1:
            raise ValidationError(f"Client artifact {role} has an invalid size.")
        if not isinstance(digest, str) or SHA256.fullmatch(digest) is None:
            raise ValidationError(f"Client artifact {role} has an invalid SHA-256.")

        artifact_path = manifest_path.parent / file_name
        if artifact_path.is_symlink() or not artifact_path.is_file():
            raise ValidationError(f"Client artifact is missing or not a regular file: {file_name}")
        if artifact_path.stat().st_size != size or _sha256(artifact_path) != digest:
            raise ValidationError(f"Client artifact bytes changed: {file_name}")
        actual_name, actual_version = (
            _wheel_identity(repo, role, artifact_path)
            if role in WHEEL_ROLES
            else _npm_identity(repo, role, artifact_path)
        )
        if (actual_name, actual_version) != (name, version):
            raise ValidationError(f"Archive identity does not match the manifest: {file_name}")

        seen_files.add(file_name)
        normalized[role] = {
            "file": file_name,
            "path": str(artifact_path.resolve()),
            "package": {"name": name, "version": version},
            "size": size,
            "sha256": digest,
        }

    if set(normalized) != set(EXPECTED_PACKAGES):
        raise ValidationError("Client manifest does not contain the exact five artifact roles.")
    return {
        "manifest": {
            "path": str(manifest_path),
            "sha256": _sha256(manifest_path),
            "source_commit": source_commit,
        },
        "artifacts": dict(sorted(normalized.items())),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--repo", type=Path, required=True)
    arguments = parser.parse_args()
    try:
        result = validate_client_artifacts(arguments.repo, arguments.manifest)
    except ValidationError as exc:
        print(f"Client artifact validation failed: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False, sort_keys=True, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
