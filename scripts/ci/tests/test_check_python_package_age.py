from __future__ import annotations

from datetime import timedelta
import importlib.util
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from http.client import IncompleteRead
from urllib.error import HTTPError, URLError

import pytest


SCRIPT = Path(__file__).resolve().parents[1] / "check-python-package-age.py"
SPEC = importlib.util.spec_from_file_location("check_python_package_age", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
age_check = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(age_check)


def library(tmp_path: Path) -> Path:
    directory = tmp_path / "ui-foundation/surface/python"
    directory.mkdir(parents=True)
    path = directory / "pyproject.toml"
    path.write_text('[project]\ndependencies = ["pydantic>=2.9.0,<3"]\n')
    (directory / "uv.lock").write_text(
        '[[package]]\nname = "pydantic"\nversion = "2.10.6"\n'
        'source = { registry = "https://pypi.org/simple" }\n'
    )
    return path


def test_library_checks_the_locked_version_instead_of_the_range_lower_bound(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = library(tmp_path)
    monkeypatch.setattr(age_check.subprocess, "run", lambda *a, **k: SimpleNamespace(returncode=0))
    checked = []

    def published(name: str, version: str):
        checked.append((name, version))
        return age_check.NOW - timedelta(days=30)

    monkeypatch.setattr(age_check, "fetch_published_at", published)
    assert age_check.validate_project(path, tmp_path) == []
    assert checked == [("pydantic", "2.10.6")]


def test_library_range_cannot_bypass_minimum_release_age(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = library(tmp_path)
    monkeypatch.setattr(age_check.subprocess, "run", lambda *a, **k: SimpleNamespace(returncode=0))
    monkeypatch.setattr(
        age_check, "fetch_published_at", lambda *a: age_check.NOW - timedelta(days=1)
    )
    failures = age_check.validate_project(path, tmp_path)
    assert len(failures) == 1 and "pydantic==2.10.6" in failures[0]
    assert "minimum" in failures[0]


def test_library_requires_a_current_lock(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    path = library(tmp_path)
    monkeypatch.setattr(age_check.subprocess, "run", lambda *a, **k: SimpleNamespace(returncode=1))
    assert "uv.lock must match" in age_check.validate_project(path, tmp_path)[0]


def test_applications_still_require_exact_pins(tmp_path: Path) -> None:
    directory = tmp_path / "service"
    directory.mkdir()
    path = directory / "pyproject.toml"
    path.write_text('[project]\ndependencies = ["pydantic>=2.9.0,<3"]\n')
    assert "direct dependency must use ==" in age_check.validate_project(path, tmp_path)[0]


def test_library_build_and_dev_tools_still_require_exact_pins(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = library(tmp_path)
    path.write_text(path.read_text() + '\n[dependency-groups]\ndev = ["pytest>=8,<9"]\n')
    monkeypatch.setattr(age_check.subprocess, "run", lambda *a, **k: SimpleNamespace(returncode=0))
    monkeypatch.setattr(
        age_check, "fetch_published_at", lambda *a: age_check.NOW - timedelta(days=30)
    )
    failures = age_check.validate_project(path, tmp_path)
    assert len(failures) == 1 and "pytest>=8,<9" in failures[0]


@pytest.mark.parametrize(
    ("failures", "outcome"),
    [
        ([TimeoutError("The read operation timed out")], "read"),
        ([URLError("connection reset")], "read"),
        ([IncompleteRead(b"{", 660583)], "read"),
        ([TimeoutError("slow"), TimeoutError("still slow")], TimeoutError),
        ([HTTPError("https://pypi.org/pypi/pydantic/json", 404, "Not Found", None, None)], HTTPError),
    ],
)
def test_a_dropped_pypi_read_is_tried_once_more_but_an_http_error_is_not(
    monkeypatch: pytest.MonkeyPatch, failures: list[Exception], outcome: object
) -> None:
    calls = []

    def pypi_response(url: str, *, timeout: int) -> BytesIO:
        calls.append(url)
        if len(calls) <= len(failures):
            raise failures[len(calls) - 1]
        return BytesIO(b'{"releases": {"2.10.6": [{"upload_time_iso_8601": "2025-01-01T00:00:00Z"}]}}')

    monkeypatch.setattr(age_check.urllib.request, "urlopen", pypi_response)
    age_check.fetch_published_at.cache_clear()
    if outcome == "read":
        assert age_check.fetch_published_at("pydantic", "2.10.6").year == 2025
        assert len(calls) == 2
    else:
        with pytest.raises(outcome):
            age_check.fetch_published_at("pydantic", "2.10.6")
        assert len(calls) == len(failures)
    age_check.fetch_published_at.cache_clear()


def young_application(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    directory = tmp_path / "integrations/examples/app"
    directory.mkdir(parents=True)
    path = directory / "pyproject.toml"
    path.write_text('[project]\ndependencies = ["first-party==1.0.0"]\n')
    monkeypatch.setattr(
        age_check, "fetch_published_at", lambda *a: age_check.NOW - timedelta(days=1)
    )
    return path


def test_an_exception_lets_in_only_the_exact_version_it_names(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = young_application(tmp_path, monkeypatch)
    used: set[str] = set()
    allowed = frozenset({"first-party==1.0.0"})
    assert age_check.validate_project(path, tmp_path, allowed, used) == []
    assert used == {"first-party==1.0.0"}

    failures = age_check.validate_project(path, tmp_path, frozenset({"first-party==1.0.1"}))
    assert len(failures) == 1 and "first-party==1.0.0" in failures[0]


@pytest.mark.parametrize(
    "entry", ["first-party", "first-party>=1.0.0", "first-party==1.*", "first-party@1.0.0"]
)
def test_an_exception_cannot_name_a_range_or_a_bare_package(tmp_path: Path, entry: str) -> None:
    exceptions = tmp_path / "exceptions.toml"
    exceptions.write_text(
        f'[[exceptions]]\napproved = "maintainers"\nreason = "test"\npackages = ["{entry}"]\n'
    )
    with pytest.raises(ValueError, match="one exact version"):
        age_check.load_age_exceptions(exceptions)


def test_an_exception_needs_an_approver_and_a_reason(tmp_path: Path) -> None:
    exceptions = tmp_path / "exceptions.toml"
    exceptions.write_text('[[exceptions]]\nreason = "test"\npackages = ["first-party==1.0.0"]\n')
    with pytest.raises(ValueError, match="approved"):
        age_check.load_age_exceptions(exceptions)
