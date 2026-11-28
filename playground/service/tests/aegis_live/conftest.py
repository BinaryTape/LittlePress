"""Run this folder's coroutine tests with anyio on asyncio, as the rest of the Playground does."""

from __future__ import annotations

import inspect

import pytest


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    for item in items:
        function = getattr(item, "function", None)
        if function is not None and inspect.iscoroutinefunction(function) and "aegis_live" in str(item.fspath):
            item.add_marker(pytest.mark.anyio)


@pytest.fixture(autouse=True)
def _checker_found_built(monkeypatch: pytest.MonkeyPatch) -> None:
    """Screens in these tests never probe the real generation/aegis-check build, which CI may not have built.

    Tests of the probe itself reset the flag (see test_generation._fake_checker).
    """
    from littlepress_playground.aegis_live import generation

    monkeypatch.setattr(generation, "_checker_ready", True)
