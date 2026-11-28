from __future__ import annotations

import base64
import hashlib
import importlib.util
from pathlib import Path
import subprocess
import sys
from types import ModuleType
from typing import Any

import pytest


HELPER = Path(__file__).parents[1] / "verify-playground-install.py"


def load_helper() -> ModuleType:
    spec = importlib.util.spec_from_file_location("littlepress_verify_playground_install", HELPER)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def integrity(value: bytes) -> str:
    digest = hashlib.sha512(value).digest()
    return "sha512-" + base64.b64encode(digest).decode("ascii")


def package_fixture(tmp_path: Path) -> dict[str, Any]:
    root = tmp_path / "package"
    web = root / "playground/web"
    packages_directory = root / "build/packages"
    web.mkdir(parents=True)
    packages_directory.mkdir(parents=True)
    renderer = packages_directory / "littlepress-renderer-web-0.2.4.tgz"
    contracts = packages_directory / "littlepress-ui-foundation-contracts-0.0.4.tgz"
    renderer.write_bytes(b"renderer-v1")
    contracts.write_bytes(b"contracts-v1")
    lock = web / "pnpm-lock.yaml"
    lock.write_text(
        "\n".join(
            [
                "packages:",
                "",
                "  '@littlepress/renderer-web@file:../../build/packages/"
                "littlepress-renderer-web-0.2.4.tgz':",
                f"    resolution: {{integrity: {integrity(b'renderer-v1')}, tarball: "
                "file:../../build/packages/littlepress-renderer-web-0.2.4.tgz}",
                "",
                "  '@littlepress/ui-foundation-contracts@file:../../build/packages/"
                "littlepress-ui-foundation-contracts-0.0.4.tgz':",
                f"    resolution: {{integrity: {integrity(b'contracts-v1')}, tarball: "
                "file:../../build/packages/littlepress-ui-foundation-contracts-0.0.4.tgz}",
                "",
            ]
        ),
        encoding="utf-8",
    )
    return {
        "lock_path": lock,
        "packages": [
            ("@littlepress/renderer-web", renderer),
            ("@littlepress/ui-foundation-contracts", contracts),
        ],
        "renderer": renderer,
    }


def git(repo: Path, *arguments: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(repo), *arguments],
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    return result.stdout.strip()


def runtime_fixture(tmp_path: Path) -> tuple[Path, str]:
    repo = tmp_path / "runtime"
    repo.mkdir()
    git(repo, "init", "-q")
    (repo / "source.txt").write_text("source\n", encoding="utf-8")
    git(repo, "add", "source.txt")
    git(
        repo,
        "-c",
        "user.name=Playground Test",
        "-c",
        "user.email=playground@example.test",
        "commit",
        "-qm",
        "fixture",
    )
    return repo, git(repo, "rev-parse", "HEAD")


def test_accepts_package_bytes_recorded_by_playground_lock(tmp_path: Path) -> None:
    helper = load_helper()
    fixture = package_fixture(tmp_path)
    helper.verify_package_lock(
        lock_path=fixture["lock_path"],
        packages=fixture["packages"],
    )


def test_rejects_changed_package_bytes_before_frozen_install_reuses_stale_modules(
    tmp_path: Path,
) -> None:
    helper = load_helper()
    fixture = package_fixture(tmp_path)
    fixture["renderer"].write_bytes(b"renderer-v2")

    with pytest.raises(ValueError, match="update the Playground lock intentionally"):
        helper.verify_package_lock(
            lock_path=fixture["lock_path"],
            packages=fixture["packages"],
        )


def test_artifact_mode_requires_clean_runtime_at_manifest_commit(tmp_path: Path) -> None:
    helper = load_helper()
    repo, head = runtime_fixture(tmp_path)
    helper.verify_runtime_source(repo_path=repo, source_commit=head)

    with pytest.raises(ValueError, match="manifest source commit"):
        helper.verify_runtime_source(repo_path=repo, source_commit="0" * 40)

    (repo / "source.txt").write_text("dirty\n", encoding="utf-8")
    with pytest.raises(ValueError, match="runtime checkout to be clean"):
        helper.verify_runtime_source(repo_path=repo, source_commit=head)


def test_symlinked_helper_still_executes_cli_validation(tmp_path: Path) -> None:
    repo, _ = runtime_fixture(tmp_path)
    helper_link = tmp_path / "verify-playground-install.py"
    helper_link.symlink_to(HELPER)

    result = subprocess.run(
        [
            sys.executable,
            str(helper_link),
            "--runtime-repo",
            str(repo),
            "--source-commit",
            "0" * 40,
        ],
        text=True,
        capture_output=True,
        check=False,
    )

    assert result.returncode == 1, result.stderr
    assert "manifest source commit" in result.stderr
