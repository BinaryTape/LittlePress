#!/usr/bin/env python3
"""Create an immutable version tag and publish the reviewed SDK release files."""

from __future__ import annotations

import argparse
from hashlib import sha256
import json
from pathlib import Path
import subprocess
from textwrap import dedent


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def gh(*args: str, input_text: str | None = None) -> str:
    return subprocess.check_output(["gh", *args], input=input_text, text=True)


def tag_exists(repository: str, version: str, source: str) -> bool:
    ref = f"refs/tags/{version}"
    peeled = f"{ref}^{{}}"
    output = subprocess.check_output(
        ["git", "ls-remote", f"https://github.com/{repository}.git", ref, peeled], text=True,
    )
    refs = {name: commit for commit, name in (line.split() for line in output.splitlines())}
    revision = refs.get(peeled, refs.get(ref))
    require(revision in (None, source), f"Tag {version} points at {revision}, expected {source}")
    return revision is not None


def create_tag(repository: str, version: str, source: str) -> None:
    if not tag_exists(repository, version, source):
        try:
            gh("api", "--method", "POST", f"repos/{repository}/git/refs", "--input", "-",
               input_text=json.dumps({"ref": f"refs/tags/{version}", "sha": source}))
        except subprocess.CalledProcessError:
            if not tag_exists(repository, version, source):
                raise
    require(tag_exists(repository, version, source), f"Tag {version} is missing from the public repository")


def release_notes(repository: str, version: str) -> str:
    names = json.loads(Path(__file__).with_name("package-names.json").read_text())
    maven = names["maven"]
    libraries = ", ".join(f"`{maven['group']}:{name}:{version}`" for name in maven["multiplatform"] + maven["android"])
    npm = " ".join(f"{name}@{version}" for name in names["npm"])
    pypi = " ".join(f"{project['name']}=={version}" for project in names["pypi"].values())
    swift = ", ".join(f"`{name}`" for name in names["swiftpm"]["products"])
    dsh_plugin = f"{names['dshPlugin']}@{version}"
    return dedent(f"""\
        ## Android and Kotlin Multiplatform

        Add `mavenCentral()` to your Gradle repositories and `google()` for Android dependencies.

        ```kotlin
        implementation("{maven['group']}:compose:{version}")
        ```

        The Maven artifacts in this release are {libraries}.

        ## Web and TypeScript

        Install the packages your app uses.

        ```sh
        npm install {npm}
        ```

        Import the React renderer from `@littlepress/web/react`.

        ## DeepSeek Harness

        Install the plugin into a DSH profile (`web` for DSH Web). It runs on Node 24; DSH 0.2.3-alpha.3 needs 24.22.3 or later.

        ```sh
        dsh plugin --profile web add {dsh_plugin}
        ```

        ## Python

        ```sh
        python -m pip install {pypi}
        ```

        ## SwiftPM

        In Xcode, add `https://github.com/{repository}.git` and select version `{version}`.
        In `Package.swift`, add this dependency.

        ```swift
        .package(url: "https://github.com/{repository}.git", exact: "{version}")
        ```

        Choose from {swift}.
        """)


def release_files(directory: Path) -> dict[str, Path]:
    checksums = directory / "SHA256SUMS"
    relative_paths = {line.split("  ", 1)[1] for line in checksums.read_text().splitlines()}
    files = {path.relative_to(directory).as_posix(): path for path in directory.rglob("*") if path.is_file()}
    require(files.keys() == relative_paths | {checksums.name}, "The release directory differs from SHA256SUMS")
    assets = {path.name: path for path in files.values()}
    require(len(assets) == len(files), "Release asset names must be unique")
    return assets


def missing_assets(release: dict, assets: dict[str, Path]) -> list[Path]:
    missing = assets.copy()
    for asset in release["assets"]:
        name = asset["name"]
        require(name in missing, f"Unexpected release asset: {name}")
        data = missing.pop(name).read_bytes()
        require(asset["state"] == "uploaded" and asset["size"] == len(data)
                and asset["digest"] == "sha256:" + sha256(data).hexdigest(), f"Release asset differs from rehearsal: {name}")
    return sorted(missing.values())


def get_release(repository: str, version: str) -> dict | None:
    pages = json.loads(gh("api", "--paginate", "--slurp", f"repos/{repository}/releases?per_page=100"))
    matching = [release for page in pages for release in page if release["tag_name"] == version]
    require(len(matching) <= 1, f"Multiple releases found for tag {version}")
    return matching[0] if matching else None


def publish_release(repository: str, version: str, source: str, directory: Path) -> None:
    require(tag_exists(repository, version, source), f"Tag {version} must point to the verified source")
    require((directory / "REVISION").read_text().strip() == source, "Release files have a different revision")
    assets = release_files(directory)
    notes = release_notes(repository, version)
    release = get_release(repository, version)
    if release is None:
        gh("release", "create", version, "--repo", repository, "--verify-tag", "--draft",
           "--title", f"LittlePress {version}", "--notes-file", "-", input_text=notes)
        release = get_release(repository, version)
        require(release is not None, f"GitHub Release draft for {version} is not visible yet")

    missing = missing_assets(release, assets)
    if release["draft"]:
        require(release["tag_name"] == version and release["body"] == notes,
                "The release draft has different notes or a different tag")
        if missing:
            gh("release", "upload", version, "--repo", repository, *(str(path) for path in missing))
        endpoint = f"repos/{repository}/releases/{release['id']}"
        release = json.loads(gh("api", endpoint))
        require(release["draft"] and release["tag_name"] == version and release["body"] == notes,
                "The release draft changed during upload")
        require(not missing_assets(release, assets), "The release draft is missing assets")
        require(tag_exists(repository, version, source), f"Tag {version} changed during upload")
        release = json.loads(gh("api", "--method", "PATCH", endpoint, "--input", "-",
                                input_text=json.dumps({"tag_name": version, "draft": False})))
    require(release["tag_name"] == version and not release["draft"] and release["published_at"] is not None
            and not missing_assets(release, assets), "The public release is missing files or references the wrong tag")
    print(f"Published GitHub Release: {release['html_url']}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("tag-state", "create-tag", "publish"))
    parser.add_argument("repository")
    parser.add_argument("version")
    parser.add_argument("source")
    parser.add_argument("--files", type=Path)
    args = parser.parse_args()
    if args.operation == "tag-state":
        print("present" if tag_exists(args.repository, args.version, args.source) else "missing")
    elif args.operation == "create-tag":
        create_tag(args.repository, args.version, args.source)
    else:
        require(args.files is not None, "Supply the reviewed release directory with --files")
        publish_release(args.repository, args.version, args.source, args.files)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error)) from None
