import asyncio
from collections.abc import AsyncIterator, Iterable
import json

import httpx

import pytest
from starlette.responses import StreamingResponse

from littlepress_foundation.contracts import GenerationEvent, UsageSummary
import littlepress_integrations.cloud as cloud_module
from littlepress_integrations import CatalogTarget, ModelCatalog, ModelDefaults, ModelSummary
from littlepress_integrations.cloud import (
    CloudGenerator,
    CloudHttpError,
    CloudProtocolError,
    DEFAULT_GENERATION_PATH,
    DEFAULT_MODELS_PATH,
)

from _helpers import (
    FakeResponse,
    FakeTransport,
    cancel_response,
    completed,
    read_error,
    request,
    started,
)


def sse_chunks(events: Iterable[GenerationEvent]) -> list[bytes]:
    body = "".join(
        f": heartbeat\r\nid: {index}\r\ndata: {event.model_dump_json(exclude_none=True)}\r\n\r\n"
        for index, event in enumerate(events)
    ).encode()
    return [body[:1], body[1:9], body[9:37], body[37:]]


def operation_response() -> FakeResponse:
    return FakeResponse(
        [
            json.dumps(
                {
                    "run_id": "run_dsh_001",
                    "request_id": "req_dsh_001",
                    "status": "accepted",
                    "event_url": "/v1/widget-generations/run_dsh_001/events",
                    "status_url": "/v1/widget-generations/run_dsh_001",
                }
            ).encode()
        ],
        status_code=202,
        headers={"Content-Type": "application/json"},
    )


async def collect(values: AsyncIterator[GenerationEvent]) -> list[GenerationEvent]:
    return [value async for value in values]


def test_cloud_generator_sends_versioned_request_and_parses_chunked_sse() -> None:
    response = FakeResponse(sse_chunks([started(), completed()]))
    transport = FakeTransport(operation_response(), response)
    generator = CloudGenerator(
        base_url="https://cloud.example.test/",
        api_token="test-token",
        transport=transport,
        headers={"Idempotency-Key": "forged", "X-Partner-Tenant": "tenant_001"},
    )

    events = asyncio.run(collect(generator.generate(request())))

    assert [event.event for event in events] == ["started", "completed"]
    assert len(transport.requests) == 2
    create_request, event_request = transport.requests
    assert create_request.url == f"https://cloud.example.test{DEFAULT_GENERATION_PATH}"
    assert create_request.method == "POST"
    assert create_request.headers["Authorization"] == "Bearer test-token"
    assert create_request.headers["Idempotency-Key"] == "req_dsh_001"
    assert create_request.headers["X-LittlePress-Contract-Version"] == "1.0"
    assert create_request.headers["X-Partner-Tenant"] == "tenant_001"
    assert b'"request_id":"req_dsh_001"' in create_request.body
    assert (
        event_request.url == "https://cloud.example.test/v1/widget-generations/run_dsh_001/events"
    )
    assert event_request.method == "GET"
    assert event_request.headers["Accept"] == "text/event-stream"
    assert response.closed


def test_cloud_generator_rejects_out_of_order_and_truncated_streams() -> None:
    out_of_order = CloudGenerator(
        base_url="https://cloud.example.test",
        transport=FakeTransport(
            operation_response(),
            FakeResponse(sse_chunks([started(2), started(2)])),
            cancel_response(),
        ),
    )
    with pytest.raises(CloudProtocolError, match="sequence must strictly increase"):
        asyncio.run(collect(out_of_order.generate(request())))

    # With reconnection switched off, a truncated stream is a protocol error and the run
    # is cancelled on the way out, exactly as before.
    truncated = CloudGenerator(
        base_url="https://cloud.example.test",
        transport=FakeTransport(
            operation_response(),
            FakeResponse(sse_chunks([started()])),
            cancel_response(),
        ),
        max_reconnects=0,
    )
    with pytest.raises(CloudProtocolError, match="before a terminal event"):
        asyncio.run(collect(truncated.generate(request())))


def test_cloud_generator_resumes_a_truncated_stream_with_last_event_id() -> None:
    """Cloud Run caps a request's lifetime and replaces instances; clients must reconnect.

    The server replays everything after `Last-Event-ID`, so the resumed stream must pick up
    exactly where the first one stopped: no repeated event, no gap, and no cancel.
    """
    first = started()
    rest = completed()
    transport = FakeTransport(
        operation_response(),
        FakeResponse(sse_chunks([first])),  # closes before a terminal event
        FakeResponse(sse_chunks([rest])),  # the reconnect gets the remainder
    )
    generator = CloudGenerator(base_url="https://cloud.example.test", transport=transport)

    events = asyncio.run(collect(generator.generate(request())))

    assert [event.event for event in events] == ["started", "completed"]
    assert [event.sequence for event in events] == [first.sequence, rest.sequence]
    gets = [req for req in transport.requests if req.method == "GET"]
    assert len(gets) == 2, "one stream, one resume"
    assert "Last-Event-ID" not in gets[0].headers
    assert gets[1].headers["Last-Event-ID"] == str(first.sequence)
    assert not transport.requests[-1].url.endswith("/cancel"), "a resumed run is not cancelled"


def test_cloud_generator_resumes_after_midstream_transport_error() -> None:
    first = started()
    interrupted = FakeResponse(sse_chunks([first]), error_after_chunks=read_error())
    transport = FakeTransport(
        operation_response(),
        interrupted,
        FakeResponse(sse_chunks([completed()])),
    )
    generator = CloudGenerator(base_url="https://cloud.example.test", transport=transport)

    events = asyncio.run(collect(generator.generate(request())))

    assert [event.event for event in events] == ["started", "completed"]
    gets = [req for req in transport.requests if req.method == "GET"]
    assert len(gets) == 2
    assert gets[1].headers["Last-Event-ID"] == str(first.sequence)
    assert interrupted.closed


def test_cloud_generator_retries_event_stream_connect_error() -> None:
    transport = FakeTransport(
        operation_response(),
        read_error("connect reset"),
        FakeResponse(sse_chunks([started(), completed()])),
    )
    generator = CloudGenerator(base_url="https://cloud.example.test", transport=transport)

    events = asyncio.run(collect(generator.generate(request())))

    assert [event.event for event in events] == ["started", "completed"]
    gets = [req for req in transport.requests if req.method == "GET"]
    assert len(gets) == 2
    assert all("Last-Event-ID" not in get.headers for get in gets)


def test_cloud_generator_gives_up_after_the_reconnect_budget() -> None:
    """Endless truncation must end in an error, not an endless loop."""
    transport = FakeTransport(
        operation_response(),
        FakeResponse(sse_chunks([started()])),
        FakeResponse(sse_chunks([])),  # reconnect 1: nothing new
        FakeResponse(sse_chunks([])),  # reconnect 2: nothing new
        cancel_response(),
    )
    generator = CloudGenerator(
        base_url="https://cloud.example.test", transport=transport, max_reconnects=2
    )
    with pytest.raises(CloudProtocolError, match="reconnecting 2 time"):
        asyncio.run(collect(generator.generate(request())))
    gets = [req for req in transport.requests if req.method == "GET"]
    assert len(gets) == 3
    assert transport.requests[-1].url.endswith("/cancel")


def test_cloud_generator_cancels_after_transport_reconnect_exhaustion() -> None:
    transport = FakeTransport(
        operation_response(),
        read_error(),
        read_error(),
        cancel_response(),
    )
    generator = CloudGenerator(
        base_url="https://cloud.example.test", transport=transport, max_reconnects=1
    )

    with pytest.raises(CloudProtocolError, match="transport failed.*reconnecting 1 time"):
        asyncio.run(collect(generator.generate(request())))

    assert len([req for req in transport.requests if req.method == "GET"]) == 2
    assert transport.requests[-1].url.endswith("/cancel")


def test_cloud_generator_rejects_wrong_media_type_and_correlation() -> None:
    wrong_media = CloudGenerator(
        base_url="https://cloud.example.test",
        transport=FakeTransport(
            operation_response(),
            FakeResponse([b"{}"], headers={"Content-Type": "application/json"}),
            cancel_response(),
        ),
    )
    with pytest.raises(CloudProtocolError, match="text/event-stream"):
        asyncio.run(collect(wrong_media.generate(request())))

    mismatched = started().model_copy(update={"request_id": "req_other_001"})
    wrong_request = CloudGenerator(
        base_url="https://cloud.example.test",
        transport=FakeTransport(
            operation_response(),
            FakeResponse(sse_chunks([mismatched])),
            cancel_response(),
        ),
    )
    with pytest.raises(CloudProtocolError, match="request_id does not match"):
        asyncio.run(collect(wrong_request.generate(request())))


def _refusal(status_code: int, message: str) -> FakeResponse:
    body = {"error": {"code": "validation", "message": message, "retryable": False}}
    return FakeResponse(
        [json.dumps(body).encode()],
        status_code=status_code,
        headers={"Content-Type": "application/json"},
    )


def test_cloud_http_error_carries_the_sentence_cloud_wrote() -> None:
    """A Cloud refusal is `{"error": {...}}`; the host sees `error.message` and the status."""
    transport = FakeTransport(_refusal(409, "Idempotency-Key was already used."))
    generator = CloudGenerator(base_url="https://cloud.example.test", transport=transport)
    with pytest.raises(CloudHttpError) as http_error:
        asyncio.run(collect(generator.generate(request())))
    assert http_error.value.status == 409
    assert str(http_error.value) == (
        "Cloud generation request failed with HTTP 409: Idempotency-Key was already used."
    )


def test_cloud_http_error_keeps_what_a_program_branches_on() -> None:
    """Code, retryable, the wait and details survive, so a host can decide what to do."""
    body = {
        "error": {
            "code": "quota",
            "message": "Too many generations are running.",
            "retryable": True,
            "retry_after_ms": 47_570_000,
            "details": [
                {
                    "code": "concurrency_limit",
                    "path": "",
                    "message": "Too many generations are running.",
                }
            ],
        }
    }
    transport = FakeTransport(
        FakeResponse(
            [json.dumps(body).encode()],
            status_code=429,
            headers={"Content-Type": "application/json", "Retry-After": "47570"},
        )
    )
    generator = CloudGenerator(base_url="https://cloud.example.test", transport=transport)
    with pytest.raises(CloudHttpError) as http_error:
        asyncio.run(collect(generator.generate(request())))
    error = http_error.value
    assert error.status == 429
    assert error.error is not None
    assert error.error.retry_after_ms == 47_570_000
    assert error.error.code == "quota"
    assert error.error.retryable is True
    assert [(detail.code, detail.path) for detail in error.error.details] == [
        ("concurrency_limit", "")
    ]


def test_cloud_http_error_shows_a_message_that_does_not_match_the_contract() -> None:
    """The sentence is still shown; only a full GenerationError is handed to a program."""
    transport = FakeTransport(
        FakeResponse(
            [json.dumps({"error": {"message": "Try again later."}}).encode()],
            status_code=500,
            headers={"Content-Type": "application/json"},
        )
    )
    generator = CloudGenerator(base_url="https://cloud.example.test", transport=transport)
    with pytest.raises(CloudHttpError) as http_error:
        asyncio.run(collect(generator.generate(request())))
    assert (
        str(http_error.value) == "Cloud generation request failed with HTTP 500: Try again later."
    )
    assert http_error.value.error is None


@pytest.mark.parametrize("chunk_size", [512, 100_000])
def test_cloud_http_error_reads_all_details_before_parsing(chunk_size: int) -> None:
    message = "错误🧪" * 160
    body = json.dumps(
        {
            "error": {
                "code": "validation",
                "message": message,
                "retryable": False,
                "retry_after_ms": None,
                "details": [
                    {
                        "code": "unknown_field",
                        "path": f"/unexpected_field_{index}",
                        "message": "This field is not allowed.",
                    }
                    for index in range(32)
                ],
            }
        }
    ).encode()
    assert len(body) > 2048
    response = FakeResponse(
        [body[index : index + chunk_size] for index in range(0, len(body), chunk_size)],
        status_code=422,
        headers={"Content-Type": "application/json"},
    )
    generator = CloudGenerator(
        base_url="https://cloud.example.test", transport=FakeTransport(response)
    )
    with pytest.raises(CloudHttpError) as http_error:
        asyncio.run(collect(generator.generate(request())))
    assert http_error.value.status == 422
    assert str(http_error.value) == f"Cloud generation request failed with HTTP 422: {message}"
    assert response.closed


def test_cloud_http_error_stops_reading_an_oversized_body() -> None:
    body = json.dumps({"error": {"message": "Do not display this."}, "padding": "x" * 300_000})
    response = FakeResponse([body.encode()], status_code=502)
    generator = CloudGenerator(
        base_url="https://cloud.example.test", transport=FakeTransport(response)
    )
    with pytest.raises(CloudHttpError) as http_error:
        asyncio.run(collect(generator.generate(request())))
    assert str(http_error.value) == "Cloud generation request failed with HTTP 502."
    assert response.closed


def test_cloud_http_error_reports_only_the_status_when_the_body_is_not_a_refusal() -> None:
    """A proxy's HTML page is not a sentence Cloud wrote, so none of it is repeated."""
    transport = FakeTransport(
        FakeResponse(
            [b"<html>502 Bad Gateway</html>"],
            status_code=502,
            headers={"Content-Type": "text/html"},
        )
    )
    generator = CloudGenerator(base_url="https://cloud.example.test", transport=transport)
    with pytest.raises(CloudHttpError) as http_error:
        asyncio.run(collect(generator.generate(request())))
    assert http_error.value.status == 502
    assert str(http_error.value) == "Cloud generation request failed with HTTP 502."


def test_cloud_generator_does_not_retry_http_or_protocol_errors() -> None:
    http_transport = FakeTransport(
        operation_response(),
        _refusal(400, "Last-Event-ID is not an integer."),
        cancel_response(),
    )
    http_generator = CloudGenerator(base_url="https://cloud.example.test", transport=http_transport)
    with pytest.raises(CloudHttpError) as http_error:
        asyncio.run(collect(http_generator.generate(request())))
    assert http_error.value.status == 400
    assert str(http_error.value) == (
        "Cloud event stream failed with HTTP 400: Last-Event-ID is not an integer."
    )
    assert len([req for req in http_transport.requests if req.method == "GET"]) == 1
    assert http_transport.requests[-1].url.endswith("/cancel")

    protocol_transport = FakeTransport(
        operation_response(),
        FakeResponse(sse_chunks([started(2), started(2)])),
        cancel_response(),
    )
    protocol_generator = CloudGenerator(
        base_url="https://cloud.example.test", transport=protocol_transport
    )
    with pytest.raises(CloudProtocolError, match="sequence must strictly increase"):
        asyncio.run(collect(protocol_generator.generate(request())))
    assert len([req for req in protocol_transport.requests if req.method == "GET"]) == 1
    assert protocol_transport.requests[-1].url.endswith("/cancel")


def _outage(status_code: int, *, cloud_body: bool) -> FakeResponse:
    if not cloud_body:
        return FakeResponse(
            [b"<html>Bad Gateway</html>"],
            status_code=status_code,
            headers={"Content-Type": "text/html"},
        )
    body = {
        "error": {
            "code": "internal",
            "message": "An internal service error occurred.",
            "retryable": True,
            "retry_after_ms": 1000,
        }
    }
    return FakeResponse(
        [json.dumps(body).encode()],
        status_code=status_code,
        headers={"Content-Type": "application/json"},
    )


@pytest.mark.parametrize(("status_code", "cloud_body"), [(500, True), (502, False)])
def test_cloud_generator_reconnects_after_a_temporary_event_stream_error(
    status_code: int, cloud_body: bool
) -> None:
    """A 5xx on the event stream says nothing about the run, which is still going."""
    transport = FakeTransport(
        operation_response(),
        _outage(status_code, cloud_body=cloud_body),
        FakeResponse(sse_chunks([started(), completed()])),
    )
    generator = CloudGenerator(base_url="https://cloud.example.test", transport=transport)

    events = asyncio.run(collect(generator.generate(request())))

    assert [event.event for event in events] == ["started", "completed"]
    assert len([req for req in transport.requests if req.method == "GET"]) == 2
    assert not any(req.url.endswith("/cancel") for req in transport.requests)


@pytest.mark.parametrize("retry_after_ms", [60_000, 100, 0, None])
def test_cloud_generator_waits_for_cloud_without_shortening_backoff(
    monkeypatch: pytest.MonkeyPatch, retry_after_ms: int | None
) -> None:
    waits: list[float] = []

    async def record_sleep(seconds: float) -> None:
        waits.append(seconds)

    monkeypatch.setattr(asyncio, "sleep", record_sleep)
    body = {
        "error": {
            "code": "quota",
            "message": "Wait before retrying.",
            "retryable": True,
            "retry_after_ms": retry_after_ms,
        }
    }
    transport = FakeTransport(
        operation_response(),
        FakeResponse([json.dumps(body).encode()], status_code=429),
        FakeResponse(sse_chunks([started(), completed()])),
    )
    generator = CloudGenerator(base_url="https://cloud.example.test", transport=transport)
    asyncio.run(collect(generator.generate(request())))
    assert waits == [max(0.25, (retry_after_ms or 0) / 1000)]
    assert len([req for req in transport.requests if req.method == "GET"]) == 2


def test_cloud_generator_can_cancel_while_waiting_for_cloud(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        entered_wait = asyncio.Event()

        async def wait_for_cancellation(seconds: float) -> None:
            assert seconds == 60
            entered_wait.set()
            await asyncio.Future[None]()

        monkeypatch.setattr(asyncio, "sleep", wait_for_cancellation)
        body = {
            "error": {
                "code": "quota",
                "message": "Wait before retrying.",
                "retryable": True,
                "retry_after_ms": 60_000,
            }
        }
        transport = FakeTransport(
            operation_response(),
            FakeResponse([json.dumps(body).encode()], status_code=429),
            cancel_response(),
        )
        generator = CloudGenerator(base_url="https://cloud.example.test", transport=transport)
        output = asyncio.create_task(collect(generator.generate(request())))
        await entered_wait.wait()
        output.cancel()
        with pytest.raises(asyncio.CancelledError):
            await output
        assert len([req for req in transport.requests if req.method == "GET"]) == 1
        assert transport.requests[-1].url.endswith("/cancel")

    asyncio.run(scenario())


def test_cloud_generator_gives_up_on_a_lasting_event_stream_error() -> None:
    transport = FakeTransport(
        operation_response(),
        _outage(503, cloud_body=True),
        _outage(503, cloud_body=True),
        cancel_response(),
    )
    generator = CloudGenerator(
        base_url="https://cloud.example.test", transport=transport, max_reconnects=1
    )

    with pytest.raises(CloudProtocolError, match="retryable HTTP error") as failure:
        asyncio.run(collect(generator.generate(request())))

    assert isinstance(failure.value.__cause__, CloudHttpError)
    assert failure.value.__cause__.status == 503
    assert transport.requests[-1].url.endswith("/cancel")


def test_closing_cloud_generation_iterator_closes_response() -> None:
    response = FakeResponse(sse_chunks([started(), completed()]))
    transport = FakeTransport(operation_response(), response, cancel_response())
    generator = CloudGenerator(
        base_url="https://cloud.example.test",
        transport=transport,
    )

    async def read_one_and_close() -> None:
        stream = generator.generate(request())
        assert (await anext(stream)).event == "started"
        await stream.aclose()  # type: ignore[attr-defined]

    asyncio.run(read_one_and_close())

    assert response.closed
    assert len([req for req in transport.requests if req.method == "GET"]) == 1
    assert transport.requests[-1].url.endswith("/cancel")


def test_streaming_response_disconnect_still_cancels_cloud_run(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Starlette cancels its response task after ``http.disconnect``.

    The SDK must still send the cooperative Cloud cancellation after it has yielded the
    first event, even though the task that owns the SDK iterator is already being cancelled.
    """

    async def scenario() -> None:
        cancel_sent = asyncio.Event()
        release_events = asyncio.Event()
        body_started = asyncio.Event()
        sent_messages: list[dict[str, object]] = []

        class HeldEventStream(httpx.AsyncByteStream):
            async def __aiter__(self) -> AsyncIterator[bytes]:
                yield f"data: {started().model_dump_json(exclude_none=True)}\n\n".encode()
                await release_events.wait()

        async def handle(request: httpx.Request) -> httpx.Response:
            if request.url.path == DEFAULT_GENERATION_PATH:
                return httpx.Response(
                    202,
                    json={
                        "run_id": "run_dsh_001",
                        "request_id": "req_dsh_001",
                        "status": "accepted",
                        "event_url": "/v1/widget-generations/run_dsh_001/events",
                        "status_url": "/v1/widget-generations/run_dsh_001",
                    },
                )
            if request.url.path.endswith("/events"):
                return httpx.Response(
                    200,
                    headers={"Content-Type": "text/event-stream"},
                    stream=HeldEventStream(),
                )
            if request.url.path.endswith("/cancel"):
                # A real socket send has an async checkpoint. Without one, MockTransport can
                # finish inline before Starlette's AnyIO cancel scope cancels this task again.
                await asyncio.sleep(0)
                cancel_sent.set()
                return httpx.Response(200, json={"status": "cancelled"})
            raise AssertionError(f"Unexpected request: {request.method} {request.url}")

        mock_transport = httpx.MockTransport(handle)
        real_async_client = httpx.AsyncClient

        def mock_async_client(*args: object, **kwargs: object) -> httpx.AsyncClient:
            assert "transport" not in kwargs
            return real_async_client(*args, transport=mock_transport, **kwargs)

        monkeypatch.setattr(httpx, "AsyncClient", mock_async_client)
        generator = CloudGenerator(base_url="https://cloud.example.test")

        async def body() -> AsyncIterator[str]:
            async for event in generator.generate(request()):
                yield f"data: {event.model_dump_json(exclude_none=True)}\n\n"

        response = StreamingResponse(body(), media_type="text/event-stream")

        async def receive() -> dict[str, object]:
            await body_started.wait()
            return {"type": "http.disconnect"}

        async def send(message: dict[str, object]) -> None:
            sent_messages.append(message)
            if message["type"] == "http.response.body" and message.get("body"):
                body_started.set()

        await response(
            {"type": "http", "asgi": {"spec_version": "2.3"}},
            receive,
            send,
        )

        assert body_started.is_set(), "the started event reached the ASGI client"
        assert cancel_sent.is_set(), "disconnecting the ASGI client cancels the Cloud run"
        assert any(message["type"] == "http.response.body" for message in sent_messages)

    asyncio.run(scenario())


def test_cancel_cleanup_timeout_preserves_caller_cancellation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A stuck Cloud cancellation cannot keep a cancelled caller alive indefinitely."""
    assert cloud_module._CANCEL_CLEANUP_TIMEOUT_SECONDS == 1.0
    monkeypatch.setattr(cloud_module, "_CANCEL_CLEANUP_TIMEOUT_SECONDS", 0.01)

    async def scenario() -> None:
        first_event_sent = asyncio.Event()
        cancel_started = asyncio.Event()

        class HeldEventResponse(FakeResponse):
            def aiter_bytes(self) -> AsyncIterator[bytes]:
                async def iterate() -> AsyncIterator[bytes]:
                    yield f"data: {started().model_dump_json(exclude_none=True)}\n\n".encode()
                    await asyncio.Future[None]()

                return iterate()

        class HangingCancelTransport(FakeTransport):
            async def send(self, outbound: cloud_module.HttpRequest) -> FakeResponse:
                self.requests.append(outbound)
                if outbound.url.endswith("/cancel"):
                    cancel_started.set()
                    await asyncio.Future[None]()
                outcome = self.outcomes.pop(0)
                assert isinstance(outcome, FakeResponse)
                return outcome

        transport = HangingCancelTransport(operation_response(), HeldEventResponse([]))
        generator = CloudGenerator(base_url="https://cloud.example.test", transport=transport)

        async def read_until_cancelled() -> None:
            stream = generator.generate(request())
            assert (await anext(stream)).event == "started"
            first_event_sent.set()
            await anext(stream)

        output = asyncio.create_task(read_until_cancelled())
        await first_event_sent.wait()
        output.cancel()

        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(asyncio.shield(output), timeout=0.2)

        assert cancel_started.is_set(), "cleanup tried the remote cancellation before timing out"
        assert transport.requests[-1].url.endswith("/cancel")

    asyncio.run(scenario())


def test_cloud_generator_rejects_invalid_reconnect_budget() -> None:
    with pytest.raises(ValueError, match="non-negative integer"):
        CloudGenerator(
            base_url="https://cloud.example.test", transport=FakeTransport(), max_reconnects=-1
        )


def test_cloud_generator_asks_for_partial_ui_only_when_configured() -> None:
    plain = CloudGenerator(base_url="https://cloud.example.test", transport=FakeTransport())
    partial = CloudGenerator(
        base_url="https://cloud.example.test", transport=FakeTransport(), partial_ui=True
    )
    assert plain._create_url == f"https://cloud.example.test{DEFAULT_GENERATION_PATH}"
    assert (
        partial._create_url
        == f"https://cloud.example.test{DEFAULT_GENERATION_PATH}?partial_ui=true"
    )


def test_cloud_generator_keeps_working_when_the_server_adds_fields() -> None:
    # The contract only adds fields within a version, so the server may send one this
    # client was built without. The stream must still be read, not rejected.
    newer = json.loads(completed().model_dump_json(exclude_none=True))
    newer["answer_preview"] = "not in this client's schema"
    newer["artifact"]["checks"] = {"warnings": []}
    body = "".join(
        f"id: {index}\r\ndata: {json.dumps(event)}\r\n\r\n"
        for index, event in enumerate(
            [json.loads(started().model_dump_json(exclude_none=True)), newer]
        )
    ).encode()
    transport = FakeTransport(operation_response(), FakeResponse([body]))
    generator = CloudGenerator(
        base_url="https://cloud.example.test/", api_token="test-token", transport=transport
    )

    events = asyncio.run(collect(generator.generate(request())))

    assert [event.event for event in events] == ["started", "completed"]
    assert events[1].artifact is not None


def test_create_without_an_answer_is_sent_again_with_the_same_key() -> None:
    """Cloud may have created the run; the same Idempotency-Key finds it instead of a second one."""
    transport = FakeTransport(
        read_error("connection reset before the answer"),
        operation_response(),
        FakeResponse(sse_chunks([started(), completed()])),
    )
    generator = CloudGenerator(base_url="https://cloud.example.test", transport=transport)

    events = asyncio.run(collect(generator.generate(request())))

    assert [event.event for event in events] == ["started", "completed"]
    first, second = transport.requests[:2]
    assert (first.method, second.method) == ("POST", "POST")
    assert first.headers["Idempotency-Key"] == second.headers["Idempotency-Key"] == "req_dsh_001"


def test_create_gives_up_after_the_reconnect_budget() -> None:
    transport = FakeTransport(read_error(), read_error(), read_error())
    generator = CloudGenerator(
        base_url="https://cloud.example.test", transport=transport, max_reconnects=2
    )
    with pytest.raises(httpx.ReadError):
        asyncio.run(collect(generator.generate(request())))
    assert len(transport.requests) == 3


def test_create_answer_cut_mid_body_is_sent_again_with_the_same_key() -> None:
    """The 202 status line arrived, then the connection dropped inside the body: still no run id."""
    cut = FakeResponse(
        [b'{"run_id":"'],
        status_code=202,
        headers={"Content-Type": "application/json"},
        error_after_chunks=read_error("connection reset inside the body"),
    )
    transport = FakeTransport(
        cut, operation_response(), FakeResponse(sse_chunks([started(), completed()]))
    )
    generator = CloudGenerator(
        base_url="https://cloud.example.test", transport=transport, max_reconnects=2
    )

    events = asyncio.run(collect(generator.generate(request())))

    assert [event.event for event in events] == ["started", "completed"]
    posts = [sent for sent in transport.requests if sent.method == "POST"]
    assert len(posts) == 2
    assert posts[0].headers["Idempotency-Key"] == posts[1].headers["Idempotency-Key"]
    assert cut.closed


def _json_response(value: object) -> FakeResponse:
    import json

    return FakeResponse([json.dumps(value).encode()], headers={"Content-Type": "application/json"})


def test_list_models_uses_the_authenticated_metadata_endpoint() -> None:
    payload = {
        "models": [
            {
                "id": "lmstudio/team/model-v1",
                "provider": "lmstudio",
                "model": "team/model-v1",
                "later_field": True,
            }
        ],
        "defaults": {
            "widget": "lmstudio/team/model-v1",
            "report": "lmstudio/team/model-v1",
            "later_field": True,
        },
        "later_field": True,
    }
    transport = FakeTransport(_json_response(payload))
    client = CloudGenerator(
        base_url="https://cloud.example.test/",
        api_token="server-token",
        headers={"X-Partner-Tenant": "tenant_001"},
        transport=transport,
    )

    catalog = asyncio.run(client.list_models())

    assert catalog == ModelCatalog(
        models=(
            ModelSummary(
                id="lmstudio/team/model-v1",
                provider="lmstudio",
                model="team/model-v1",
            ),
        ),
        defaults=ModelDefaults(widget="lmstudio/team/model-v1", report="lmstudio/team/model-v1"),
    )
    request = transport.requests[0]
    assert (request.method, request.url, request.body) == (
        "GET",
        f"https://cloud.example.test{DEFAULT_MODELS_PATH}",
        b"",
    )
    assert request.headers["Authorization"] == "Bearer server-token"
    assert request.headers["X-Partner-Tenant"] == "tenant_001"
    assert request.headers["X-LittlePress-Contract-Version"] == "1.0"
    assert request.headers["Accept"] == "application/json"


@pytest.mark.parametrize(
    "payload",
    [
        [],
        {"models": {}, "defaults": {"widget": None, "report": None}},
        {
            "models": [{"id": 1, "provider": "gemini", "model": "flash"}],
            "defaults": {"widget": None, "report": None},
        },
        {"models": [], "defaults": {"widget": None}},
    ],
)
def test_list_models_rejects_an_invalid_response(payload: object) -> None:
    client = CloudGenerator(
        base_url="https://cloud.example.test",
        transport=FakeTransport(_json_response(payload)),
    )

    with pytest.raises(CloudProtocolError, match="invalid response"):
        asyncio.run(client.list_models())


def test_list_models_keeps_cloud_http_errors() -> None:
    client = CloudGenerator(
        base_url="https://cloud.example.test",
        transport=FakeTransport(_refusal(401, "Bearer project credential missing or unknown.")),
    )

    with pytest.raises(CloudHttpError) as failure:
        asyncio.run(client.list_models())

    assert failure.value.status == 401


def test_list_catalogs_uses_the_authenticated_catalog_endpoint() -> None:
    transport = FakeTransport(
        _json_response(
            {
                "catalogs": [
                    {
                        "id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
                        "version": "1.0.0",
                        "protocol": "a2ui",
                        "protocol_version": "1.0",
                        "component_count": 32,
                        "components": ["LPText_Default"],
                    }
                ],
                "future_field": True,
            }
        )
    )
    client = CloudGenerator(
        base_url="https://cloud.example.test/",
        api_token="server-token",
        headers={"X-Partner-Tenant": "tenant_001"},
        transport=transport,
    )

    catalogs = asyncio.run(client.list_catalogs())

    assert catalogs == (
        CatalogTarget(
            id="https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
            version="1.0.0",
            protocol="a2ui",
            protocol_version="1.0",
        ),
    )
    request = transport.requests[0]
    assert (request.method, request.url, request.body) == (
        "GET",
        "https://cloud.example.test/v1/catalogs",
        b"",
    )
    assert request.headers["Authorization"] == "Bearer server-token"
    assert request.headers["X-Partner-Tenant"] == "tenant_001"
    assert request.headers["X-LittlePress-Contract-Version"] == "1.0"
    assert request.headers["Accept"] == "application/json"


@pytest.mark.parametrize(
    "response",
    [
        _json_response([]),
        _json_response({"catalogs": {}}),
        _json_response(
            {
                "catalogs": [
                    {
                        "id": "catalog",
                        "version": "1",
                        "protocol": "a2ui",
                    }
                ]
            }
        ),
        FakeResponse([b"not-json"], headers={"Content-Type": "application/json"}),
    ],
)
def test_list_catalogs_rejects_invalid_responses(response: FakeResponse) -> None:
    client = CloudGenerator(
        base_url="https://cloud.example.test",
        transport=FakeTransport(response),
    )

    with pytest.raises(CloudProtocolError):
        asyncio.run(client.list_catalogs())


def test_list_catalogs_keeps_cloud_http_errors() -> None:
    client = CloudGenerator(
        base_url="https://cloud.example.test",
        transport=FakeTransport(_refusal(403, "Catalog is not available to this project.")),
    )

    with pytest.raises(CloudHttpError) as failure:
        asyncio.run(client.list_catalogs())

    assert failure.value.status == 403


@pytest.mark.parametrize("status", ["completed", "failed", "cancelled"])
def test_get_final_usage_reads_a_terminal_widget_operation(status: str) -> None:
    payload = {
        "run_id": "run_dsh_001",
        "request_id": "req_dsh_001",
        "status": status,
        "usage": {
            "provider": "gemini",
            "model": "gemini-2.5-flash",
            "input_tokens": 21,
            "output_tokens": 8,
            "reasoning_tokens": 3,
            "estimated_cost_usd": 0.0012,
            "model_calls": 2,
        },
    }
    transport = FakeTransport(_json_response(payload))
    client = CloudGenerator(
        base_url="https://cloud.example.test",
        api_token="server-token",
        transport=transport,
    )

    usage = asyncio.run(client.get_final_usage("run_dsh_001"))

    assert usage == UsageSummary.model_validate(payload["usage"])
    query = transport.requests[0]
    assert (query.method, query.url, query.body) == (
        "GET",
        "https://cloud.example.test/v1/widget-generations/run_dsh_001",
        b"",
    )
    assert query.headers["Authorization"] == "Bearer server-token"
    assert query.headers["Accept"] == "application/json"
    assert query.headers["X-LittlePress-Contract-Version"] == "1.0"


@pytest.mark.parametrize(
    ("payload", "error_type", "message"),
    [
        (
            {"run_id": "run_dsh_001", "status": "running", "usage": {}},
            ValueError,
            "Final usage is unavailable",
        ),
        (
            {"run_id": "run.other", "status": "completed", "usage": {}},
            CloudProtocolError,
            "run_id does not match",
        ),
        (
            {"run_id": "run_dsh_001", "status": "unknown", "usage": {}},
            CloudProtocolError,
            "invalid operation status",
        ),
        (
            {"run_id": "run_dsh_001", "status": [], "usage": {}},
            CloudProtocolError,
            "invalid operation status",
        ),
        (
            {"run_id": "run_dsh_001", "status": {}, "usage": {}},
            CloudProtocolError,
            "invalid operation status",
        ),
        (
            {
                "run_id": "run_dsh_001",
                "status": "completed",
                "usage": {"input_tokens": -1},
            },
            CloudProtocolError,
            "no valid usage summary",
        ),
    ],
)
def test_get_final_usage_rejects_nonfinal_or_invalid_operations(
    payload: object, error_type: type[Exception], message: str
) -> None:
    client = CloudGenerator(
        base_url="https://cloud.example.test",
        transport=FakeTransport(_json_response(payload)),
    )
    with pytest.raises(error_type, match=message):
        asyncio.run(client.get_final_usage("run_dsh_001"))


def test_get_final_usage_keeps_cloud_http_errors() -> None:
    response = FakeResponse(
        [b'{"error":{"code":"auth","message":"Not found.","retryable":false}}'],
        status_code=404,
        headers={"Content-Type": "application/json"},
    )
    client = CloudGenerator(
        base_url="https://cloud.example.test", transport=FakeTransport(response)
    )

    with pytest.raises(CloudHttpError) as failure:
        asyncio.run(client.get_final_usage("run_dsh_001"))

    assert failure.value.status == 404


def test_get_final_usage_quotes_the_complete_widget_run_id_as_one_path_segment() -> None:
    run_id = "run/team #1"
    transport = FakeTransport(
        _json_response({"run_id": run_id, "status": "completed", "usage": {}})
    )
    client = CloudGenerator(
        base_url="https://cloud.example.test",
        transport=transport,
    )

    asyncio.run(client.get_final_usage(run_id))

    assert transport.requests[0].url == (
        "https://cloud.example.test/v1/widget-generations/run%2Fteam%20%231"
    )


def test_refresh_sends_arbitrary_raw_json_and_returns_complete_artifact() -> None:
    from _helpers import artifact

    latest = artifact().model_copy(update={"revision": 2})
    data = [{"tool": "availability", "result": {"items": [{"id": "slot_2015"}]}}]
    transport = FakeTransport(
        _json_response(
            {
                "run_id": latest.run_id,
                "request_id": latest.request_id,
                "surface_id": latest.surface_id,
                "revision": 2,
            }
        ),
        _json_response(
            {
                "run_id": latest.run_id,
                "request_id": latest.request_id,
                "artifact": latest.model_dump(mode="json"),
            }
        ),
    )
    client = CloudGenerator(
        base_url="https://cloud.example.test",
        api_token="server-token",
        transport=transport,
        engine="offline",
        partial_ui=True,
    )
    recovered = asyncio.run(client.update_data(request(), latest.run_id, data))
    assert recovered == latest
    assert (
        transport.requests[0].url
        == "https://cloud.example.test/v1/widget-generations/run_dsh_001/data-updates"
    )
    assert json.loads(transport.requests[0].body) == {"data": data}
    assert (
        transport.requests[1].url == "https://cloud.example.test/v1/widget-generations/run_dsh_001"
    )
    assert transport.requests[0].headers["Authorization"] == "Bearer server-token"


def test_recovery_after_lost_refresh_reply_does_not_repeat_the_write() -> None:
    from _helpers import artifact

    latest = artifact().model_copy(update={"revision": 3})
    transport = FakeTransport(
        httpx.ReadError("reply lost after commit"),
        _json_response(
            {
                "run_id": latest.run_id,
                "request_id": latest.request_id,
                "artifact": latest.model_dump(mode="json"),
            }
        ),
    )
    client = CloudGenerator(base_url="https://cloud.example.test", transport=transport)

    async def scenario() -> None:
        with pytest.raises(httpx.ReadError):
            await client.update_data(request(), latest.run_id, False)
        recovered = await client.get_artifact(request(), latest.run_id)
        assert recovered.revision == 3

    asyncio.run(scenario())
    assert [outbound.method for outbound in transport.requests] == ["POST", "GET"]


def test_recovery_needs_only_the_request_id() -> None:
    """A LangGraph card keeps the request_id, not the request: recovery must work with it."""
    from _helpers import artifact

    latest = artifact().model_copy(update={"revision": 3})
    answer = {
        "run_id": latest.run_id,
        "request_id": latest.request_id,
        "artifact": latest.model_dump(mode="json"),
    }
    transport = FakeTransport(_json_response(answer), _json_response(answer))
    client = CloudGenerator(base_url="https://cloud.example.test", transport=transport)

    recovered = asyncio.run(client.get_artifact("req_dsh_001", latest.run_id))
    assert recovered == latest
    with pytest.raises(CloudProtocolError, match="correlation"):
        asyncio.run(client.get_artifact("req_other_001", latest.run_id))


@pytest.mark.parametrize("failure", ["run", "request", "artifact", "stale"])
def test_refresh_rejects_correlation_changes_or_stale_recovery(failure: str) -> None:
    from _helpers import artifact

    latest = artifact().model_copy(update={"revision": 0 if failure == "stale" else 2})
    serialized = latest.model_dump(mode="json")
    if failure == "artifact":
        serialized["request_id"] = "request.other"
    transport = FakeTransport(
        _json_response(
            {
                "run_id": latest.run_id,
                "request_id": latest.request_id,
                "surface_id": latest.surface_id,
                "revision": 2,
            }
        ),
        _json_response(
            {
                "run_id": "run.other" if failure == "run" else latest.run_id,
                "request_id": "request.other" if failure == "request" else latest.request_id,
                "artifact": serialized,
            }
        ),
    )
    client = CloudGenerator(base_url="https://cloud.example.test", transport=transport)
    with pytest.raises(CloudProtocolError):
        asyncio.run(client.update_data(request(), latest.run_id, 0))


def test_empty_collection_refresh_is_allowed_but_initial_generation_still_needs_material() -> None:
    from _helpers import artifact

    latest = artifact().model_copy(update={"revision": 1})
    original = request().model_copy(update={"data": [{"id": "a", "title": "Alpha"}]})
    transport = FakeTransport(
        _json_response(
            {
                "run_id": latest.run_id,
                "request_id": latest.request_id,
                "surface_id": latest.surface_id,
                "revision": 1,
            }
        ),
        _json_response(
            {
                "run_id": latest.run_id,
                "request_id": latest.request_id,
                "artifact": latest.model_dump(mode="json"),
            }
        ),
    )
    client = CloudGenerator(base_url="https://cloud.example.test", transport=transport)
    with pytest.raises(CloudProtocolError):
        client.generate(original.model_copy(update={"data": []}))
    assert transport.requests == []
    recovered = asyncio.run(client.update_data(original, latest.run_id, []))
    assert recovered.revision == 1
    assert json.loads(transport.requests[0].body) == {"data": []}


def test_empty_refresh_support_retains_json_types_and_complete_input_budgets() -> None:
    from typing import Any

    deep: Any = 1
    for _ in range(200):
        deep = [deep]
    transport = FakeTransport()
    client = CloudGenerator(base_url="https://cloud.example.test", transport=transport)
    for data in (float("nan"), object(), deep, "x" * (1024 * 1024)):
        with pytest.raises(CloudProtocolError):
            asyncio.run(client.update_data(request(), "run_dsh_001", data))
    assert transport.requests == []


def test_delayed_async_subscription_delivers_a_completed_only_artifact() -> None:
    """A late subscriber may get only ``completed``, as on PostgreSQL: no ``started`` or
    ``surface`` before it, and a sequence that does not start at 0. That event holds the
    full result, and the client neither waits for a ``surface`` nor asks again."""
    from _helpers import artifact

    late = completed(sequence=7)
    transport = FakeTransport(operation_response(), FakeResponse(sse_chunks([late])))
    generator = CloudGenerator(base_url="https://cloud.example.test", transport=transport)
    events = asyncio.run(collect(generator.generate(request())))
    assert [event.event for event in events] == ["completed"]
    assert events[0].artifact == artifact()
    assert [sent.method for sent in transport.requests] == ["POST", "GET"], "no resume, no cancel"

    class HeldOpen(FakeResponse):
        """The server keeps the stream open after ``completed``."""

        def aiter_bytes(self) -> AsyncIterator[bytes]:
            chunks = super().aiter_bytes()

            async def iterate() -> AsyncIterator[bytes]:
                async for chunk in chunks:
                    yield chunk
                await asyncio.Event().wait()

            return iterate()

    held = FakeTransport(operation_response(), HeldOpen(sse_chunks([late])))
    held_generator = CloudGenerator(base_url="https://cloud.example.test", transport=held)

    async def first_event() -> GenerationEvent:
        stream = held_generator.generate(request())
        try:
            return await asyncio.wait_for(anext(stream), timeout=5)
        finally:
            await stream.aclose()

    event = asyncio.run(first_event())
    assert event.event == "completed" and event.artifact == artifact()
    assert [sent.method for sent in held.requests] == ["POST", "GET"], "a completed run is kept"
