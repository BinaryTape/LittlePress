import asyncio
from typing import Any

import pytest

from littlepress_foundation.contracts import ActionEvent
from littlepress_integrations.host import (
    ActionInvocation,
    HostActionError,
    HostBridge,
    IdempotencyConflictError,
)

from _helpers import artifact, request


def test_host_bridge_correlates_and_invokes_partner_once() -> None:
    calls = 0
    received: ActionEvent | None = None
    host = HostBridge()

    async def handler(event: ActionEvent) -> object:
        nonlocal calls, received
        calls += 1
        received = event
        await asyncio.sleep(0)
        return {"accepted": True}

    host.register("reservation.slot.select", handler)
    surface = host.attach(request(), artifact())
    invocation = ActionInvocation(
        invocation_id="invoke_dsh_001",
        action_name="reservation.slot.select",
        item_id="slot_1945",
        payload={"item_id": "slot_1945"},
    )

    async def dispatch_twice() -> list[object]:
        first = await asyncio.gather(surface.dispatch(invocation), surface.dispatch(invocation))
        reattached = host.attach(request(), artifact())
        return [*first, await reattached.dispatch(invocation)]

    results = asyncio.run(dispatch_twice())

    assert results == [{"accepted": True}, {"accepted": True}, {"accepted": True}]
    assert calls == 1
    assert received is not None
    assert received.request_id == "req_dsh_001"
    assert received.run_id == "run_dsh_001"
    assert received.surface_id == "surface_dsh_001"
    assert received.revision == 0
    assert received.item_id == "slot_1945"


def test_completed_history_makes_room_without_forgetting_retained_retries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import littlepress_integrations.host as host_module

    monkeypatch.setattr(host_module, "_MAX_TRACKED_INVOCATIONS", 2)
    host = HostBridge()
    calls = 0

    def handler(_event: ActionEvent) -> object:
        nonlocal calls
        calls += 1
        return {"receipt": calls}

    host.register("reservation.slot.select", handler)
    surface = host.attach(request(), artifact())

    def invocation(identifier: str) -> ActionInvocation:
        return ActionInvocation(
            invocation_id=identifier,
            action_name="reservation.slot.select",
            item_id="slot_1945",
            payload={"item_id": "slot_1945"},
        )

    async def run() -> None:
        assert await surface.dispatch(invocation("old")) == {"receipt": 1}
        assert await surface.dispatch(invocation("retained")) == {"receipt": 2}
        assert await surface.dispatch(invocation("new")) == {"receipt": 3}
        assert len(host._invocations) == 2
        assert await surface.dispatch(invocation("retained")) == {"receipt": 2}
        with pytest.raises(IdempotencyConflictError):
            await surface.dispatch(
                ActionInvocation(
                    invocation_id="retained",
                    action_name="reservation.slot.select",
                    item_id="slot_2015",
                    payload={"item_id": "slot_2015"},
                )
            )
        # An evicted ID is outside this in-memory window; durable deduplication belongs to Host.
        assert await surface.dispatch(invocation("old")) == {"receipt": 4}

    asyncio.run(run())
    assert calls == 4


def test_in_flight_history_is_not_evicted_or_executed_twice(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import littlepress_integrations.host as host_module

    monkeypatch.setattr(host_module, "_MAX_TRACKED_INVOCATIONS", 1)
    host = HostBridge()
    calls = 0

    async def run() -> None:
        started, release = asyncio.Event(), asyncio.Event()

        async def handler(_event: ActionEvent) -> object:
            nonlocal calls
            calls += 1
            started.set()
            await release.wait()
            return {"accepted": True}

        host.register("reservation.slot.select", handler)
        surface = host.attach(request(), artifact())
        first = ActionInvocation(
            invocation_id="pending",
            action_name="reservation.slot.select",
            item_id="slot_1945",
            payload={"item_id": "slot_1945"},
        )
        dispatch = asyncio.create_task(surface.dispatch(first))
        await started.wait()
        retry = asyncio.create_task(surface.dispatch(first))
        try:
            with pytest.raises(HostActionError, match="in-flight invocation limit"):
                await surface.dispatch(
                    ActionInvocation(
                        invocation_id="new",
                        action_name=first.action_name,
                        item_id=first.item_id,
                        payload=first.payload,
                    )
                )
            assert calls == 1
        finally:
            release.set()
        assert await dispatch == {"accepted": True}
        assert await retry == {"accepted": True}

    asyncio.run(run())


def test_capacity_evicts_completed_work_after_an_older_in_flight_invocation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import littlepress_integrations.host as host_module

    monkeypatch.setattr(host_module, "_MAX_TRACKED_INVOCATIONS", 2)
    host = HostBridge()
    calls: list[str] = []

    async def run() -> None:
        started, release = asyncio.Event(), asyncio.Event()

        async def handler(event: ActionEvent) -> object:
            calls.append(event.invocation_id)
            if event.invocation_id == "pending":
                started.set()
                await release.wait()
            return {"id": event.invocation_id}

        host.register("reservation.slot.select", handler)
        surface = host.attach(request(), artifact())

        def invocation(identifier: str) -> ActionInvocation:
            return ActionInvocation(
                invocation_id=identifier,
                action_name="reservation.slot.select",
                item_id="slot_1945",
                payload={"item_id": "slot_1945"},
            )

        pending = asyncio.create_task(surface.dispatch(invocation("pending")))
        await started.wait()
        try:
            await surface.dispatch(invocation("completed"))
            await surface.dispatch(invocation("new"))
            assert set(host._invocations) == {"pending", "new"}
            retry = asyncio.create_task(surface.dispatch(invocation("pending")))
        finally:
            release.set()
        assert await pending == {"id": "pending"}
        assert await retry == {"id": "pending"}
        assert calls == ["pending", "completed", "new"]

    asyncio.run(run())


def test_host_bridge_rejects_unknown_action_bad_payload_and_conflict() -> None:
    host = HostBridge()
    host.register("reservation.slot.select", lambda _event: {"accepted": True})
    surface = host.attach(request(), artifact())

    with pytest.raises(HostActionError, match="not allowed"):
        asyncio.run(
            surface.dispatch(
                ActionInvocation(
                    invocation_id="invoke_unknown",
                    action_name="payment.charge",
                    payload={},
                )
            )
        )
    with pytest.raises(HostActionError):
        asyncio.run(
            surface.dispatch(
                ActionInvocation(
                    invocation_id="invoke_bad_payload",
                    action_name="reservation.slot.select",
                    item_id="slot_1945",
                    payload={"item_id": 42},
                )
            )
        )
    with pytest.raises(HostActionError, match="requires a stable item_id"):
        asyncio.run(
            surface.dispatch(
                ActionInvocation(
                    invocation_id="invoke_missing_item",
                    action_name="reservation.slot.select",
                    payload={"item_id": "slot_1945"},
                )
            )
        )
    with pytest.raises(HostActionError, match="must match the renderer item_id"):
        asyncio.run(
            surface.dispatch(
                ActionInvocation(
                    invocation_id="invoke_forged_item",
                    action_name="reservation.slot.select",
                    item_id="slot_1945",
                    payload={"item_id": "slot_forged"},
                )
            )
        )

    asyncio.run(
        surface.dispatch(
            ActionInvocation(
                invocation_id="invoke_conflict",
                action_name="reservation.slot.select",
                item_id="slot_1945",
                payload={"item_id": "slot_1945"},
            )
        )
    )
    with pytest.raises(IdempotencyConflictError):
        asyncio.run(
            surface.dispatch(
                ActionInvocation(
                    invocation_id="invoke_conflict",
                    action_name="reservation.slot.select",
                    item_id="slot_2015",
                    payload={"item_id": "slot_2015"},
                )
            )
        )


def test_host_bridge_rejects_forged_request_correlation() -> None:
    host = HostBridge()
    forged = artifact().model_copy(update={"request_id": "req_forged_001"})
    with pytest.raises(HostActionError, match="request_id does not match"):
        host.attach(request(), forged)


def test_attaching_from_the_declaration_checks_the_same_contract() -> None:
    """The LangGraph layer stores no request material, only what a tap is checked against."""
    host = HostBridge()
    original = request()
    declared = {
        "request_id": original.request_id,
        "catalog": original.render_target.catalog.model_dump(mode="json"),
        "actions": original.actions.model_dump(mode="json"),
    }
    invocation = ActionInvocation(
        invocation_id="invoke_dsh_002",
        action_name="reservation.slot.select",
        item_id="slot_1945",
        payload={"item_id": "slot_1945"},
    )
    from_request = host.attach(original, artifact()).create_action_event(invocation)
    from_declaration = host._attach_declared(
        **declared, artifact=artifact().model_dump(mode="json")
    ).create_action_event(invocation)
    assert from_declaration == from_request

    forged = artifact().model_copy(update={"request_id": "req_forged_001"})
    with pytest.raises(HostActionError, match="request_id does not match"):
        host._attach_declared(**declared, artifact=forged)
    other_catalog = {**declared, "catalog": {"id": "https://example.test/other", "version": "1"}}
    with pytest.raises(HostActionError, match="catalog does not match"):
        host._attach_declared(**other_catalog, artifact=artifact())
    undeclared = {**declared, "actions": {"allowed": [], "required": ["reservation.slot.select"]}}
    with pytest.raises(HostActionError, match="invalid generation contracts"):
        host._attach_declared(**undeclared, artifact=artifact())
    surface = host._attach_declared(
        **{**declared, "actions": {"allowed": [], "required": []}}, artifact=artifact()
    )
    with pytest.raises(HostActionError, match="not allowed"):
        surface.create_action_event(invocation)


@pytest.mark.parametrize("validator", ["foundation", "raw reference error"])
def test_an_unresolvable_payload_schema_ref_is_a_typed_refusal(
    validator: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Request validation refuses a $ref that resolves nowhere. A schema that reached the
    bridge some other way must still end in HostActionError, not a jsonschema error:
    Foundation's validator reports it, and the bridge also converts the raw reference error
    in case a validator lets it through."""
    if validator == "raw reference error":
        from jsonschema import Draft202012Validator

        import littlepress_integrations.host as host_module

        def unresolvable(action: Any, event: Any) -> None:
            list(Draft202012Validator({"$ref": "#/$defs/missing"}).iter_errors(event.payload))

        monkeypatch.setattr(host_module, "validate_action_event", unresolvable)
    surface = HostBridge().attach(request(), artifact())
    declared = surface._actions["reservation.slot.select"]
    broken = {**declared.payload_schema, "properties": {"item_id": {"$ref": "#/$defs/missing"}}}
    surface._actions[declared.name] = declared.model_copy(update={"payload_schema": broken})
    invocation = ActionInvocation(
        action_name="reservation.slot.select",
        item_id="slot_1945",
        payload={"item_id": "slot_1945"},
    )
    with pytest.raises(HostActionError, match="registered action payload_schema is invalid"):
        surface.create_action_event(invocation)
