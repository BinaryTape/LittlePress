from __future__ import annotations

import importlib.util
import io
import json
from pathlib import Path
import shutil
import tarfile

import pytest


REPO_ROOT = Path(__file__).resolve().parents[3]
FRONTEND = REPO_ROOT / "integrations/examples/web-python-service/frontend"
SCRIPT = REPO_ROOT / "scripts/release/onprem/pin_example_renderer.py"
SPEC = importlib.util.spec_from_file_location("littlepress_pin_example_renderer", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
tool = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(tool)

RENDERER = json.loads(
    (REPO_ROOT / "ui-foundation/surface/typescript/packages/renderer-web/package.json").read_text(
        encoding="utf-8"
    )
)


def _bundle(tmp_path: Path, manifest: dict[str, object] | None) -> tuple[Path, Path]:
    frontend = tmp_path / "examples/web-python-service/frontend"
    frontend.mkdir(parents=True)
    for name in ("package.json", "pnpm-workspace.yaml", "pnpm-lock.yaml"):
        shutil.copy2(FRONTEND / name, frontend)
    tarball = tmp_path / "client/files/littlepress-web-2.0.0.tgz"
    tarball.parent.mkdir(parents=True)
    with tarfile.open(tarball, "w:gz") as archive:
        members = {"package/README.md": b"renderer\n"}
        if manifest is not None:
            members["package/package.json"] = json.dumps(manifest).encode()
        for name, data in members.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
    return frontend, tarball


def _renderer_manifest(**overrides: object) -> dict[str, object]:
    manifest: dict[str, object] = {"name": "@littlepress/web", "version": "2.0.0"}
    for field in ("dependencies", "optionalDependencies", "peerDependencies"):
        if field in RENDERER:
            manifest[field] = RENDERER[field]
    return {**manifest, **overrides}


def _snapshot(frontend: Path) -> dict[str, bytes]:
    return {path.name: path.read_bytes() for path in frontend.iterdir()}


def test_pins_only_the_renderer_entries(tmp_path: Path) -> None:
    frontend, tarball = _bundle(tmp_path, _renderer_manifest())
    before = (frontend / "pnpm-lock.yaml").read_text(encoding="utf-8")

    tool.pin(frontend, tarball)

    spec = "file:../../../client/files/littlepress-web-2.0.0.tgz"
    workspace = (frontend / "pnpm-workspace.yaml").read_text(encoding="utf-8")
    lock = (frontend / "pnpm-lock.yaml").read_text(encoding="utf-8")
    assert f'overrides:\n  "@littlepress/web": "{spec}"\n' in workspace
    assert f"overrides:\n  '@littlepress/web': {spec}\n" in lock
    assert f"tarball: {spec}}}\n    version: 2.0.0\n" in lock
    after = set(lock.splitlines())
    removed = [line for line in before.splitlines() if line not in after]
    # Only the importer, package and snapshot lines of the renderer itself change.
    kinds = sorted(
        "key" if line.startswith("  '@littlepress/web@") else line.split(":")[0].strip()
        for line in removed
    )
    assert kinds == ["key", "key", "resolution", "specifier", "version"]


def _split_documents(lock: str) -> tuple[str, str]:
    """Split a pnpm 12 lockfile into pnpm's own leading document and the project document."""
    assert lock.startswith("---\n"), "the example lockfile is expected to come from pnpm 12"
    boundary = lock.index("\n---\n", len("---\n")) + len("\n---\n")
    return lock[:boundary], lock[boundary:]


def test_keeps_the_document_in_which_pnpm_locks_itself(tmp_path: Path) -> None:
    # pnpm 12 locks its own version in a first document with its own `packages:` and
    # `snapshots:`; pinning the renderer must only touch the project document after it.
    frontend, tarball = _bundle(tmp_path, _renderer_manifest())
    pnpm_document, _ = _split_documents((frontend / "pnpm-lock.yaml").read_text(encoding="utf-8"))
    assert "packageManagerDependencies:" in pnpm_document

    tool.pin(frontend, tarball)

    after_pnpm, after_project = _split_documents(
        (frontend / "pnpm-lock.yaml").read_text(encoding="utf-8")
    )
    assert after_pnpm == pnpm_document
    assert "overrides:\n  '@littlepress/web': file:" in after_project


def test_pins_a_single_document_lockfile(tmp_path: Path) -> None:
    frontend, tarball = _bundle(tmp_path, _renderer_manifest())
    lock_path = frontend / "pnpm-lock.yaml"
    _, project = _split_documents(lock_path.read_text(encoding="utf-8"))
    lock_path.write_text(project, encoding="utf-8")

    tool.pin(frontend, tarball)

    lock = lock_path.read_text(encoding="utf-8")
    assert lock.startswith("lockfileVersion:")
    assert "overrides:\n  '@littlepress/web': file:" in lock


@pytest.mark.parametrize(
    ("manifest", "message"),
    [
        (None, "has no package/package.json"),
        (_renderer_manifest(name="@littlepress/other"), "not @littlepress/web"),
        (_renderer_manifest(dependencies={"left-pad": "1.3.0"}), "dependencies"),
        (_renderer_manifest(peerDependencies={"react": "^19.0.0"}), "peerDependencies"),
    ],
)
def test_refuses_without_writing_a_half_pinned_frontend(
    tmp_path: Path, manifest: dict[str, object] | None, message: str
) -> None:
    frontend, tarball = _bundle(tmp_path, manifest)
    before = _snapshot(frontend)

    with pytest.raises(tool.PinError, match=message):
        tool.pin(frontend, tarball)

    assert _snapshot(frontend) == before
