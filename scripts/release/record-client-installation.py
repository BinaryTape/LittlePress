#!/usr/bin/env python3
"""Record and verify one already-installed LittlePress client artifact batch."""

from __future__ import annotations

import argparse
import base64
from collections.abc import Mapping, Sequence
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
import tarfile
from typing import Any
from urllib.parse import unquote, urlparse


PYTHON_PACKAGES = (
    {
        "role": "foundation-wheel",
        "distribution": "littlepress-ui-foundation",
        "module": "littlepress_foundation",
    },
    {
        "role": "python-sdk-wheel",
        "distribution": "littlepress-harness-integrations",
        "module": "littlepress_integrations",
    },
)

WEB_PACKAGES = {
    "renderer-web": {
        "package_name": "@littlepress/renderer-web",
        "export_name": ".",
    },
    "typescript-contracts": {
        "package_name": "@littlepress/ui-foundation-contracts",
        "export_name": "./contracts",
    },
}

PYTHON_PROBE = r"""
import importlib
import importlib.metadata
import json
from pathlib import Path
import sys
import sysconfig

definitions = json.loads(sys.argv[1])
packages = {}
for item in definitions:
    distribution = importlib.metadata.distribution(item["distribution"])
    direct = json.loads(distribution.read_text("direct_url.json") or "{}")
    module = importlib.import_module(item["module"])
    packages[item["role"]] = {
        "distribution": item["distribution"],
        "version": distribution.version,
        "direct_url": direct,
        "module_file": str(Path(module.__file__ or "").resolve()),
    }
print(json.dumps({
    "environment": str(Path(sys.prefix).resolve()),
    "base_environment": str(Path(sys.base_prefix).resolve()),
    "site_packages": str(Path(sysconfig.get_path("purelib")).resolve()),
    "packages": packages,
}, sort_keys=True, separators=(",", ":")))
"""

LOCK_ENTRY = re.compile(r"^  \S")
INTEGRITY = re.compile(r"\bintegrity:\s*([^,}\s]+)")
TARBALL = re.compile(r"\btarball:\s*([^,}\s]+)")
BLOCK_SIZE = 1024 * 1024


class InstallationRecordingError(ValueError):
    """The supplied installation is not the validated artifact batch."""


class UniquePathAction(argparse.Action):
    """Store an absolute path and reject duplicate CLI flags."""

    def __call__(
        self,
        parser: argparse.ArgumentParser,
        namespace: argparse.Namespace,
        values: str | Sequence[str] | None,
        option_string: str | None = None,
    ) -> None:
        if getattr(namespace, self.dest, None) is not None:
            parser.error(f"{option_string} may only be provided once")
        if not isinstance(values, str):
            parser.error(f"{option_string} requires a path")
        setattr(namespace, self.dest, Path(values).absolute())


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(BLOCK_SIZE), b""):
            digest.update(block)
    return digest.hexdigest()


def _sha512_integrity(path: Path) -> str:
    digest = hashlib.sha512()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(BLOCK_SIZE), b""):
            digest.update(block)
    encoded = base64.b64encode(digest.digest()).decode("ascii")
    return f"sha512-{encoded}"


def _inside(parent: Path, child: Path) -> bool:
    try:
        relative = child.relative_to(parent)
    except ValueError:
        return False
    return relative != Path()


def _parse_arguments(arguments: Sequence[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.set_defaults(repo=None, manifest=None, python=None, web=None, output=None)
    parser.add_argument("--repo", required=True, action=UniquePathAction)
    parser.add_argument("--manifest", required=True, action=UniquePathAction)
    parser.add_argument("--python", required=True, action=UniquePathAction)
    parser.add_argument("--web", required=True, action=UniquePathAction)
    parser.add_argument("--output", required=True, action=UniquePathAction)
    parser.add_argument("--include-contracts", action="store_true")
    return parser.parse_args(arguments)


def _validate_output_destination(output: Path) -> None:
    if output.is_symlink() or (output.exists() and not output.is_dir()):
        raise InstallationRecordingError("--output must be a real directory, not a symlink")


def _run_validator(repo: Path, manifest: Path, python: Path) -> tuple[dict[str, Any], str]:
    validator = repo / "scripts" / "validate-client-artifacts.py"
    try:
        python.stat()
        validator.stat()
        result = subprocess.run(
            [str(python), str(validator), "--repo", str(repo), str(manifest)],
            check=False,
            capture_output=True,
            text=True,
        )
    except OSError as exc:
        raise InstallationRecordingError(str(exc)) from exc
    if result.returncode != 0:
        raise InstallationRecordingError(
            result.stderr.strip() or "the shared client artifact validator failed"
        )
    normalized_text = result.stdout.strip()
    try:
        normalized = json.loads(normalized_text)
    except json.JSONDecodeError as exc:
        raise InstallationRecordingError(
            f"the shared validator returned invalid JSON: {exc}"
        ) from exc
    if not isinstance(normalized, dict):
        raise InstallationRecordingError("the shared validator returned invalid JSON: expected object")
    return normalized, normalized_text


def _file_url_path(url: str) -> Path:
    parsed = urlparse(url)
    if parsed.scheme != "file" or parsed.netloc not in {"", "localhost"}:
        raise InstallationRecordingError("installed wheel origin is not a local file URL")
    return Path(unquote(parsed.path)).resolve(strict=True)


def _inspect_python(
    python: Path,
    normalized: Mapping[str, Any],
) -> dict[str, Any]:
    try:
        result = subprocess.run(
            [str(python), "-c", PYTHON_PROBE, json.dumps(PYTHON_PACKAGES)],
            check=False,
            capture_output=True,
            text=True,
        )
    except OSError as exc:
        raise InstallationRecordingError(str(exc)) from exc
    if result.returncode != 0:
        raise InstallationRecordingError(
            result.stderr.strip() or "the installed Python package probe failed"
        )
    try:
        probe = json.loads(result.stdout)
    except json.JSONDecodeError as exc:
        raise InstallationRecordingError(
            f"the installed Python package probe returned invalid JSON: {exc}"
        ) from exc
    if not isinstance(probe, dict):
        raise InstallationRecordingError("the installed Python package probe returned invalid JSON")

    try:
        environment = Path(probe["environment"]).resolve(strict=True)
        base_environment = Path(probe["base_environment"]).resolve(strict=True)
        site_packages = Path(probe["site_packages"]).resolve(strict=True)
    except (KeyError, OSError, TypeError) as exc:
        raise InstallationRecordingError("the installed Python package probe is incomplete") from exc
    if environment == base_environment:
        raise InstallationRecordingError("--python must point to an installed virtual environment")
    if not _inside(environment, site_packages):
        raise InstallationRecordingError(
            "the provided Python site-packages is outside its virtual environment"
        )

    artifacts = normalized.get("artifacts")
    packages = probe.get("packages")
    if not isinstance(artifacts, dict) or not isinstance(packages, dict):
        raise InstallationRecordingError("missing installed Python package metadata")
    proof: dict[str, Any] = {}
    for definition in PYTHON_PACKAGES:
        role = definition["role"]
        distribution = definition["distribution"]
        installed = packages.get(role)
        artifact = artifacts.get(role)
        if not isinstance(installed, dict) or not isinstance(artifact, dict):
            raise InstallationRecordingError(f"missing {role} metadata")
        direct = installed.get("direct_url")
        if not isinstance(direct, dict):
            raise InstallationRecordingError(f"{distribution} was not installed from a wheel file")
        directory_info = direct.get("dir_info")
        url = direct.get("url")
        if (
            (isinstance(directory_info, dict) and directory_info.get("editable"))
            or not isinstance(url, str)
            or not url.startswith("file:")
        ):
            raise InstallationRecordingError(f"{distribution} was not installed from a wheel file")
        try:
            installed_from = _file_url_path(url)
            module_file = Path(installed["module_file"]).resolve(strict=True)
        except (KeyError, OSError, TypeError) as exc:
            raise InstallationRecordingError(f"{distribution} installed metadata is incomplete") from exc
        if installed_from.suffix != ".whl" or not installed_from.is_file():
            raise InstallationRecordingError(f"{distribution} direct_url is not a wheel file")
        package = artifact.get("package")
        if not isinstance(package, dict):
            raise InstallationRecordingError(f"missing {role} package identity")
        if _sha256(installed_from) != artifact.get("sha256"):
            raise InstallationRecordingError(
                f"{distribution} wheel bytes do not match the validated batch"
            )
        if installed.get("version") != package.get("version"):
            raise InstallationRecordingError(
                f"{distribution} version does not match the validated batch"
            )
        if not _inside(site_packages, module_file):
            raise InstallationRecordingError(
                f"{distribution} imported outside the provided site-packages"
            )
        proof[role] = installed
    return proof


def _yaml_key(line: str) -> str | None:
    trimmed = line.strip()
    if not trimmed.endswith(":"):
        return None
    value = trimmed[:-1]
    if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
        value = value[1:-1]
    return value


def _strip_yaml_quotes(value: str) -> str:
    if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
        return value[1:-1]
    return value


def _local_package_record(lock_text: str, package_name: str) -> dict[str, str]:
    lines = lock_text.splitlines()
    records: list[dict[str, str]] = []
    for start, line in enumerate(lines):
        if LOCK_ENTRY.match(line) is None:
            continue
        key = _yaml_key(line)
        if key is None or not key.startswith(f"{package_name}@file:"):
            continue
        for candidate in lines[start + 1 :]:
            if LOCK_ENTRY.match(candidate) is not None:
                break
            integrity_match = INTEGRITY.search(candidate)
            tarball_match = TARBALL.search(candidate)
            if integrity_match is not None and tarball_match is not None:
                records.append(
                    {
                        "integrity": _strip_yaml_quotes(integrity_match.group(1)),
                        "tarball": _strip_yaml_quotes(tarball_match.group(1)),
                    }
                )
    if len(records) != 1:
        raise InstallationRecordingError(
            f"the Web lock must contain one local archive record for {package_name}"
        )
    return records[0]


def _package_export(package_document: Mapping[str, Any], export_name: str) -> str:
    exports = package_document.get("exports")
    entry = exports.get(export_name) if isinstance(exports, dict) else None
    if isinstance(entry, str):
        return entry
    if isinstance(entry, dict):
        if isinstance(entry.get("import"), str):
            return entry["import"]
        if isinstance(entry.get("default"), str):
            return entry["default"]
    raise InstallationRecordingError(
        f"{package_document.get('name')} does not export {export_name}"
    )


def _compare_member_bytes(source: Any, installed_file: Path, package_name: str, name: str) -> None:
    with installed_file.open("rb") as installed:
        while True:
            archived_block = source.read(BLOCK_SIZE)
            installed_block = installed.read(BLOCK_SIZE)
            if archived_block != installed_block:
                raise InstallationRecordingError(
                    f"{package_name} installed {name} bytes differ from the delivery archive"
                )
            if not archived_block:
                return


def verify_installed_package(
    *,
    package_directory: Path,
    package_document: Mapping[str, Any],
    archive: Path,
) -> None:
    """Compare every ordinary archive member with the installed package bytes."""

    package_root = package_directory.resolve(strict=True)
    package_name = str(package_document.get("name"))
    try:
        with tarfile.open(archive, "r:*") as tar:
            for member in tar.getmembers():
                member_path = PurePosixPath(member.name)
                if (
                    not member.name.startswith("package/")
                    or member_path.is_absolute()
                    or ".." in member_path.parts
                    or not member_path.parts
                    or member_path.parts[0] != "package"
                ):
                    raise InstallationRecordingError(
                        f"{package_name} archive member is outside package/"
                    )
                if member.isdir():
                    continue
                if not member.isfile():
                    raise InstallationRecordingError(
                        f"{package_name} archive member is not a regular file"
                    )
                relative_path = member_path.parts[1:]
                installed_file = package_root.joinpath(*relative_path)
                current = package_root
                for part in relative_path:
                    current /= part
                    if current.is_symlink():
                        raise InstallationRecordingError(
                            f"{package_name} installed {member.name} is a symlink"
                        )
                try:
                    installed_real = installed_file.resolve(strict=True)
                except OSError as exc:
                    raise InstallationRecordingError(
                        f"{package_name} installed {member.name} is missing"
                    ) from exc
                if not _inside(package_root, installed_real) or not installed_real.is_file():
                    raise InstallationRecordingError(
                        f"{package_name} file resolved outside its installed package"
                    )
                source = tar.extractfile(member)
                if source is None:
                    raise InstallationRecordingError(
                        f"{package_name} archive member cannot be read"
                    )
                with source:
                    _compare_member_bytes(source, installed_real, package_name, member.name)
    except (OSError, tarfile.TarError) as exc:
        raise InstallationRecordingError(f"cannot read {package_name} delivery archive") from exc


def _read_json_object(path: Path, label: str) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise InstallationRecordingError(f"{label} is not valid UTF-8 JSON") from exc
    if not isinstance(value, dict):
        raise InstallationRecordingError(f"{label} must be one JSON object")
    return value


def _inspect_web(
    web: Path,
    web_roles: Sequence[str],
    normalized: Mapping[str, Any],
) -> dict[str, Any]:
    try:
        web_root = web.resolve(strict=True)
        node_modules = (web_root / "node_modules").resolve(strict=True)
        lock_path = (web_root / "pnpm-lock.yaml").resolve(strict=True)
        lock_bytes = lock_path.read_bytes()
        lock_text = lock_bytes.decode("utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise InstallationRecordingError("the installed Web workspace is incomplete") from exc
    artifacts = normalized.get("artifacts")
    if not isinstance(artifacts, dict):
        raise InstallationRecordingError("missing validated Web artifact metadata")

    packages: dict[str, Any] = {}
    for role in web_roles:
        definition = WEB_PACKAGES.get(role)
        artifact = artifacts.get(role)
        if not isinstance(definition, dict) or not isinstance(artifact, dict):
            raise InstallationRecordingError(f"missing {role} metadata")
        package_name = definition["package_name"]
        record = _local_package_record(lock_text, package_name)
        tarball = record["tarball"]
        if not tarball.startswith("file:"):
            raise InstallationRecordingError(
                f"{package_name} is not locked to a local archive"
            )
        try:
            archive = (
                lock_path.parent / unquote(tarball.removeprefix("file:"))
            ).resolve(strict=True)
        except OSError as exc:
            raise InstallationRecordingError(
                f"{package_name} lock target is not a tarball file"
            ) from exc
        if archive.suffix != ".tgz" or not archive.is_file():
            raise InstallationRecordingError(
                f"{package_name} lock target is not a tarball file"
            )
        digest = _sha256(archive)
        integrity = _sha512_integrity(archive)
        if digest != artifact.get("sha256") or integrity != record["integrity"]:
            raise InstallationRecordingError(
                f"{package_name} archive does not match the validated batch and lock"
            )

        try:
            package_directory = node_modules.joinpath(*package_name.split("/")).resolve(strict=True)
        except OSError as exc:
            raise InstallationRecordingError(f"{package_name} is not installed") from exc
        if not _inside(node_modules, package_directory):
            raise InstallationRecordingError(
                f"{package_name} resolved outside the installed node_modules"
            )
        package_document = _read_json_object(
            package_directory / "package.json", f"{package_name} package.json"
        )
        package = artifact.get("package")
        if (
            not isinstance(package, dict)
            or package_document.get("name") != package.get("name")
            or package_document.get("version") != package.get("version")
        ):
            raise InstallationRecordingError(
                f"{package_name} installed identity does not match the batch"
            )
        try:
            module_file = (
                package_directory / _package_export(package_document, definition["export_name"])
            ).resolve(strict=True)
        except OSError as exc:
            raise InstallationRecordingError(f"{package_name} exported module is missing") from exc
        if not _inside(node_modules, module_file):
            raise InstallationRecordingError(
                f"{package_name} module resolved outside node_modules"
            )
        verify_installed_package(
            package_directory=package_directory,
            package_document=package_document,
            archive=archive,
        )
        packages[role] = {
            "archive": str(archive),
            "module_file": str(module_file),
            "sha256": digest,
            "integrity": integrity,
        }
    return {
        "lock_file": {"path": str(lock_path), "sha256": hashlib.sha256(lock_bytes).hexdigest()},
        "packages": packages,
    }


def _write_proofs(output: Path, proofs: Mapping[str, str]) -> None:
    _validate_output_destination(output)
    output.mkdir(parents=True, exist_ok=True)
    _validate_output_destination(output)
    output_root = output.resolve(strict=True)
    for name, content in proofs.items():
        target = output_root / name
        temporary = output_root / f"{name}.tmp.{os.getpid()}"
        try:
            descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
                stream.write(content)
            temporary.replace(target)
        except OSError as exc:
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                pass
            raise InstallationRecordingError(f"cannot write installation proof: {name}") from exc


def main(arguments: Sequence[str] | None = None) -> int:
    options = _parse_arguments(sys.argv[1:] if arguments is None else arguments)
    try:
        _validate_output_destination(options.output)
        normalized, normalized_text = _run_validator(
            options.repo, options.manifest, options.python
        )
        python_proof = _inspect_python(options.python, normalized)
        web_roles = ["renderer-web", "typescript-contracts"] if options.include_contracts else [
            "renderer-web"
        ]
        web_proof = _inspect_web(options.web, web_roles, normalized)
        _write_proofs(
            options.output,
            {
                "validated-manifest.json": f"{normalized_text}\n",
                "python-provenance.json": f"{json.dumps(python_proof, indent=2)}\n",
                "web-provenance.json": f"{json.dumps(web_proof, indent=2)}\n",
            },
        )
    except InstallationRecordingError as exc:
        print(f"Client installation recording failed: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
