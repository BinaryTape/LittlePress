from __future__ import annotations

import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import time
import zipfile

import pytest


REPO_ROOT = Path(__file__).resolve().parents[3]
PACKAGES = {
    "foundation-wheel": "littlepress-contracts",
    "python-sdk-wheel": "littlepress-integrations",
    "typescript-contracts": "@littlepress/contracts",
    "typescript-sdk": "@littlepress/integrations",
    "renderer-web": "@littlepress/web",
}
# The packaged example pins the renderer only when its locked dependencies match the tarball's.
_RENDERER_MANIFEST = json.loads(
    (REPO_ROOT / "ui-foundation/surface/typescript/packages/renderer-web/package.json").read_text(
        encoding="utf-8"
    )
)
RENDERER_DEPENDENCIES = {
    field: _RENDERER_MANIFEST[field]
    for field in ("dependencies", "optionalDependencies", "peerDependencies")
    if field in _RENDERER_MANIFEST
}
# Committed legal sources read by the validator; npm packages copy theirs in prepack.
LEGAL_SOURCES = {
    "foundation-wheel": ("ui-foundation/surface/python/LICENSE", "ui-foundation/surface/python/NOTICE"),
    "python-sdk-wheel": (
        "integrations/python/LICENSE",
        "integrations/python/NOTICE",
    ),
    "typescript-contracts": ("ui-foundation/surface/LICENSE", "ui-foundation/surface/licenses/CONTRACTS-NOTICE"),
    "typescript-sdk": ("integrations/LICENSE", "integrations/NOTICE"),
    "renderer-web": (
        "ui-foundation/surface/typescript/packages/renderer-web/LICENSE",
        "ui-foundation/surface/typescript/packages/renderer-web/NOTICE",
    ),
}
WHEEL_MODULES = {
    "foundation-wheel": "littlepress_contracts",
    "python-sdk-wheel": "littlepress_integrations",
}


def _run(*arguments: str | Path, cwd: Path | None = None) -> str:
    result = subprocess.run(
        [str(argument) for argument in arguments],
        cwd=cwd,
        check=True,
        capture_output=True,
        text=True,
    )
    return result.stdout.strip()


def _write_executable(path: Path, source: str) -> None:
    path.write_text(source, encoding="utf-8")
    path.chmod(0o755)


def _init_repo(repo: Path) -> None:
    _run("git", "init", "-q", repo)
    _run("git", "-C", repo, "add", ".")
    _run(
        "git",
        "-C",
        repo,
        "-c",
        "user.name=Builder Test",
        "-c",
        "user.email=builder@example.test",
        "commit",
        "-qm",
        "fixture",
    )


def _write_legal_sources(repo: Path) -> None:
    for role, (license_path, notice_path) in LEGAL_SOURCES.items():
        wheel = role.endswith("wheel")
        for relative, text in (
            (license_path, "Fixture licence." if wheel else "Fixture legal text."),
            (notice_path, "Fixture notice." if wheel else "Fixture legal text."),
        ):
            (repo / relative).parent.mkdir(parents=True, exist_ok=True)
            (repo / relative).write_text(text, encoding="utf-8")


def _npm(path: Path, name: str, version: str, **fields: object) -> None:
    payload = json.dumps({"name": name, "version": version, **fields}, sort_keys=True).encode()
    output = io.BytesIO()
    with gzip.GzipFile(fileobj=output, mode="wb", mtime=0) as compressed:
        with tarfile.open(fileobj=compressed, mode="w") as archive:
            info = tarfile.TarInfo("package/package.json")
            info.size = len(payload)
            info.mtime = 0
            archive.addfile(info, io.BytesIO(payload))
            for name in ("LICENSE", "NOTICE"):
                text = b"Fixture legal text."
                legal = tarfile.TarInfo(f"package/{name}")
                legal.size = len(text)
                archive.addfile(legal, io.BytesIO(text))
    path.write_bytes(output.getvalue())


def _client_batch(batch: Path, source_commit: str) -> Path:
    files = batch / "files"
    files.mkdir(parents=True)
    artifacts = []
    for index, (role, name) in enumerate(PACKAGES.items()):
        version = f"1.0.{index}"
        path = files / f"artifact-{index}.{'whl' if role.endswith('wheel') else 'tgz'}"
        if role.endswith("wheel"):
            distribution = name.replace("-", "_")
            module = WHEEL_MODULES[role]
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr(f"{module}/LICENSE", "Fixture licence.")
                archive.writestr(f"{module}/NOTICE", "Fixture notice.")
                archive.writestr(
                    f"{distribution}-{version}.dist-info/licenses/LICENSE",
                    "Fixture licence.",
                )
                archive.writestr(
                    f"{distribution}-{version}.dist-info/licenses/NOTICE",
                    "Fixture notice.",
                )
                archive.writestr(
                    f"{distribution}-{version}.dist-info/METADATA",
                    f"Metadata-Version: 2.3\nName: {name}\nVersion: {version}\n",
                )
        else:
            _npm(path, name, version, **(RENDERER_DEPENDENCIES if role == "renderer-web" else {}))
        data = path.read_bytes()
        artifacts.append(
            {
                "role": role,
                "file": f"files/{path.name}",
                "package": {"name": name, "version": version},
                "size": len(data),
                "sha256": hashlib.sha256(data).hexdigest(),
            }
        )
    manifest = batch / "client-manifest.json"
    manifest.write_text(
        json.dumps(
            {
                "schema_version": 1,
                "source_commit": source_commit,
                "source_clean": True,
                "artifacts": artifacts,
            }
        ),
        encoding="utf-8",
    )
    return manifest


def test_renderer_pack_builds_workspace_dependencies_from_a_clean_checkout(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    scripts = repo / "scripts/release"
    workspace = repo / "ui-foundation/surface/typescript"
    scripts.mkdir(parents=True)
    workspace.mkdir(parents=True)
    for name in ("pack-renderer-web.sh", "normalize-npm-archive.py"):
        shutil.copy2(REPO_ROOT / "scripts/release" / name, scripts / name)
    shutil.copy2(REPO_ROOT / ".python-version", repo / ".python-version")
    pin = json.loads((REPO_ROOT / "ui-foundation/surface/typescript/package.json").read_text("utf-8"))
    (workspace / "package.json").write_text(
        json.dumps({"private": True, "packageManager": pin["packageManager"]}), encoding="utf-8"
    )
    (workspace / "pnpm-workspace.yaml").write_text("packages:\n  - packages/*\n", encoding="utf-8")
    for name, package in (
        ("contracts", {"name": "@littlepress/contracts", "version": "0.0.4"}),
        (
            "renderer-web",
            {
                "name": "@littlepress/web",
                "version": "0.2.4",
                "devDependencies": {"@littlepress/contracts": "workspace:0.0.4"},
            },
        ),
    ):
        directory = workspace / "packages" / name
        directory.mkdir(parents=True)
        (directory / "package.json").write_text(
            json.dumps(
                {
                    **package,
                    "private": True,
                    "files": ["dist"],
                    "scripts": {"build": "node build.mjs"},
                }
            ),
            encoding="utf-8",
        )
        # The consumer must read the dependency's build output, as the real renderer does.
        dependency = (
            "readFileSync('../contracts/dist/index.js');\n" if name == "renderer-web" else ""
        )
        (directory / "build.mjs").write_text(
            "import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';\n"
            + dependency
            + "mkdirSync('dist', { recursive: true });\nwriteFileSync('dist/index.js', 'export const ready = true;');\n",
            encoding="utf-8",
        )
    _run("corepack", "pnpm", "--dir", workspace, "install", "--lockfile-only")

    _run(scripts / "pack-renderer-web.sh", cwd=repo)

    archive = repo / "build/packages/littlepress-web-0.2.4.tgz"
    with tarfile.open(archive) as package:
        assert package.extractfile("package/dist/index.js").read() == b"export const ready = true;"
    assert (workspace / "packages/contracts/dist/index.js").is_file()


def test_client_builder_reserves_the_write_once_output_before_building(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    (repo / "scripts/release").mkdir(parents=True)
    (repo / "ui-foundation/surface/typescript/packages/contracts").mkdir(parents=True)
    renderer = repo / "ui-foundation/surface/typescript/packages/renderer-web"
    renderer.mkdir()
    (renderer / "package.json").write_text(
        json.dumps({"name": "@littlepress/web", "version": "0.2.4"}),
        encoding="utf-8",
    )
    (repo / "integrations/typescript").mkdir(parents=True)
    (repo / "ui-foundation/surface/python").mkdir(parents=True)
    (repo / "integrations/python").mkdir(parents=True)
    _write_legal_sources(repo)
    for name in [
        "build-client-artifacts.sh",
        "normalize-npm-archive.py",
        "pack-renderer-web.sh",
        "validate-client-artifacts.py",
    ]:
        shutil.copy2(REPO_ROOT / "scripts/release" / name, repo / "scripts/release" / name)
    shutil.copy2(REPO_ROOT / ".python-version", repo / ".python-version")
    (repo / "integrations/typescript/package.json").write_text(
        json.dumps(
            {
                "name": "@littlepress/integrations",
                "version": "0.0.2",
                "dependencies": {"@littlepress/contracts": "0.0.4"},
                "devDependencies": {"typescript": "5.8.3"},
            }
        ),
        encoding="utf-8",
    )
    (repo / "ui-foundation/surface/typescript/package.json").write_text(
        json.dumps({"devDependencies": {"typescript": "5.8.3"}}), encoding="utf-8"
    )
    (repo / ".gitignore").write_text("build/\nnode_modules/\ndist/\n", encoding="utf-8")
    _init_repo(repo)

    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    marker = tmp_path / "uv-started"
    release = tmp_path / "continue"
    _write_executable(
        fake_bin / "uv",
        """#!/usr/bin/env python3
import os
from pathlib import Path
import sys
import time
import zipfile

args = sys.argv[1:]
if args[:2] == ["python", "find"]:
    print(sys.executable)
    raise SystemExit(0)
out = Path(args[args.index("--out-dir") + 1])
directory = args[args.index("--directory") + 1]
marker = Path(os.environ["LP_TEST_MARKER"])
release = Path(os.environ["LP_TEST_RELEASE"])
if not marker.exists():
    marker.write_text("started")
    while not release.exists():
        time.sleep(0.01)
if os.environ.get("LP_TEST_FAIL") == "1":
    raise SystemExit(23)
name = "littlepress-contracts" if "ui-foundation/surface/python" in directory else "littlepress-integrations"
filename = name.replace("-", "_") + "-0.0.1-py3-none-any.whl"
out.mkdir(parents=True, exist_ok=True)
with zipfile.ZipFile(out / filename, "w") as archive:
    distribution = name.replace("-", "_")
    module = "littlepress_contracts" if name == "littlepress-contracts" else "littlepress_integrations"
    archive.writestr(f"{module}/LICENSE", "Fixture licence.")
    archive.writestr(f"{module}/NOTICE", "Fixture notice.")
    archive.writestr(f"{distribution}-0.0.1.dist-info/licenses/LICENSE", "Fixture licence.")
    archive.writestr(f"{distribution}-0.0.1.dist-info/licenses/NOTICE", "Fixture notice.")
    archive.writestr(
        f"{distribution}-0.0.1.dist-info/METADATA",
        f"Metadata-Version: 2.3\\nName: {name}\\nVersion: 0.0.1\\n",
    )
""",
    )
    _write_executable(
        fake_bin / "corepack",
        """#!/usr/bin/env python3
import gzip
import io
import json
from pathlib import Path
import sys
import tarfile

args = sys.argv[1:]
directory = Path(args[args.index("--dir") + 1]) if "--dir" in args else Path.cwd()
if "install" in args:
    tsc = directory / "node_modules/typescript/bin/tsc"
    tsc.parent.mkdir(parents=True, exist_ok=True)
    tsc.write_text("require('fs').mkdirSync('dist', {recursive: true});\\n")
elif "list" in args:
    print(json.dumps([{"name": "@littlepress/integrations", "dependencies": {
        "@littlepress/contracts": {"from": "@littlepress/contracts"}
    }}]))
elif "pack" in args:
    destination = Path(args[args.index("--pack-destination") + 1])
    destination.mkdir(parents=True, exist_ok=True)
    if "@littlepress/contracts" in args:
        name, version, filename = "@littlepress/contracts", "0.0.4", "contracts-0.0.4.tgz"
    elif "@littlepress/web" in args:
        name, version, filename = "@littlepress/web", "0.2.4", "littlepress-web-0.2.4.tgz"
    else:
        name, version, filename = "@littlepress/integrations", "0.0.2", "harness-0.0.2.tgz"
    payload = json.dumps({"name": name, "version": version}, sort_keys=True).encode()
    output = io.BytesIO()
    with gzip.GzipFile(fileobj=output, mode="wb", mtime=0) as compressed:
        with tarfile.open(fileobj=compressed, mode="w") as archive:
            info = tarfile.TarInfo("package/package.json")
            info.size = len(payload)
            info.mtime = 0
            archive.addfile(info, io.BytesIO(payload))
            for legal_name in ("LICENSE", "NOTICE"):
                legal_text = b"Fixture legal text."
                legal = tarfile.TarInfo(f"package/{legal_name}")
                legal.size = len(legal_text)
                archive.addfile(legal, io.BytesIO(legal_text))
    (destination / filename).write_bytes(output.getvalue())
""",
    )

    output = tmp_path / "client-output"
    environment = os.environ.copy()
    environment["PATH"] = f"{fake_bin}:{environment['PATH']}"
    environment["LP_TEST_MARKER"] = str(marker)
    environment["LP_TEST_RELEASE"] = str(release)
    process = subprocess.Popen(
        [str(repo / "scripts/release/build-client-artifacts.sh"), str(output)],
        cwd=repo,
        env=environment,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    deadline = time.monotonic() + 10
    while not marker.exists() and process.poll() is None and time.monotonic() < deadline:
        time.sleep(0.01)
    assert marker.exists(), process.stderr.read() if process.stderr else "builder exited early"

    with pytest.raises(FileExistsError):
        output.mkdir()
    release.write_text("continue", encoding="utf-8")
    stdout, stderr = process.communicate(timeout=30)

    assert process.returncode == 0, stderr
    assert (output / "client-manifest.json").is_file(), stdout
    assert not (output / "artifacts").exists()

    failed_output = tmp_path / "failed-client-output"
    failed_marker = tmp_path / "failed-uv-started"
    failed_release = tmp_path / "failed-continue"
    failed_release.write_text("continue", encoding="utf-8")
    environment["LP_TEST_MARKER"] = str(failed_marker)
    environment["LP_TEST_RELEASE"] = str(failed_release)
    environment["LP_TEST_FAIL"] = "1"
    failed = subprocess.run(
        [str(repo / "scripts/release/build-client-artifacts.sh"), str(failed_output)],
        cwd=repo,
        env=environment,
        capture_output=True,
        text=True,
    )

    assert failed.returncode == 23
    assert not failed_output.exists()


def test_onprem_builder_archives_only_committed_example_files(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    scripts = repo / "scripts/release"
    example = repo / "integrations/examples/web-python-service"
    bundle = repo / "server/infra/onprem/bundle"
    scripts.mkdir(parents=True)
    example.mkdir(parents=True)
    bundle.mkdir(parents=True)
    shutil.copy2(REPO_ROOT / "scripts/release/build-onprem-package.sh", scripts)
    shutil.copy2(REPO_ROOT / "scripts/release/validate-client-artifacts.py", scripts)
    (scripts / "onprem").mkdir()
    (scripts / "onprem/package_examples.py").write_text("print({})\n", encoding="utf-8")
    shutil.copy2(REPO_ROOT / "scripts/release/onprem/pin_example_renderer.py", scripts / "onprem")
    (example / "tracked.txt").write_text("tracked\n", encoding="utf-8")
    shutil.copytree(
        REPO_ROOT / "integrations/examples/web-python-service/frontend",
        example / "frontend",
        ignore=shutil.ignore_patterns("node_modules", "dist", "*.tsbuildinfo"),
    )
    (bundle / "README.md").write_text("bundle\n", encoding="utf-8")
    fixture = repo / "server/api/tests/fixtures/widget-request.json"
    fixture.parent.mkdir(parents=True)
    fixture.write_text('{"request_id": "test-widget"}\n', encoding="utf-8")
    _write_legal_sources(repo)
    (repo / ".gitignore").write_text("logs/\n.vite/\ncoverage/\n", encoding="utf-8")
    _init_repo(repo)
    commit = _run("git", "-C", repo, "rev-parse", "HEAD")
    for relative in ["logs/request.json", ".vite/cache.bin", "coverage/index.html"]:
        path = example / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("ignored output\n", encoding="utf-8")

    manifest = _client_batch(tmp_path / "client-batch", commit)
    fake_bin = tmp_path / "docker-bin"
    fake_bin.mkdir()
    _write_executable(
        fake_bin / "docker",
        """#!/usr/bin/env python3
from pathlib import Path
import json
import sys

args = sys.argv[1:]
if args[:2] == ["image", "inspect"]:
    if "--format" in args:
        template = args[args.index("--format") + 1]
        print("linux/amd64" if "Architecture" in template else "sha256:" + "a" * 64)
    else:
        print(json.dumps([{"Config": {"Env": ["PG_VERSION=16.10"]}}]))
elif args and args[0] == "run":
    print("validated" if "-c" in args else "{}")
elif args and args[0] == "save":
    import io, tarfile
    output = Path(args[args.index("--output") + 1])
    output.parent.mkdir(parents=True, exist_ok=True)
    # A minimal `docker save` archive: the classic store's config digest equals the inspected
    # ID above; the containerd store would report the index's manifest digest.
    members = {
        "manifest.json": json.dumps([{"Config": "blobs/sha256/" + "a" * 64}]),
        "index.json": json.dumps({"manifests": [{"digest": "sha256:" + "c" * 64}]}),
    }
    with tarfile.open(output, "w") as archive:
        for name, text in members.items():
            data = text.encode()
            info = tarfile.TarInfo(name)
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
""",
    )
    output = tmp_path / "onprem"
    environment = os.environ.copy()
    environment["PATH"] = f"{fake_bin}:{environment['PATH']}"
    result = subprocess.run(
        [str(scripts / "build-onprem-package.sh"), "test", str(output), str(manifest)],
        cwd=repo,
        env=environment,
        capture_output=True,
        text=True,
    )

    assert result.returncode == 0, result.stderr
    packaged = output / "littlepress-server-test-linux-amd64/examples/web-python-service"
    assert (packaged / "tracked.txt").read_text(encoding="utf-8") == "tracked\n"
    # The packaged frontend installs the bundled renderer; the source example keeps the registry.
    renderer = next(
        item["file"]
        for item in json.loads(manifest.read_text(encoding="utf-8"))["artifacts"]
        if item["role"] == "renderer-web"
    )
    spec = f"file:../../../client/{renderer}"
    assert f'"@littlepress/web": "{spec}"' in (
        packaged / "frontend/pnpm-workspace.yaml"
    ).read_text(encoding="utf-8")
    packaged_lock = (packaged / "frontend/pnpm-lock.yaml").read_text(encoding="utf-8")
    assert f"overrides:\n  '@littlepress/web': {spec}\n" in packaged_lock
    assert f"tarball: {spec}}}" in packaged_lock
    assert "overrides:" not in (example / "frontend/pnpm-workspace.yaml").read_text(
        encoding="utf-8"
    )
    assert not (packaged / "logs").exists()
    assert not (packaged / ".vite").exists()
    assert not (packaged / "coverage").exists()
    # Both identities come from the saved archive, so either Docker image store can install it.
    package_manifest = json.loads(
        (output / "littlepress-server-test-linux-amd64/manifest.json").read_text(encoding="utf-8")
    )
    assert set(package_manifest["images"]) == {"api"}, "the package ships no database image"
    assert package_manifest["images"]["api"]["id"] == "sha256:" + "a" * 64
    assert package_manifest["images"]["api"]["manifest_digest"] == "sha256:" + "c" * 64
    package_root = output / "littlepress-server-test-linux-amd64"
    assert (package_root / "examples/widget.json").read_bytes() == fixture.read_bytes()
    assert sorted(path.name for path in (package_root / "images").iterdir()) == ["api.tar"]
    assert (package_root / "images.env").read_text(encoding="utf-8").splitlines() == [
        "LP_API_IMAGE=littlepress-api:onprem-test-amd64"
    ]
