from __future__ import annotations

import importlib.util
import io
from pathlib import Path
import subprocess
import sys
import tarfile

import pytest


SCRIPT = Path(__file__).parents[2] / "release/record-client-installation.py"
SPEC = importlib.util.spec_from_file_location("record_client_installation", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
recorder = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(recorder)


def _write_archive(source: Path, archive: Path) -> None:
    with tarfile.open(archive, "w:gz") as tar:
        for path in sorted((source / "package").rglob("*")):
            tar.add(path, arcname=path.relative_to(source).as_posix(), recursive=False)


def test_every_archived_file_must_match_including_internal_same_version_files(
    tmp_path: Path,
) -> None:
    packaged = tmp_path / "source" / "package"
    (packaged / "components").mkdir(parents=True)
    files = {
        "index.js": "export const version = '1.0';",
        "react.js": "export const surface = 'current';",
        "styles.css": ".surface { color: black; }",
        "components/actions.js": "export const action = 'current';",
    }
    for name, content in files.items():
        (packaged / name).write_text(content, encoding="utf-8")
    archive = tmp_path / "renderer.tgz"
    _write_archive(tmp_path / "source", archive)
    installed = tmp_path / "node_modules" / "renderer"
    for name, content in files.items():
        target = installed / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
    package_document = {
        "name": "@littlepress/renderer-web",
        "version": "0.1.0",
        "exports": {
            ".": "./index.js",
            "./react": "./react.js",
            "./styles.css": "./styles.css",
        },
    }
    options = {
        "package_directory": installed,
        "package_document": package_document,
        "archive": archive,
    }

    recorder.verify_installed_package(**options)
    for name, original in files.items():
        installed_file = installed / name
        installed_file.write_text(
            f"{original}\n/* older same-version install */", encoding="utf-8"
        )
        with pytest.raises(recorder.InstallationRecordingError, match="bytes differ"):
            recorder.verify_installed_package(**options)
        installed_file.write_text(original, encoding="utf-8")

    (installed / "components" / "actions.js").unlink()
    with pytest.raises(recorder.InstallationRecordingError, match="is missing"):
        recorder.verify_installed_package(**options)

    (installed / "components" / "actions.js").write_text(
        files["components/actions.js"], encoding="utf-8"
    )
    (installed / "extra.js").write_text("extra installed file", encoding="utf-8")
    recorder.verify_installed_package(**options)


@pytest.mark.parametrize("member_type", [tarfile.SYMTYPE, tarfile.LNKTYPE, tarfile.CHRTYPE])
def test_archive_rejects_non_regular_members(tmp_path: Path, member_type: bytes) -> None:
    installed = tmp_path / "installed"
    installed.mkdir()
    archive = tmp_path / "unsafe.tgz"
    with tarfile.open(archive, "w:gz") as tar:
        member = tarfile.TarInfo("package/unsafe")
        member.type = member_type
        member.linkname = "package/target"
        tar.addfile(member)
    with pytest.raises(recorder.InstallationRecordingError, match="not a regular file"):
        recorder.verify_installed_package(
            package_directory=installed,
            package_document={"name": "@littlepress/renderer-web"},
            archive=archive,
        )


def test_archive_rejects_parent_traversal(tmp_path: Path) -> None:
    installed = tmp_path / "installed"
    installed.mkdir()
    archive = tmp_path / "unsafe.tgz"
    payload = b"outside"
    with tarfile.open(archive, "w:gz") as tar:
        member = tarfile.TarInfo("package/../outside.js")
        member.size = len(payload)
        tar.addfile(member, io.BytesIO(payload))
    with pytest.raises(recorder.InstallationRecordingError, match="outside package"):
        recorder.verify_installed_package(
            package_directory=installed,
            package_document={"name": "@littlepress/renderer-web"},
            archive=archive,
        )


def test_local_package_record_reads_the_supported_inline_resolution() -> None:
    lock_text = """
packages:
  '@littlepress/renderer-web@file:../renderer.tgz':
    resolution: {integrity: sha512-cGFkZGVkLWhhc2g=, tarball: file:../renderer.tgz}
    version: 0.1.0
"""
    assert recorder._local_package_record(lock_text, "@littlepress/renderer-web") == {
        "integrity": "sha512-cGFkZGVkLWhhc2g=",
        "tarball": "file:../renderer.tgz",
    }


def test_cli_rejects_output_symlink_through_python_main(tmp_path: Path) -> None:
    output_target = tmp_path / "proof-target"
    output_target.mkdir()
    output_link = tmp_path / "proof-link"
    output_link.symlink_to(output_target, target_is_directory=True)
    result = subprocess.run(
        [
            sys.executable,
            str(SCRIPT),
            "--repo",
            str(tmp_path / "repo"),
            "--manifest",
            str(tmp_path / "manifest.json"),
            "--python",
            sys.executable,
            "--web",
            str(tmp_path / "web"),
            "--output",
            str(output_link),
        ],
        check=False,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 1
    assert result.stdout == ""
    assert result.stderr == (
        "Client installation recording failed: "
        "--output must be a real directory, not a symlink\n"
    )
    assert list(output_target.iterdir()) == []
