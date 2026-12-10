from __future__ import annotations

import importlib.util
import json
from datetime import timedelta
from io import BytesIO
from pathlib import Path
from threading import Barrier
from http.client import IncompleteRead
from urllib.error import HTTPError, URLError

import pytest


SCRIPT = Path(__file__).resolve().parents[1] / "check-web-package-age.py"
SPEC = importlib.util.spec_from_file_location("check_web_package_age", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
age_check = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(age_check)


@pytest.fixture(autouse=True)
def no_repository_exceptions(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Tests decide their own exceptions; the repository's list must not change a result."""
    monkeypatch.setattr(age_check, "EXCEPTIONS_FILE", tmp_path / "no-exceptions.toml")


def write_exceptions(path: Path, packages: list[str], **fields: str) -> Path:
    group = {"approved": "maintainers, 2026-11-18", "reason": "adopted early", **fields}
    lines = ["[[exceptions]]", *(f"{key} = {json.dumps(value)}" for key, value in group.items())]
    lines.append(f"packages = {json.dumps(packages)}")
    path.write_text("\n".join(lines) + "\n")
    return path


def write_package(path: Path, name: str, version: str) -> Path:
    path.mkdir(parents=True)
    package_file = path / "package.json"
    package_file.write_text(json.dumps({"name": name, "version": version}))
    return package_file


def test_exact_local_version_does_not_require_registry(tmp_path: Path) -> None:
    producer = write_package(tmp_path / "producer", "@littlepress/contracts", "0.0.1")
    consumer = write_package(tmp_path / "consumer", "@littlepress/consumer", "0.0.1")
    local = age_check.local_package_versions([producer, consumer])

    assert (
        age_check.validate_local_dependency(consumer, "@littlepress/contracts", "0.0.1", local)
        == []
    )


def test_local_version_mismatch_is_rejected(tmp_path: Path) -> None:
    producer = write_package(tmp_path / "producer", "@littlepress/contracts", "0.0.2")
    consumer = write_package(tmp_path / "consumer", "@littlepress/consumer", "0.0.1")
    local = age_check.local_package_versions([producer, consumer])

    failures = age_check.validate_local_dependency(
        consumer, "@littlepress/contracts", "0.0.1", local
    )

    assert failures == ["@littlepress/contracts pins '0.0.1', but the local package is 0.0.2"]


def test_a_published_consumer_checks_its_first_party_pin_on_the_registry(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    producer = write_package(tmp_path / "producer", "@littlepress/web", "1.1.0")
    example = write_package(tmp_path / "example", "example-frontend", "1.1.0")
    document = json.loads(example.read_text())
    document["dependencies"] = {"@littlepress/web": "1.0.0"}
    example.write_text(json.dumps(document))

    monkeypatch.setattr(age_check, "REPO_ROOT", tmp_path)
    monkeypatch.setattr(age_check, "PUBLISHED_CONSUMERS", frozenset({example.resolve()}))
    monkeypatch.setattr(age_check, "discover_package_json_files", lambda: [producer, example])
    monkeypatch.setattr(age_check, "MIN_DAYS", 7)
    requests = []

    def registry_response(url: str, *, timeout: int) -> BytesIO:
        requests.append(url)
        published_at = (age_check.NOW - timedelta(days=30)).isoformat()
        return BytesIO(json.dumps({"time": {"1.0.0": published_at}}).encode())

    monkeypatch.setattr(age_check.urllib.request, "urlopen", registry_response)
    age_check.main()
    assert requests == ["https://registry.npmjs.org/@littlepress%2Fweb"]


def test_the_example_frontend_is_a_published_consumer() -> None:
    example = (
        age_check.REPO_ROOT / "integrations/examples/web-python-service/frontend/package.json"
    )
    assert example.is_file()
    assert example.resolve() in age_check.PUBLISHED_CONSUMERS


def test_link_must_resolve_to_the_named_local_package(tmp_path: Path) -> None:
    producer = write_package(tmp_path / "producer", "@littlepress/contracts", "0.0.1")
    other = write_package(tmp_path / "other", "@littlepress/other", "0.0.1")
    consumer = write_package(tmp_path / "consumer", "@littlepress/consumer", "0.0.1")
    local = age_check.local_package_versions([producer, other, consumer])

    failures = age_check.validate_local_dependency(
        consumer, "@littlepress/contracts", "link:../other", local
    )

    assert failures and "expected" in failures[0]


def test_workspace_dependency_requires_a_local_owner(tmp_path: Path) -> None:
    consumer = write_package(tmp_path / "consumer", "@littlepress/consumer", "0.0.1")
    local = age_check.local_package_versions([consumer])

    failures = age_check.validate_local_dependency(
        consumer, "@littlepress/missing", "workspace:0.0.1", local
    )

    assert failures == [
        "@littlepress/missing uses a local dependency spec but no local package owns that name"
    ]


def test_npm_alias_is_checked_as_the_package_it_installs() -> None:
    assert age_check.registry_target("react-19", "npm:react@19.3.0") == ("react", "19.3.0")
    assert age_check.registry_target("types-react-19", "npm:@types/react@19.3.0") == (
        "@types/react",
        "19.3.0",
    )
    assert age_check.registry_target("react", "18.3.1") == ("react", "18.3.1")


def test_npm_alias_without_an_exact_version_is_not_pinned() -> None:
    assert age_check.registry_target("react-19", "npm:react") == ("react", "")
    _, version = age_check.registry_target("react-19", "npm:react@^19.0.0")
    assert version == "^19.0.0"


@pytest.mark.parametrize("days_old", [30, 1])
def test_shared_registry_versions_are_fetched_once_without_skipping_consumer_checks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], days_old: int
) -> None:
    packages = [
        write_package(tmp_path / name, f"@littlepress/{name}", "0.0.1")
        for name in ("widget", "report")
    ]
    for package in packages:
        document = json.loads(package.read_text())
        document["dependencies"] = {"react": "18.3.1", "react-19": "npm:react@19.3.0"}
        document["devDependencies"] = {"react-alias": "npm:react@18.3.1"}
        package.write_text(json.dumps(document))

    monkeypatch.setattr(age_check, "REPO_ROOT", tmp_path)
    monkeypatch.setattr(age_check, "discover_package_json_files", lambda: packages)
    monkeypatch.setattr(age_check, "MIN_DAYS", 7)
    requests = []

    def registry_response(url: str, *, timeout: int) -> BytesIO:
        requests.append(url)
        published_at = (age_check.NOW - timedelta(days=days_old)).isoformat()
        return BytesIO(json.dumps({"time": {"18.3.1": published_at, "19.3.0": published_at}}).encode())

    monkeypatch.setattr(age_check.urllib.request, "urlopen", registry_response)
    if days_old < 7:
        with pytest.raises(SystemExit, match="1"):
            age_check.main()
        errors = capsys.readouterr().err
        for package in packages:
            for name in ("react", "react-19", "react-alias"):
                assert f"{package.relative_to(tmp_path)}: {name}@" in errors
    else:
        age_check.main()
    assert requests == ["https://registry.npmjs.org/react"]


@pytest.mark.parametrize("failure", ["missing-version", "network-error"])
def test_registry_reads_overlap_and_failures_cannot_be_reported_as_a_pass(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, failure: str
) -> None:
    package = write_package(tmp_path / "consumer", "@littlepress/consumer", "0.0.1")
    document = json.loads(package.read_text())
    document["dependencies"] = dict.fromkeys(("one", "two", "three", "four"), "1.0.0")
    package.write_text(json.dumps(document))
    monkeypatch.setattr(age_check, "REPO_ROOT", tmp_path)
    monkeypatch.setattr(age_check, "discover_package_json_files", lambda: [package])
    started = Barrier(4, timeout=5)
    requests = []

    def registry_response(url: str, *, timeout: int) -> BytesIO:
        if url not in requests:
            started.wait()
        requests.append(url)
        if url.endswith("/one"):
            if failure == "network-error":
                raise URLError("registry unavailable")
            return BytesIO(b'{"time": {}}')
        return BytesIO(b'{"time": {"1.0.0": "2000-01-01T00:00:00Z"}}')

    monkeypatch.setattr(age_check.urllib.request, "urlopen", registry_response)
    error, message = (
        (URLError, "registry unavailable")
        if failure == "network-error"
        else (RuntimeError, "Version one@1.0.0 not found")
    )
    with pytest.raises(error, match=message):
        age_check.main()
    retried = ["one"] if failure == "network-error" else []
    assert sorted(requests) == [
        f"https://registry.npmjs.org/{name}" for name in sorted(("four", "one", "three", "two", *retried))
    ]


@pytest.mark.parametrize(
    ("failures", "outcome"),
    [
        ([TimeoutError("The read operation timed out")], "read"),
        ([URLError("connection reset")], "read"),
        ([IncompleteRead(b"{", 660583)], "read"),
        ([TimeoutError("slow"), TimeoutError("still slow")], TimeoutError),
        ([HTTPError("https://registry.npmjs.org/react", 404, "Not Found", None, None)], HTTPError),
    ],
)
def test_a_dropped_registry_read_is_tried_once_more_but_an_http_error_is_not(
    monkeypatch: pytest.MonkeyPatch, failures: list[Exception], outcome: object
) -> None:
    calls = []

    def registry_response(url: str, *, timeout: int) -> BytesIO:
        calls.append(url)
        if len(calls) <= len(failures):
            raise failures[len(calls) - 1]
        return BytesIO(b'{"time": {"18.3.1": "2000-01-01T00:00:00Z"}}')

    monkeypatch.setattr(age_check.urllib.request, "urlopen", registry_response)
    if outcome == "read":
        assert age_check.fetch_publication_times("react") == {"18.3.1": "2000-01-01T00:00:00Z"}
        assert len(calls) == 2
    else:
        with pytest.raises(outcome):
            age_check.fetch_publication_times("react")
        assert len(calls) == len(failures)


@pytest.mark.parametrize(
    ("listed", "days_old", "passes", "notice"),
    [
        (["@scope/young@1.2.0-rc.3"], 1, True, "Allowed below the 7 day minimum"),
        (["@scope/young@1.2.0-rc.4"], 1, False, None),
        (["@scope/other@1.2.0-rc.3"], 1, False, None),
        ([], 1, False, None),
        (["@scope/young@1.2.0-rc.3"], 30, True, "no longer needs an exception"),
    ],
)
def test_an_exception_lets_in_only_the_exact_version_it_names(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    listed: list[str],
    days_old: int,
    passes: bool,
    notice: str | None,
) -> None:
    package = write_package(tmp_path / "consumer", "@littlepress/consumer", "0.0.1")
    document = json.loads(package.read_text())
    document["dependencies"] = {"@scope/young": "1.2.0-rc.3"}
    package.write_text(json.dumps(document))
    monkeypatch.setattr(age_check, "REPO_ROOT", tmp_path)
    monkeypatch.setattr(age_check, "discover_package_json_files", lambda: [package])
    monkeypatch.setattr(age_check, "MIN_DAYS", 7)
    if listed:
        monkeypatch.setattr(
            age_check, "EXCEPTIONS_FILE", write_exceptions(tmp_path / "exceptions.toml", listed)
        )

    def registry_response(url: str, *, timeout: int) -> BytesIO:
        published_at = (age_check.NOW - timedelta(days=days_old)).isoformat()
        return BytesIO(json.dumps({"time": {"1.2.0-rc.3": published_at}}).encode())

    monkeypatch.setattr(age_check.urllib.request, "urlopen", registry_response)
    if passes:
        age_check.main()
        output = capsys.readouterr().out
        assert notice is not None and notice in output
        assert "@scope/young@1.2.0-rc.3" in output
    else:
        with pytest.raises(SystemExit, match="1"):
            age_check.main()
        assert "@scope/young@1.2.0-rc.3 is only" in capsys.readouterr().err


@pytest.mark.parametrize(
    "entry",
    [
        "@scope/*",
        "@scope/*@1.2.0",
        "react",
        "react@^19.0.0",
        "react@19",
        "react@19.3.0 || 19.3.1",
        "*",
    ],
)
def test_an_exception_cannot_name_a_scope_a_range_or_a_bare_package(
    tmp_path: Path, entry: str
) -> None:
    exceptions = write_exceptions(tmp_path / "exceptions.toml", [entry])

    with pytest.raises(ValueError, match="one package at one exact version"):
        age_check.load_age_exceptions(exceptions)


@pytest.mark.parametrize("field", ["approved", "reason"])
def test_an_exception_must_say_who_approved_it_and_why(tmp_path: Path, field: str) -> None:
    exceptions = write_exceptions(tmp_path / "exceptions.toml", ["react@19.3.0"], **{field: " "})

    with pytest.raises(ValueError, match=f"non-empty `{field}`"):
        age_check.load_age_exceptions(exceptions)


def test_no_exceptions_file_means_no_exceptions(tmp_path: Path) -> None:
    assert age_check.load_age_exceptions(tmp_path / "missing.toml") == set()


def test_the_repository_exceptions_file_is_well_formed() -> None:
    repository_file = SCRIPT.parent / "web-package-age-exceptions.toml"

    assert age_check.load_age_exceptions(repository_file) is not None
