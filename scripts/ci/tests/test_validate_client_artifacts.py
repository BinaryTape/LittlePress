from __future__ import annotations

import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import zipfile

import pytest


REPO_ROOT = Path(__file__).resolve().parents[3]
VALIDATOR = REPO_ROOT / "scripts/release/validate-client-artifacts.py"
PACKAGES = {
    "foundation-wheel": "littlepress-ui-foundation",
    "python-sdk-wheel": "littlepress-harness-integrations",
    "typescript-contracts": "@littlepress/ui-foundation-contracts",
    "typescript-sdk": "@littlepress/harness-integrations",
    "renderer-web": "@littlepress/renderer-web",
}
# Committed legal sources, mirroring the validator: npm packages copy theirs in prepack.
LEGAL_SOURCE_DIRS = {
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
APACHE_SOURCES = (
    "ui-foundation/surface/python/licenses/APACHE-2.0.txt",
    "ui-foundation/surface/licenses/APACHE-2.0.txt",
)
WHEEL_MODULES = {
    "foundation-wheel": "littlepress_foundation",
    "python-sdk-wheel": "littlepress_integrations",
}
LICENSE_TEXT = b"Test fixture licence.\n"
NOTICE_TEXT = b"Test fixture attribution.\n"
FOUNDATION_NOTICE_TEXT = b"Test fixture attribution; see licenses/APACHE-2.0.txt.\n"
APACHE_TEXT = b"Apache License test fixture.\n"


def _git(repo: Path, *arguments: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(repo), *arguments],
        check=True,
        capture_output=True,
        text=True,
    )
    return result.stdout.strip()


def _wheel(path: Path, role: str, name: str, version: str) -> None:
    distribution = name.replace("-", "_")
    module = WHEEL_MODULES[role]
    notice = FOUNDATION_NOTICE_TEXT if role == "foundation-wheel" else NOTICE_TEXT
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr(f"{module}/LICENSE", LICENSE_TEXT)
        archive.writestr(f"{module}/NOTICE", notice)
        archive.writestr(f"{distribution}-{version}.dist-info/licenses/LICENSE", LICENSE_TEXT)
        archive.writestr(f"{distribution}-{version}.dist-info/licenses/NOTICE", notice)
        if role == "foundation-wheel":
            archive.writestr(f"{module}/licenses/APACHE-2.0.txt", APACHE_TEXT)
            archive.writestr(
                f"{distribution}-{version}.dist-info/licenses/licenses/APACHE-2.0.txt",
                APACHE_TEXT,
            )
        archive.writestr(
            f"{distribution}-{version}.dist-info/METADATA",
            f"Metadata-Version: 2.3\nName: {name}\nVersion: {version}\n",
        )


def _npm(path: Path, name: str, version: str) -> None:
    payload = json.dumps({"name": name, "version": version}).encode()
    info = tarfile.TarInfo("package/package.json")
    info.size = len(payload)
    with tarfile.open(path, "w:gz") as archive:
        archive.addfile(info, io.BytesIO(payload))
        notice = (
            FOUNDATION_NOTICE_TEXT
            if name == "@littlepress/ui-foundation-contracts"
            else NOTICE_TEXT
        )
        for legal_name, text in (("LICENSE", LICENSE_TEXT), ("NOTICE", notice)):
            legal = tarfile.TarInfo(f"package/{legal_name}")
            legal.size = len(text)
            archive.addfile(legal, io.BytesIO(text))
        if name == "@littlepress/ui-foundation-contracts":
            apache = tarfile.TarInfo("package/licenses/APACHE-2.0.txt")
            apache.size = len(APACHE_TEXT)
            archive.addfile(apache, io.BytesIO(APACHE_TEXT))


def _write_source_legal_files(repo: Path) -> None:
    for role, (license_path, notice_path) in LEGAL_SOURCE_DIRS.items():
        for relative, text in (
            (license_path, LICENSE_TEXT),
            (
                notice_path,
                FOUNDATION_NOTICE_TEXT
                if role in {"foundation-wheel", "typescript-contracts"}
                else NOTICE_TEXT,
            ),
        ):
            (repo / relative).parent.mkdir(parents=True, exist_ok=True)
            (repo / relative).write_bytes(text)
    for relative in APACHE_SOURCES:
        (repo / relative).parent.mkdir(parents=True, exist_ok=True)
        (repo / relative).write_bytes(APACHE_TEXT)


def _batch(tmp_path: Path) -> tuple[Path, Path]:
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-q")
    (repo / "source.txt").write_text("clean source\n", encoding="utf-8")
    _write_source_legal_files(repo)
    _git(repo, "add", ".")
    _git(
        repo,
        "-c",
        "user.name=Validator Test",
        "-c",
        "user.email=validator@example.test",
        "commit",
        "-qm",
        "fixture",
    )

    batch = tmp_path / "batch"
    files = batch / "files"
    files.mkdir(parents=True)
    artifacts = []
    for index, (role, name) in enumerate(PACKAGES.items()):
        version = f"1.0.{index}"
        suffix = ".whl" if role.endswith("wheel") else ".tgz"
        path = files / f"artifact-{index}{suffix}"
        if role.endswith("wheel"):
            _wheel(path, role, name, version)
        else:
            _npm(path, name, version)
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
                "source_commit": _git(repo, "rev-parse", "HEAD"),
                "source_clean": True,
                "artifacts": artifacts,
            }
        ),
        encoding="utf-8",
    )
    return repo, manifest


def _validate(repo: Path, manifest: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(VALIDATOR), "--repo", str(repo), str(manifest)],
        capture_output=True,
        text=True,
    )


def test_validator_returns_stable_role_to_path_metadata(tmp_path: Path) -> None:
    repo, manifest = _batch(tmp_path)

    result = _validate(repo, manifest)

    assert result.returncode == 0, result.stderr
    output = json.loads(result.stdout)
    assert set(output) == {"manifest", "artifacts"}
    assert set(output["artifacts"]) == set(PACKAGES)
    assert output["manifest"]["source_commit"] == _git(repo, "rev-parse", "HEAD")
    for role, package_name in PACKAGES.items():
        artifact = output["artifacts"][role]
        assert Path(artifact["path"]).is_absolute()
        assert artifact["package"]["name"] == package_name


@pytest.mark.parametrize("role", list(PACKAGES))
@pytest.mark.parametrize("missing", ["LICENSE", "NOTICE"])
def test_every_client_package_requires_its_legal_notices(
    tmp_path: Path, role: str, missing: str
) -> None:
    repo, manifest = _batch(tmp_path)
    document = json.loads(manifest.read_text())
    item = next(artifact for artifact in document["artifacts"] if artifact["role"] == role)
    path = manifest.parent / item["file"]
    if role.endswith("wheel"):
        with zipfile.ZipFile(path) as archive:
            members = {name: archive.read(name) for name in archive.namelist()}
        with zipfile.ZipFile(path, "w") as archive:
            for name, payload in members.items():
                if Path(name).name != missing:
                    archive.writestr(name, payload)
    else:
        with tarfile.open(path) as archive:
            members = [
                (member, archive.extractfile(member).read()) for member in archive.getmembers()
            ]
        with tarfile.open(path, "w:gz") as archive:
            for member, payload in members:
                if Path(member.name).name != missing:
                    archive.addfile(member, io.BytesIO(payload))
    data = path.read_bytes()
    item.update(size=len(data), sha256=hashlib.sha256(data).hexdigest())
    manifest.write_text(json.dumps(document))
    result = _validate(repo, manifest)
    assert result.returncode == 1 and f"non-empty {missing}" in result.stderr


@pytest.mark.parametrize("link", ["manifest", "files-directory"])
def test_validator_rejects_symlinks_before_resolving_batch_paths(tmp_path: Path, link: str) -> None:
    repo, manifest = _batch(tmp_path)
    if link == "manifest":
        target = manifest.with_name("real-manifest.json")
        manifest.rename(target)
        manifest.symlink_to(target.name)
    else:
        files = manifest.parent / "files"
        target = manifest.parent / "actual-files"
        files.rename(target)
        files.symlink_to(target.name, target_is_directory=True)

    result = _validate(repo, manifest)

    assert result.returncode == 1
    assert "symlink" in result.stderr


@pytest.mark.parametrize("failure", ["dirty-source", "changed-bytes", "wrong-identity"])
def test_validator_rejects_a_batch_that_cannot_prove_its_source_or_identity(
    tmp_path: Path, failure: str
) -> None:
    repo, manifest = _batch(tmp_path)
    document = json.loads(manifest.read_text(encoding="utf-8"))
    if failure == "dirty-source":
        (repo / "dirty.txt").write_text("not committed\n", encoding="utf-8")
    elif failure == "changed-bytes":
        (manifest.parent / document["artifacts"][0]["file"]).write_bytes(b"changed")
    else:
        renderer = next(item for item in document["artifacts"] if item["role"] == "renderer-web")
        path = manifest.parent / renderer["file"]
        _npm(path, "@littlepress/not-the-renderer", renderer["package"]["version"])
        data = path.read_bytes()
        renderer["size"] = len(data)
        renderer["sha256"] = hashlib.sha256(data).hexdigest()
        manifest.write_text(json.dumps(document), encoding="utf-8")

    result = _validate(repo, manifest)

    assert result.returncode == 1
    assert "Client artifact validation failed:" in result.stderr


def test_wheel_legal_files_must_use_the_exact_package_paths(tmp_path: Path) -> None:
    repo, manifest = _batch(tmp_path)
    document = json.loads(manifest.read_text(encoding="utf-8"))
    item = next(entry for entry in document["artifacts"] if entry["role"] == "foundation-wheel")
    path = manifest.parent / item["file"]
    with zipfile.ZipFile(path) as archive:
        members = {name: archive.read(name) for name in archive.namelist()}
    license_name = next(name for name in members if Path(name).name == "LICENSE")
    members[f"unexpected/{license_name}"] = members[license_name]
    with zipfile.ZipFile(path, "w") as archive:
        for name, payload in members.items():
            archive.writestr(name, payload)
    data = path.read_bytes()
    item.update(size=len(data), sha256=hashlib.sha256(data).hexdigest())
    manifest.write_text(json.dumps(document), encoding="utf-8")

    result = _validate(repo, manifest)

    assert result.returncode == 1
    assert "exact legal file paths" in result.stderr


@pytest.mark.parametrize("role", ["foundation-wheel", "typescript-contracts"])
def test_foundation_notice_reference_requires_the_apache_licence_text(
    tmp_path: Path, role: str
) -> None:
    repo, manifest = _batch(tmp_path)
    document = json.loads(manifest.read_text(encoding="utf-8"))
    item = next(entry for entry in document["artifacts"] if entry["role"] == role)
    path = manifest.parent / item["file"]
    if role.endswith("wheel"):
        with zipfile.ZipFile(path) as archive:
            members = {name: archive.read(name) for name in archive.namelist()}
        members = {
            name: payload
            for name, payload in members.items()
            if Path(name).name != "APACHE-2.0.txt"
        }
        with zipfile.ZipFile(path, "w") as archive:
            for name, payload in members.items():
                archive.writestr(name, payload)
    else:
        with tarfile.open(path) as archive:
            members = [
                (member, archive.extractfile(member).read())
                for member in archive.getmembers()
                if Path(member.name).name != "APACHE-2.0.txt"
            ]
        with tarfile.open(path, "w:gz") as archive:
            for member, payload in members:
                archive.addfile(member, io.BytesIO(payload))
    data = path.read_bytes()
    item.update(size=len(data), sha256=hashlib.sha256(data).hexdigest())
    manifest.write_text(json.dumps(document), encoding="utf-8")

    result = _validate(repo, manifest)

    assert result.returncode == 1
    assert "APACHE-2.0.txt" in result.stderr


@pytest.mark.parametrize("role", ["foundation-wheel", "python-sdk-wheel"])
def test_python_wheel_legal_copies_must_match_their_source_files(
    tmp_path: Path, role: str
) -> None:
    repo, manifest = _batch(tmp_path)
    document = json.loads(manifest.read_text(encoding="utf-8"))
    item = next(entry for entry in document["artifacts"] if entry["role"] == role)
    path = manifest.parent / item["file"]
    with zipfile.ZipFile(path) as archive:
        members = {name: archive.read(name) for name in archive.namelist()}
    for name in members:
        if Path(name).name == "LICENSE":
            members[name] = b"Different test fixture licence.\n"
    with zipfile.ZipFile(path, "w") as archive:
        for name, payload in members.items():
            archive.writestr(name, payload)
    data = path.read_bytes()
    item.update(size=len(data), sha256=hashlib.sha256(data).hexdigest())
    manifest.write_text(json.dumps(document), encoding="utf-8")

    result = _validate(repo, manifest)

    assert result.returncode == 1
    assert "must match its source legal file" in result.stderr
