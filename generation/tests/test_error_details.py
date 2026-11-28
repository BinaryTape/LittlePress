"""A refusal keeps the compiler's verdict instead of flattening it into a sentence.

`message` tells a person what went wrong. It does not tell a program where to look. The
compiler already knows both: which rule fired, and which path it was judging. Throwing that
away at the `str(exc)` boundary was the only reason a host could not act on a refusal.
"""

from __future__ import annotations

from typing import Never

import pytest
from pydantic import SecretStr

import asyncio
from collections.abc import AsyncIterator

from littlepress_generation.lpml import FoundationCompileError
from littlepress_foundation.contracts import GenerateRequest, GenerationEvent

from littlepress_generation import (
    CommercialSurfaceGenerator,
    GenerationUsage,
    failure_trace,
)
from littlepress_generation.widget import generator as generator_module
from littlepress_generation.widget.generator import _compile_details, _failed


def _request() -> GenerateRequest:
    return GenerateRequest.model_validate(
        {
            "contract_version": "1.0",
            "request_id": "request.details.1",
            "question": "Show the ticket",
            "data": {"ticket_id": "T-1"},
            "actions": {"allowed": [], "required": []},
            "locale": "en",
            "footprint": "medium",
            "state": "success",
            "chrome": {"frame": "card", "section_dividers": "subtle", "item_dividers": "inset"},
            "render_target": {
                "protocol": "a2ui",
                "protocol_version": "1.0",
                "catalog": {"id": "https://littlepress.test/catalog.json", "version": "v0"},
                "capabilities": [],
            },
        }
    )


def test_a_compile_error_keeps_its_rule_and_its_path() -> None:
    error = FoundationCompileError("missing_binding", "/events/0/at", "no such value")
    assert _compile_details(error) == [
        {"code": "missing_binding", "path": "/events/0/at", "message": "no such value"}
    ]


def test_an_error_without_a_rule_yields_nothing_rather_than_a_class_name() -> None:
    """An exception type is an implementation detail and helps nobody outside."""
    assert _compile_details(ValueError("something went wrong")) == []
    assert _compile_details(RuntimeError("boom")) == []


def test_details_reach_the_failed_event_and_survive_the_contract() -> None:
    event = _failed(
        _request(),
        "run.details",
        1,
        "validation",
        "the surface was refused",
        False,
        _compile_details(FoundationCompileError("unsafe_action", "/rows/2", "high risk on a row")),
    )
    assert event.error is not None
    assert event.error.code == "validation"
    assert len(event.error.details) == 1
    detail = event.error.details[0]
    assert detail.code == "unsafe_action"
    assert detail.path == "/rows/2"
    # Round-trips through the wire contract, which is what a partner actually receives.
    restored = GenerationEvent.model_validate(event.model_dump(mode="json"))
    assert restored.error is not None
    assert [d.model_dump() for d in restored.error.details] == [detail.model_dump()]


def test_a_failure_without_details_still_produces_an_empty_list() -> None:
    """Partners can read `details` unconditionally; it is never absent."""
    event = _failed(_request(), "run.details", 1, "provider", "upstream timed out", True)
    assert event.error is not None
    assert event.error.details == []
    assert "details" in event.error.model_dump(mode="json")


def test_a_refusing_generator_surfaces_its_details_through_a_run() -> None:
    """End to end: a compiler refusal inside generation arrives as a typed detail."""

    def refuse(*args: object, **kwargs: object) -> Never:
        raise FoundationCompileError("unknown_action", "/actions/0", "not in the allowlist")

    generator = CommercialSurfaceGenerator(artifact_factory=refuse)

    async def collect() -> list[GenerationEvent]:
        events: list[GenerationEvent] = []
        stream: AsyncIterator[GenerationEvent] = generator.generate(
            _request(), run_id="run.refused"
        )
        async for event in stream:
            events.append(event)
        return events

    events = asyncio.run(collect())
    failed = events[-1]
    assert failed.event == "failed"
    assert failed.error is not None
    assert failed.error.code == "validation"
    assert [d.code for d in failed.error.details] == ["unknown_action"]
    assert failed.error.details[0].path == "/actions/0"


def test_failure_trace_keeps_task_group_child_frames_without_messages() -> None:
    """Concurrent failures stay diagnosable without logging their request-derived text."""
    canary = "ZZQX-private-task-group-material"

    async def caused_child() -> None:
        try:
            raise LookupError(f"cause quoting {canary}")
        except LookupError as cause:
            raise TypeError(f"child quoting {canary}") from cause

    async def cancelled_child() -> None:
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            raise RuntimeError(f"cancelled child quoting {canary}")

    async def raise_children() -> None:
        async with asyncio.TaskGroup() as group:
            group.create_task(cancelled_child())
            group.create_task(caused_child())

    with pytest.raises(ExceptionGroup) as caught:
        asyncio.run(raise_children())

    trace = failure_trace(caught.value)
    assert "builtins.ExceptionGroup" in trace
    assert "builtins.TypeError" in trace and "in caused_child" in trace
    assert "builtins.LookupError" in trace
    assert "builtins.RuntimeError" in trace and "in cancelled_child" in trace
    assert canary not in trace
    assert "unhandled errors in a TaskGroup" not in trace
    # One line, so a log collector that splits on newlines keeps the trace with its run ID.
    assert "\n" not in trace and " | " in trace


def test_a_compiler_crash_is_an_internal_failure_that_keeps_request_material_out_of_the_log(
        monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture) -> None:
    """Not the model's fault and not transient: no repair, no retry, nothing of the request echoed."""
    from littlepress_generation.config import InferenceSettings
    from littlepress_generation.harness.models import UsageRecord
    from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
    from littlepress_generation.widget import compiler, workflow

    calls: list[str] = []

    class Client:
        def generate_text(self, developer: str, user: str) -> ProviderTextResult:
            calls.append(user)
            return ProviderTextResult(text='<ui-surface><ui-text value="{$/ticket_id}" /></ui-surface>',
                                      run=ProviderRunResult(usage=UsageRecord(provider="stub", model="stub")))

    def crash(*args: object, **kwargs: object) -> Never:
        raise KeyError("ZZQX-payload-schema")
    monkeypatch.setattr(workflow, "build_surface_authoring_client", lambda settings: Client())
    monkeypatch.setattr(
        generator_module, "build_surface_authoring_client", lambda settings: Client()
    )
    monkeypatch.setattr(compiler, "compile_widget_components", crash)
    generator = CommercialSurfaceGenerator(InferenceSettings(api_key=SecretStr('test'), base_url='https://example.invalid/v1', model='gemini-3.6-flash'))

    body = _request().model_dump(mode="json")
    body["render_target"]["catalog"] = {"id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
                                        "version": "1.0.0"}
    request = GenerateRequest.model_validate(body)

    async def collect() -> list[GenerationEvent]:
        return [event async for event in generator.generate(request)]
    with caplog.at_level("ERROR"):
        failed = asyncio.run(collect())[-1]
    assert failed.event == "failed" and failed.error is not None
    assert (failed.error.code, failed.error.retryable) == ("internal", False)
    assert "ZZQX" not in failed.model_dump_json()
    assert len(calls) == 1, "a compiler crash is not sent back to the model for repair"
    # The log says where it failed, never what the request held (on-premises deployment, §8).
    assert "builtins.KeyError" in caplog.text and "in crash" in caplog.text
    assert "ZZQX" not in caplog.text


def test_an_unexpected_widget_adapter_crash_is_internal_and_keeps_request_material_private(
        monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture) -> None:
    """The public generator must not present its own crash as a retryable provider failure."""
    from littlepress_atlas import LITTLEPRESS_CATALOG_ID
    from littlepress_generation.surface.versions import CATALOG_VERSION
    from littlepress_generation.widget import foundation_adapter

    canary = "ZZQX-private-widget-material"

    def crash(*args: object, **kwargs: object) -> Never:
        raise TypeError(f"adapter crash quoting {canary}")

    monkeypatch.setattr(foundation_adapter, "artifact_from_widget_output", crash)
    body = _request().model_dump(mode="json")
    body["render_target"]["catalog"] = {
        "id": LITTLEPRESS_CATALOG_ID,
        "version": CATALOG_VERSION,
    }
    request = GenerateRequest.model_validate(body)
    usage: list[GenerationUsage] = []
    generator = CommercialSurfaceGenerator(usage_sink=usage.append)

    async def collect() -> list[GenerationEvent]:
        return [
            event
            async for event in generator.generate(request, run_id="run.adapter-crash")
        ]

    with caplog.at_level("ERROR"):
        failed = asyncio.run(collect())[-1]

    assert failed.event == "failed" and failed.error is not None
    assert (failed.error.code, failed.error.retryable) == ("internal", False)
    assert failed.error.message == (
        "Generation failed because of an internal error."
    )
    assert canary not in failed.model_dump_json()
    assert [(item.run_id, item.provider) for item in usage] == [
        ("run.adapter-crash", "deterministic")
    ]
    assert "Run run.adapter-crash" in caplog.text
    assert "builtins.TypeError" in caplog.text and "in crash" in caplog.text
    assert canary not in caplog.text
