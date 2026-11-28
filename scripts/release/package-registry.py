#!/usr/bin/env python3
"""Check prepared packages and resume registry uploads from the same bytes."""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import urlopen
from uuid import UUID
from zipfile import ZIP_DEFLATED, ZipFile


COORDINATES = {
    f"{module}{suffix}"
    for module in ("sdk-export", "sdk-runtime", "sdk-renderer-compose")
    for suffix in ("", "-android", "-jvm", "-iosarm64", "-iossimulatorarm64")
} | {"sdk-aegis-android", "sdk-images-coil"}
NPM_PACKAGES = (
    "ui-foundation-contracts",
    "ui-foundation-aegis",
    "renderer-web",
    "harness-integrations",
)
PYPI_PACKAGES = ("littlepress-ui-foundation", "littlepress-harness-integrations")
MAVEN_SIDECARS = {".asc", ".md5", ".sha1", ".sha256", ".sha512"}
MAVEN_GROUP = Path("ai/littlepress/foundation")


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


def check_maven(bundle: ZipFile) -> set[str]:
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
    require(not (missing & found), "A Maven coordinate is only partly visible. Check its deployment status.")
    require(bool(missing or found), "The prepared Maven bundle contains no publications")
    return missing


def publish_maven(bundle: ZipFile, missing: set[str], output: Path, version: str) -> None:
    with ZipFile(output, "x", compression=ZIP_DEFLATED) as subset:
        for name in bundle.namelist():
            if Path(name).parent.as_posix() in missing:
                subset.writestr(name, bundle.read(name))
    auth = base64.b64encode(
        f"{os.environ['MAVEN_CENTRAL_USERNAME']}:{os.environ['MAVEN_CENTRAL_PASSWORD']}".encode()
    ).decode()
    query = urlencode({"name": f"LittlePress {version}", "publishingType": "USER_MANAGED"})
    deployment = subprocess.check_output(
        ["curl", "--fail", "--silent", "--show-error", "--max-time", "300",
         "--config", "-", "--form", f"bundle=@{output};type=application/octet-stream",
         f"https://central.sonatype.com/api/v1/publisher/upload?{query}"],
        input=f'header = "Authorization: Bearer {auth}"\n',
        text=True,
    ).strip()
    print(f"Central Portal deployment {UUID(deployment)} awaits manual publication.")


def missing_npm(directory: Path, version: str) -> list[Path]:
    missing = []
    for package in NPM_PACKAGES:
        name = f"@littlepress/{package}"
        archive = directory / f"littlepress-{package}-{version}.tgz"
        with tarfile.open(archive, "r:gz") as tar:
            stream = tar.extractfile("package/package.json")
            require(stream is not None, f"Missing manifest in {archive}")
            metadata = json.load(stream)
        require(metadata["name"] == name and metadata["version"] == version, f"Wrong identity for {archive}")
        data = remote(f"https://registry.npmjs.org/{quote(name, safe='')}/{version}")
        if data is None:
            missing.append(archive)
            continue
        digest = base64.b64encode(hashlib.sha512(archive.read_bytes()).digest()).decode()
        require(json.loads(data)["dist"]["integrity"] == f"sha512-{digest}", f"npm has different bytes for {name}")
    return missing


def missing_pypi(directory: Path, version: str) -> list[Path]:
    missing = []
    for project in PYPI_PACKAGES:
        files = sorted((directory / project).iterdir())
        require(len(files) == 2 and {file.suffix for file in files} == {".whl", ".gz"},
                f"Expected a wheel and sdist for {project}")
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
    parser.add_argument("registry", choices=("bundle-maven", "maven", "npm", "pypi"))
    parser.add_argument("source", type=Path)
    parser.add_argument("version")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--require-published", action="store_true")
    args = parser.parse_args()

    if args.registry == "bundle-maven":
        require(args.output is not None, "A bundle output path is required")
        bundle_maven(args.source, args.output, args.version)
    elif args.registry == "maven":
        with ZipFile(args.source) as bundle:
            missing = check_maven(bundle)
            if missing:
                require(not args.require_published, "Maven artifacts are still missing: " + ", ".join(sorted(missing)))
                require(args.output is not None, "Supply an output path for the pending Maven bundle")
                publish_maven(bundle, missing, args.output, args.version)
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
    except (ValueError, KeyError, OSError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error)) from None
