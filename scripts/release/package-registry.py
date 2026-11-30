#!/usr/bin/env python3
"""Check prepared packages and resume registry uploads from the same bytes."""

from __future__ import annotations

import argparse
import base64
from email.parser import BytesParser
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
from time import monotonic, sleep
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import urlopen
from uuid import UUID
from xml.etree import ElementTree
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile


PACKAGE_NAMES = json.loads(Path(__file__).with_name("package-names.json").read_text())
MAVEN_GROUP_ID = PACKAGE_NAMES["maven"]["group"]
MAVEN_GROUP = Path(*MAVEN_GROUP_ID.split("."))
COORDINATES = {
    f"{module}{suffix}"
    for module in PACKAGE_NAMES["maven"]["multiplatform"]
    for suffix in ("", "-android", "-jvm", "-iosarm64", "-iossimulatorarm64")
} | set(PACKAGE_NAMES["maven"]["android"])
# The DeepSeek Harness plugin is published with the SDKs but installed through `dsh plugin add`.
NPM_PACKAGES = (*PACKAGE_NAMES["npm"], PACKAGE_NAMES["dshPlugin"])
PYPI_PACKAGES = tuple(project["name"] for project in PACKAGE_NAMES["pypi"].values())
MAVEN_SIDECARS = {".asc", ".md5", ".sha1", ".sha256", ".sha512"}


def remote(url: str) -> bytes | None:
    try:
        with urlopen(url, timeout=45) as response:
            return response.read()
    except HTTPError as error:
        if error.code == 404:
            return None
        raise


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def bundle_maven(repository: Path, output: Path, version: str) -> None:
    repository = repository.resolve()
    artifacts = set()
    sidecars = set()
    referenced = set()
    for coordinate in sorted(COORDINATES):
        directory = repository / MAVEN_GROUP / coordinate / version
        stem = f"{coordinate}-{version}"
        for suffix in (".pom", ".module", "-sources.jar", "-javadoc.jar"):
            require((directory / f"{stem}{suffix}").is_file(), f"Missing {stem}{suffix}")
        main_files = list(directory.glob(f"{stem}.*"))
        require(any(file.suffix in {".aar", ".jar", ".klib"} for file in main_files),
                f"Missing Maven binary for {coordinate}")
        metadata = json.loads((directory / f"{stem}.module").read_text())
        for variant in metadata["variants"]:
            if target := variant.get("available-at"):
                referenced.add((directory / target["url"]).resolve())
            for file in variant.get("files", []):
                referenced.add((directory / file["url"]).resolve())
        for artifact in directory.iterdir():
            if not artifact.is_file() or artifact.suffix in MAVEN_SIDECARS:
                continue
            artifacts.add(artifact)
            for suffix in (".asc", ".md5", ".sha1"):
                sidecar = artifact.with_name(artifact.name + suffix)
                require(sidecar.is_file() and sidecar.stat().st_size > 0, f"Missing {sidecar.name}")
                sidecars.add(sidecar)

    missing = referenced - artifacts
    require(not missing, "Maven metadata references files outside the bundle: "
            + ", ".join(path.name for path in sorted(missing)))
    with ZipFile(output, "x", compression=ZIP_DEFLATED) as bundle:
        for file in sorted(artifacts | sidecars):
            bundle.write(file, file.relative_to(repository))


def check_maven(bundle: ZipFile, *, allow_partial: bool = False) -> set[str]:
    missing = set()
    found = set()
    for name in bundle.namelist():
        path = Path(name)
        if name.endswith("/") or path.suffix in MAVEN_SIDECARS:
            continue
        url = f"https://repo.maven.apache.org/maven2/{name}"
        if (published := remote(url)) is None:
            missing.add(path.parent.as_posix())
        else:
            require(published == bundle.read(name), f"Maven Central has different bytes for {name}")
            found.add(path.parent.as_posix())
    if not allow_partial:
        require(not (missing & found), "A Maven coordinate is only partly visible. Check its deployment status.")
    require(bool(missing or found), "The prepared Maven bundle contains no publications")
    return missing


def central_portal(operation: str, query: dict[str, str], archive: Path | None = None) -> str:
    auth = base64.b64encode(
        f"{os.environ['MAVEN_CENTRAL_USERNAME']}:{os.environ['MAVEN_CENTRAL_PASSWORD']}".encode()
    ).decode()
    command = ["curl", "--fail", "--silent", "--show-error", "--request", "POST", "--config", "-"]
    if archive is None:
        command += ["--max-time", "45"]
    else:
        command += ["--max-time", "300", "--form", f"bundle=@{archive};type=application/octet-stream"]
    command.append(f"https://central.sonatype.com/api/v1/publisher/{operation}?{urlencode(query)}")
    return subprocess.check_output(command, input=f'header = "Authorization: Bearer {auth}"\n', text=True).strip()


def publish_maven(bundle: ZipFile, missing: set[str], output: Path, version: str) -> UUID:
    with ZipFile(output, "x", compression=ZIP_DEFLATED) as subset:
        for name in bundle.namelist():
            if Path(name).parent.as_posix() in missing:
                subset.writestr(name, bundle.read(name))
    result = central_portal("upload", {"name": f"LittlePress {version}", "publishingType": "AUTOMATIC"}, output)
    deployment = UUID(result)
    print(f"Central Portal deployment ID: {deployment}", flush=True)
    return deployment


def wait_for_maven(bundle: ZipFile, version: str, deployment: UUID) -> None:
    deadline = monotonic() + 30 * 60
    while monotonic() < deadline:
        status = json.loads(central_portal("status", {"id": str(deployment)}))
        require(status["deploymentId"] == str(deployment) and status["deploymentName"] == f"LittlePress {version}",
                "The Central Portal deployment does not match this release")
        state = status["deploymentState"]
        if state == "FAILED":
            raise ValueError(f"Central Portal deployment {deployment} failed: {status.get('errors', {})}")
        if state == "PUBLISHED":
            break
        require(state in {"PENDING", "VALIDATING", "VALIDATED", "PUBLISHING"},
                f"Unexpected state for Central Portal deployment {deployment}: {state}")
        sleep(15)
    else:
        raise TimeoutError(f"Central Portal deployment {deployment} is still pending. Resume using this deployment ID.")

    while monotonic() < deadline:
        if not check_maven(bundle, allow_partial=True):
            print(f"Maven Central files match deployment {deployment}.")
            return
        sleep(30)
    raise TimeoutError(f"Maven Central is still serving partial results for {deployment}. Resume using this deployment ID.")


def checked_npm_archive(directory: Path, name: str, version: str) -> Path:
    stem = name.removeprefix("@").replace("/", "-")
    archive = directory / f"{stem}-{version}.tgz"
    with tarfile.open(archive, "r:gz") as tar:
        stream = tar.extractfile("package/package.json")
        require(stream is not None, f"Missing manifest in {archive}")
        metadata = json.load(stream)
    require((metadata["name"], metadata["version"]) == (name, version),
            f"Wrong identity for {archive.name}: expected {name}@{version}")
    return archive


def missing_npm(directory: Path, version: str) -> list[Path]:
    missing = []
    for name in NPM_PACKAGES:
        archive = checked_npm_archive(directory, name, version)
        data = remote(f"https://registry.npmjs.org/{quote(name, safe='')}/{version}")
        if data is None:
            # Trusted Publishing can only be set up on a package that exists, so the release cannot
            # publish a new name. Stop before any upload rather than leave a partial release.
            require(remote(f"https://registry.npmjs.org/{quote(name, safe='')}") is not None,
                    f"{name} has never been published to npm. Publish the reviewed {archive.name} once by hand "
                    "(scripts/release/README.md, First publish of a new npm package) and dispatch again.")
            missing.append(archive)
            continue
        digest = base64.b64encode(hashlib.sha512(archive.read_bytes()).digest()).decode()
        require(json.loads(data)["dist"]["integrity"] == f"sha512-{digest}", f"npm has different bytes for {name}")
    return missing


def pypi_archives(directory: Path, project: str) -> list[Path]:
    files = sorted((directory / project).iterdir())
    wheels = [file for file in files if file.suffix == ".whl"]
    sdists = [file for file in files if file.name.endswith(".tar.gz")]
    require(len(files) == 2 and len(wheels) == len(sdists) == 1,
            f"Expected a wheel and sdist for {project}")
    return files


def check_pypi_identity(archive: Path, project: str, module: str, version: str) -> None:
    if archive.suffix == ".whl":
        with ZipFile(archive) as wheel:
            members = wheel.namelist()
            metadata = [name for name in members if name.endswith(".dist-info/METADATA")]
            require(len(metadata) == 1, f"Expected METADATA in {archive.name}")
            require(f"{module}/__init__.py" in members, f"Missing {module} in {archive.name}")
            raw = wheel.read(metadata[0])
    else:
        with tarfile.open(archive, "r:gz") as sdist:
            members = sdist.getnames()
            metadata = [name for name in members if name.count("/") == 1 and name.endswith("/PKG-INFO")]
            require(len(metadata) == 1, f"Expected PKG-INFO in {archive.name}")
            root = metadata[0].split("/", 1)[0]
            require(f"{root}/src/{module}/__init__.py" in members,
                    f"Missing {module} in {archive.name}")
            stream = sdist.extractfile(metadata[0])
            require(stream is not None, f"Missing PKG-INFO in {archive.name}")
            raw = stream.read()
    metadata = BytesParser().parsebytes(raw)
    require((metadata["Name"], metadata["Version"]) == (project, version),
            f"Wrong identity for {archive.name}: expected {project} {version}")


def verify_package_names(directory: Path, version: str) -> None:
    with ZipFile(directory / "maven.zip") as bundle:
        poms = [name for name in bundle.namelist() if name.endswith(".pom")]
        expected = {
            (MAVEN_GROUP / name / version / f"{name}-{version}.pom").as_posix()
            for name in COORDINATES
        }
        require(len(poms) == len(expected) and set(poms) == expected,
                "Maven POM paths differ from the approved coordinates")
        for path in poms:
            pom = ElementTree.fromstring(bundle.read(path))
            identity = tuple(pom.findtext(f"{{*}}{key}") for key in ("groupId", "artifactId", "version"))
            require(identity == (MAVEN_GROUP_ID, Path(path).parent.parent.name, version),
                    f"Maven POM identity does not match its coordinate: {path}")

    npm = directory / "npm"
    archives = {checked_npm_archive(npm, name, version) for name in NPM_PACKAGES}
    require(archives == set(npm.glob("*.tgz")), "Unexpected npm tarball in the release")

    pypi = directory / "pypi"
    require({path.name for path in pypi.iterdir()} == set(PYPI_PACKAGES),
            "PyPI project directories differ from the approved names")
    for project in PACKAGE_NAMES["pypi"].values():
        for archive in pypi_archives(pypi, project["name"]):
            check_pypi_identity(archive, project["name"], project["import"], version)

    swift = json.loads((directory / "SWIFTPM.json").read_text())
    expected_swift = PACKAGE_NAMES["swiftpm"]
    products = [product["name"] for product in swift["products"]]
    require(swift["name"] == expected_swift["name"] and sorted(products) == sorted(expected_swift["products"]),
            f"SwiftPM name or products differ from the approved names: {swift['name']}, {products}")


def missing_pypi(directory: Path, version: str) -> list[Path]:
    missing = []
    for project in PYPI_PACKAGES:
        files = pypi_archives(directory, project)
        data = remote(f"https://pypi.org/pypi/{project}/{version}/json")
        published = {file["filename"]: file["digests"]["sha256"] for file in json.loads(data)["urls"]} if data else {}
        require(published.keys() <= {file.name for file in files}, f"PyPI has unexpected files for {project}")
        for file in files:
            digest = published.get(file.name)
            if digest is None:
                missing.append(file)
            else:
                require(digest == hashlib.sha256(file.read_bytes()).hexdigest(),
                        f"PyPI has different bytes for {file.name}")
    return missing


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("registry", choices=("verify-names", "bundle-maven", "maven", "npm", "pypi"))
    parser.add_argument("source", type=Path)
    parser.add_argument("version")
    parser.add_argument("--output", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--require-published", action="store_true")
    mode.add_argument("--deployment-id", type=UUID, help="Resume a Maven Central deployment by ID")
    args = parser.parse_args()

    if args.registry == "verify-names":
        verify_package_names(args.source, args.version)
    elif args.registry == "bundle-maven":
        require(args.output is not None, "A bundle output path is required")
        bundle_maven(args.source, args.output, args.version)
    elif args.registry == "maven":
        with ZipFile(args.source) as bundle:
            if args.deployment_id is not None:
                wait_for_maven(bundle, args.version, args.deployment_id)
            else:
                missing = check_maven(bundle)
                if missing:
                    require(not args.require_published, "Maven artifacts are still missing: " + ", ".join(sorted(missing)))
                    require(args.output is not None, "Supply an output path for the pending Maven bundle")
                    deployment = publish_maven(bundle, missing, args.output, args.version)
                    wait_for_maven(bundle, args.version, deployment)
    else:
        missing = (missing_npm if args.registry == "npm" else missing_pypi)(args.source, args.version)
        require(not (args.require_published and missing),
                "Registry files are still missing: " + ", ".join(file.name for file in missing))
        for file in missing:
            if args.registry == "pypi" and args.output:
                destination = args.output / file.parent.name
                destination.mkdir(parents=True, exist_ok=True)
                shutil.copy2(file, destination)
            print(file)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, BadZipFile, tarfile.TarError, ElementTree.ParseError,
            subprocess.CalledProcessError) as error:
        raise SystemExit(str(error)) from None
