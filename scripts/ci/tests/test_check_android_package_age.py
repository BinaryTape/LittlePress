from __future__ import annotations

import importlib.util
from pathlib import Path
from types import SimpleNamespace
from urllib.error import HTTPError, URLError

import pytest


SCRIPT = Path(__file__).resolve().parents[1] / "check-android-package-age.py"
SPEC = importlib.util.spec_from_file_location("check_android_package_age", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
age_check = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(age_check)

URL = "https://dl.google.com/android/maven2/androidx/core/core/1.0.0/core-1.0.0.pom"
HEADERS = SimpleNamespace(headers={"Last-Modified": "Wed, 01 Jan 2025 00:00:00 GMT"})


class Response:
    def __enter__(self) -> SimpleNamespace:
        return HEADERS

    def __exit__(self, *exc: object) -> None:
        return None


@pytest.mark.parametrize(
    ("failures", "outcome"),
    [
        ([TimeoutError("The read operation timed out")], "read"),
        ([URLError("connection reset")], "read"),
        ([TimeoutError("slow"), TimeoutError("still slow")], "still slow"),
        ([HTTPError(URL, 404, "Not Found", None, None)], "HTTP 404"),
    ],
)
def test_a_dropped_repository_read_is_tried_once_more_but_an_http_error_is_not(
    monkeypatch: pytest.MonkeyPatch, failures: list[Exception], outcome: str
) -> None:
    calls = []

    def repository_response(request: object, *, timeout: int) -> Response:
        calls.append(request)
        if len(calls) <= len(failures):
            raise failures[len(calls) - 1]
        return Response()

    monkeypatch.setattr(age_check.urllib.request, "urlopen", repository_response)
    if outcome == "read":
        assert age_check.fetch_last_modified([URL]).year == 2025
        assert len(calls) == 2
    else:
        with pytest.raises(RuntimeError, match=outcome):
            age_check.fetch_last_modified([URL])
        assert len(calls) == len(failures)
