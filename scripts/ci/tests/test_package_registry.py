from __future__ import annotations

import base64
import hashlib
import importlib.util
from io import BytesIO
import json
from pathlib import Path
import tarfile
from zipfile import ZipFile

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "release/package-registry.py"
SPEC = importlib.util.spec_from_file_location("littlepress_package_registry", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
registry = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(registry)
VERSION = "1.0.0"


def test_npm_retry_returns_only_missing_tarballs_in_dependency_order(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    archives = []
    for package in registry.NPM_PACKAGES:
        archive = tmp_path / f"littlepress-{package}-{VERSION}.tgz"
        manifest = json.dumps({"name": f"@littlepress/{package}", "version": VERSION}).encode()
        with tarfile.open(archive, "w:gz") as tar:
            entry = tarfile.TarInfo("package/package.json")
            entry.size = len(manifest)
            tar.addfile(entry, BytesIO(manifest))
        archives.append(archive)

    digest = base64.b64encode(hashlib.sha512(archives[0].read_bytes()).digest()).decode()
    metadata = json.dumps({"dist": {"integrity": f"sha512-{digest}"}}).encode()
    monkeypatch.setattr(registry, "remote", lambda url: metadata if "contracts" in url else None)

    assert registry.missing_npm(tmp_path, VERSION) == archives[1:]

    monkeypatch.setattr(registry, "remote", lambda url: metadata)
    with pytest.raises(ValueError, match="npm has different bytes"):
        registry.missing_npm(tmp_path, VERSION)


def test_pypi_retry_keeps_the_matching_wheel_and_selects_the_missing_sdist(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    wheel, sdist = None, None
    for project in registry.PYPI_PACKAGES:
        directory = tmp_path / project
        directory.mkdir()
        filename = project.replace("-", "_")
        paths = [directory / f"{filename}-{VERSION}.{suffix}" for suffix in ("whl", "tar.gz")]
        for path in paths:
            path.write_bytes(path.name.encode())
        if wheel is None:
            wheel, sdist = paths

    assert wheel is not None and sdist is not None
    metadata = json.dumps({"urls": [{
        "filename": wheel.name,
        "digests": {"sha256": hashlib.sha256(wheel.read_bytes()).hexdigest()},
    }]}).encode()
    monkeypatch.setattr(registry, "remote", lambda url: metadata if "ui-foundation" in url else None)

    missing = registry.missing_pypi(tmp_path, VERSION)
    assert missing[0] == sdist
    assert wheel not in missing
    assert len(missing) == 3


def test_maven_retry_stops_if_a_coordinate_is_only_partly_visible(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    archive = tmp_path / "maven.zip"
    coordinate = f"ai/littlepress/foundation/sdk-export/{VERSION}"
    with ZipFile(archive, "w") as bundle:
        bundle.writestr(f"{coordinate}/sdk-export-{VERSION}.pom", b"pom")
        bundle.writestr(f"{coordinate}/sdk-export-{VERSION}.jar", b"jar")
    monkeypatch.setattr(registry, "remote", lambda url: b"pom" if url.endswith(".pom") else None)

    with ZipFile(archive) as bundle, pytest.raises(ValueError, match="only partly visible"):
        registry.check_maven(bundle)


def test_maven_bundle_includes_kotlin_resources_and_tooling_metadata(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    coordinate = "sdk-renderer-compose-iosarm64"
    monkeypatch.setattr(registry, "COORDINATES", {coordinate})
    version_dir = tmp_path / registry.MAVEN_GROUP / coordinate / VERSION
    version_dir.mkdir(parents=True)
    stem = f"{coordinate}-{VERSION}"
    resources = f"{stem}-kotlin_resources.kotlin_resources.zip"
    tooling = f"{stem}-kotlin-tooling-metadata.json"
    files = {
        f"{stem}.pom": "pom",
        f"{stem}.module": json.dumps({"variants": [{"files": [{"url": resources}]}]}),
        f"{stem}.klib": "klib",
        f"{stem}-sources.jar": "sources",
        f"{stem}-javadoc.jar": "docs",
        resources: "resources",
        tooling: "tooling metadata",
    }
    for filename, content in files.items():
        (version_dir / filename).write_text(content)
        for suffix in (".asc", ".md5", ".sha1"):
            (version_dir / (filename + suffix)).write_text(suffix)
    output = tmp_path / "bundle.zip"
    registry.bundle_maven(tmp_path, output, VERSION)
    with ZipFile(output) as bundle:
        contents = {Path(name).name for name in bundle.namelist()}
    assert contents == {file + suffix for file in files for suffix in ("", ".asc", ".md5", ".sha1")}

    (version_dir / resources).unlink()
    incomplete = tmp_path / "incomplete.zip"
    with pytest.raises(ValueError, match="outside the bundle"):
        registry.bundle_maven(tmp_path, incomplete, VERSION)
    assert not incomplete.exists()
