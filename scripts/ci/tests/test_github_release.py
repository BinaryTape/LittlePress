from __future__ import annotations

from hashlib import sha256
import importlib.util
import json
from pathlib import Path

import pytest


SCRIPT = Path(__file__).resolve().parents[2] / "release/github-release.py"
SPEC = importlib.util.spec_from_file_location("littlepress_github_release", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
release = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(release)

REPOSITORY = "BinaryTape/LittlePress"
VERSION = "1.2.3"
SOURCE = "a" * 40


def test_create_tag_never_updates_an_existing_ref(monkeypatch: pytest.MonkeyPatch) -> None:
    ref = f"refs/tags/{VERSION}"
    output = iter(["", f"{SOURCE}\t{ref}\n", f"{SOURCE}\t{ref}\n", f"{'b' * 40}\t{ref}\n"])
    commands = []

    def github(*args, input_text):
        commands.append((args, json.loads(input_text)))
        return "{}"

    monkeypatch.setattr(release.subprocess, "check_output", lambda *args, **kwargs: next(output))
    monkeypatch.setattr(release, "gh", github)
    release.create_tag(REPOSITORY, VERSION, SOURCE)
    assert commands == [(("api", "--method", "POST", f"repos/{REPOSITORY}/git/refs", "--input", "-"),
                         {"ref": ref, "sha": SOURCE})]
    assert release.tag_exists(REPOSITORY, VERSION, SOURCE)
    with pytest.raises(ValueError, match="points at"):
        release.create_tag(REPOSITORY, VERSION, SOURCE)
    assert len(commands) == 1


def make_reviewed_files(directory: Path) -> list[dict]:
    revision = directory / "REVISION"
    revision.write_text(SOURCE + "\n")
    bundle = directory / "maven.zip"
    bundle.write_bytes(b"signed bundle")
    checksums = directory / "SHA256SUMS"
    checksums.write_text("".join(f"{sha256(path.read_bytes()).hexdigest()}  {path.name}\n" for path in (revision, bundle)))
    return [
        {"name": path.name, "size": path.stat().st_size, "state": "uploaded",
         "digest": "sha256:" + sha256(path.read_bytes()).hexdigest()}
        for path in (revision, bundle, checksums)
    ]


@pytest.mark.parametrize("resume", [False, True])
def test_release_is_published_after_verified_assets(
    resume: bool, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assets = make_reviewed_files(tmp_path)
    draft = {"id": 7, "tag_name": VERSION, "draft": True, "published_at": None,
             "body": release.release_notes(REPOSITORY, VERSION), "assets": assets[:1] if resume else []}
    complete = {**draft, "assets": assets}
    public = {**complete, "draft": False, "published_at": "2026-01-01T00:00:00Z",
              "html_url": f"https://github.com/{REPOSITORY}/releases/tag/{VERSION}"}
    calls = []
    lookups = iter([draft] if resume else [None, draft])

    def github(*args, input_text=None):
        calls.append(args)
        if args[:2] == ("release", "create"):
            assert "--verify-tag" in args and "--draft" in args
            assert input_text == draft["body"]
            return ""
        if args[:2] == ("release", "upload"):
            expected_files = assets[1:] if resume else assets
            assert set(args[5:]) == {str(tmp_path / asset["name"]) for asset in expected_files}
            return ""
        if "PATCH" in args:
            assert calls[-2] == ("api", f"repos/{REPOSITORY}/releases/7")
            assert json.loads(input_text) == {"tag_name": VERSION, "draft": False}
            return json.dumps(public)
        return json.dumps(complete)

    monkeypatch.setattr(release, "tag_exists", lambda *_: True)
    monkeypatch.setattr(release, "get_release", lambda *_: next(lookups))
    monkeypatch.setattr(release, "gh", github)
    release.publish_release(REPOSITORY, VERSION, SOURCE, tmp_path)
    assert len(calls) == (3 if resume else 4)


def test_release_refuses_a_mismatched_existing_asset(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    assets = make_reviewed_files(tmp_path)
    mismatched = {**assets[0], "digest": "sha256:" + "0" * 64}
    release_info = {"id": 7, "tag_name": VERSION, "draft": True, "assets": [mismatched]}
    monkeypatch.setattr(release, "tag_exists", lambda *_: True)
    monkeypatch.setattr(release, "get_release", lambda *_: release_info)
    monkeypatch.setattr(release, "gh", lambda *args, **kwargs: pytest.fail("unexpected release write"))
    with pytest.raises(ValueError, match="Release asset differs from rehearsal"):
        release.publish_release(REPOSITORY, VERSION, SOURCE, tmp_path)


def test_release_notes_install_the_dsh_plugin_through_dsh() -> None:
    notes = release.release_notes(REPOSITORY, VERSION)
    assert f"dsh plugin --profile web add @littlepress/dsh@{VERSION}" in notes
    npm_install = next(line for line in notes.splitlines() if line.startswith("npm install "))
    assert "@littlepress/dsh@" not in npm_install
