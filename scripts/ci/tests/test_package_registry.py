from __future__ import annotations

import base64
import hashlib
import importlib.util
from io import BytesIO
import json
from pathlib import Path
import tarfile
from uuid import UUID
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
    for name in registry.NPM_PACKAGES:
        stem = name.removeprefix("@").replace("/", "-")
        archive = tmp_path / f"{stem}-{VERSION}.tgz"
        manifest = json.dumps({"name": name, "version": VERSION}).encode()
        with tarfile.open(archive, "w:gz") as tar:
            entry = tarfile.TarInfo("package/package.json")
            entry.size = len(manifest)
            tar.addfile(entry, BytesIO(manifest))
        archives.append(archive)

    digest = base64.b64encode(hashlib.sha512(archives[0].read_bytes()).digest()).decode()
    metadata = json.dumps({"dist": {"integrity": f"sha512-{digest}"}}).encode()
    def existing_packages(url: str) -> bytes | None:
        if "contracts" in url:
            return metadata
        return None if url.endswith(f"/{VERSION}") else b"{}"

    monkeypatch.setattr(registry, "remote", existing_packages)
    assert registry.missing_npm(tmp_path, VERSION) == archives[1:]

    # A name that was never published stops the release before any upload.
    monkeypatch.setattr(registry, "remote", lambda url: None if "dsh" in url else existing_packages(url))
    with pytest.raises(ValueError, match="@littlepress/dsh has never been published"):
        registry.missing_npm(tmp_path, VERSION)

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
    monkeypatch.setattr(registry, "remote", lambda url: metadata if registry.PYPI_PACKAGES[0] in url else None)

    missing = registry.missing_pypi(tmp_path, VERSION)
    assert missing[0] == sdist
    assert wheel not in missing
    assert len(missing) == 3


def test_maven_retry_stops_if_a_coordinate_is_only_partly_visible(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    archive = tmp_path / "maven.zip"
    module = registry.PACKAGE_NAMES["maven"]["multiplatform"][0]
    coordinate = registry.MAVEN_GROUP / module / VERSION
    with ZipFile(archive, "w") as bundle:
        bundle.writestr(f"{coordinate}/{module}-{VERSION}.pom", b"pom")
        bundle.writestr(f"{coordinate}/{module}-{VERSION}.jar", b"jar")
    monkeypatch.setattr(registry, "remote", lambda url: b"pom" if url.endswith(".pom") else None)

    with ZipFile(archive) as bundle, pytest.raises(ValueError, match="only partly visible"):
        registry.check_maven(bundle)


def test_maven_upload_requests_automatic_publication(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    archive = tmp_path / "maven.zip"
    pending = tmp_path / "pending.zip"
    missing = f"ai/littlepress/contracts/{VERSION}"
    artifact = f"{missing}/contracts-{VERSION}.pom"
    deployment = UUID("00000000-0000-4000-8000-000000000042")

    def portal(operation: str, query: dict, payload: Path) -> str:
        assert operation == "upload"
        assert query == {"name": f"LittlePress {VERSION}", "publishingType": "AUTOMATIC"}
        with ZipFile(payload) as bundled:
            assert set(bundled.namelist()) == {artifact, f"{artifact}.asc"}
        return str(deployment)

    monkeypatch.setattr(registry, "central_portal", portal)
    with ZipFile(archive, "w") as bundle:
        bundle.writestr(artifact, b"pom")
        bundle.writestr(f"{artifact}.asc", b"signature")
        bundle.writestr(f"ai/littlepress/runtime/{VERSION}/runtime-{VERSION}.pom", b"already public")
    with ZipFile(archive) as bundle:
        assert registry.publish_maven(bundle, {missing}, pending, VERSION) == deployment


def test_maven_resume_waits_for_portal_and_public_files(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    archive = tmp_path / "maven.zip"
    deployment = UUID("00000000-0000-4000-8000-000000000042")
    states = iter(["PUBLISHING", "PUBLISHED"])
    public = iter([None, b"pom"])

    def portal(operation: str, query: dict) -> str:
        assert operation == "status"
        assert query == {"id": str(deployment)}
        return json.dumps({"deploymentId": str(deployment), "deploymentName": f"LittlePress {VERSION}",
                           "deploymentState": next(states)})

    monkeypatch.setattr(registry, "central_portal", portal)
    monkeypatch.setattr(registry, "remote", lambda url: next(public))
    monkeypatch.setattr(registry, "sleep", lambda seconds: None)
    monkeypatch.setattr(registry, "publish_maven", lambda *_: pytest.fail("resume issued a second upload"))
    with ZipFile(archive, "w") as bundle:
        bundle.writestr(f"ai/littlepress/contracts/{VERSION}/contracts-{VERSION}.pom", b"pom")
    monkeypatch.setattr("sys.argv", [str(SCRIPT), "maven", str(archive), VERSION, "--deployment-id", str(deployment)])
    registry.main()
    assert list(states) == list(public) == []


def test_maven_bundle_includes_kotlin_resources_and_tooling_metadata(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    coordinate = registry.PACKAGE_NAMES["maven"]["multiplatform"][2] + "-iosarm64"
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


def write_tar(path: Path, files: dict[str, bytes]) -> None:
    with tarfile.open(path, "w:gz") as archive:
        for name, contents in files.items():
            entry = tarfile.TarInfo(name)
            entry.size = len(contents)
            archive.addfile(entry, BytesIO(contents))


def test_package_name_docs_match_registry_and_product_names() -> None:
    names = registry.PACKAGE_NAMES
    text = SCRIPT.with_name("README.md").read_text()
    table = text.split("## SDK package names\n\n", 1)[1].split("\n\n", 1)[0]
    cells = {value.strip(" `") for row in table.splitlines() for value in row.split("|")}
    maven = names["maven"]
    assert {f'{maven["group"]}:{name}' for name in (*maven["multiplatform"], *maven["android"])} <= cells
    assert set(names["npm"]) <= cells
    assert f'`{names["dshPlugin"]}`' in text
    assert set(registry.PYPI_PACKAGES) <= cells
    assert set(names["swiftpm"]["products"]) <= cells
    assert f'`{names["swiftpm"]["name"]}`' in text
    assert all(f'`{project["import"]}`' in text for project in names["pypi"].values())


@pytest.mark.parametrize("wrong", [None, "maven", "npm", "pypi", "swiftpm"])
def test_release_reads_actual_package_identities(tmp_path: Path, wrong: str | None) -> None:
    names = registry.PACKAGE_NAMES
    group = registry.MAVEN_GROUP_ID
    with ZipFile(tmp_path / "maven.zip", "w") as bundle:
        for coordinate in sorted(registry.COORDINATES):
            path = registry.MAVEN_GROUP / coordinate / VERSION / f"{coordinate}-{VERSION}.pom"
            artifact = "old-artifact" if wrong == "maven" else coordinate
            bundle.writestr(path.as_posix(), f"""
                <project xmlns="http://maven.apache.org/POM/4.0.0">
                  <groupId>{group}</groupId><artifactId>{artifact}</artifactId><version>{VERSION}</version>
                </project>""")

    npm = tmp_path / "npm"
    npm.mkdir()
    for name in registry.NPM_PACKAGES:
        filename = name.removeprefix("@").replace("/", "-")
        manifest = {"name": "@littlepress/old" if wrong == "npm" else name, "version": VERSION}
        write_tar(npm / f"{filename}-{VERSION}.tgz", {"package/package.json": json.dumps(manifest).encode()})

    for project in names["pypi"].values():
        name, module = project["name"], project["import"]
        directory = tmp_path / "pypi" / name
        directory.mkdir(parents=True)
        stem = f'{name.replace("-", "_")}-{VERSION}'
        metadata = f"Name: {name}\nVersion: {VERSION}\n".encode()
        with ZipFile(directory / f"{stem}-py3-none-any.whl", "w") as wheel:
            wheel.writestr(f"{stem}.dist-info/METADATA", metadata)
            wheel.writestr(f"{module}/__init__.py", b"")
        imported = "old_module" if wrong == "pypi" else module
        write_tar(directory / f"{stem}.tar.gz", {
            f"{stem}/PKG-INFO": metadata,
            f"{stem}/src/{imported}/__init__.py": b"",
        })

    (tmp_path / "SWIFTPM.json").write_text(json.dumps({
        "name": "LittlePressSDK" if wrong == "swiftpm" else names["swiftpm"]["name"],
        "products": [{"name": product} for product in names["swiftpm"]["products"]],
    }))
    if wrong is None:
        registry.verify_package_names(tmp_path, VERSION)
    else:
        error = {"maven": "Maven POM identity", "npm": "Wrong identity for",
                 "pypi": "Missing littlepress_", "swiftpm": "SwiftPM name or products"}[wrong]
        with pytest.raises(ValueError, match=error):
            registry.verify_package_names(tmp_path, VERSION)
