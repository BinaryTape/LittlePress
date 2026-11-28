"""Every error the HTTP layer answers has one shape: `{"error": GenerationError}`.

A partner already reads `GenerationError` from a failed run's terminal event, so an HTTP
refusal uses the same object instead of FastAPI's default `{"detail": ...}`. One parser
covers both, and the `code` vocabulary is the one Foundation publishes.

Route handlers raise `refusal(...)`, an `HTTPException` that also names the stable
`details[].code` a partner's program can branch on; the handlers here turn that into the
shared shape. What reaches the caller is limited on purpose: the sentence a
route wrote, the stable codes, and for request validation the location of each problem.
Never a stack trace, an internal path, an upstream response or the caller's own values.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Mapping, Sequence
from http import HTTPStatus
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from littlepress_foundation.contracts import GenerationError
from littlepress_generation import failure_trace

_log = logging.getLogger(__name__)
_SERVER_RUN_ID = re.compile(r"run\.[0-9a-f]{32}")


# The limits `GenerationError` and `GenerationErrorDetail` enforce, applied before
# validation so an unusually long sentence is shortened rather than turned into a 500.
MESSAGE_LIMIT = 500
DETAIL_CODE_LIMIT = 80
DETAIL_PATH_LIMIT = 500
DETAIL_LIMIT = 32

# A retryable answer always says when to retry. Routes that know better send their own
# `Retry-After`; this is the wait used when they do not.
DEFAULT_RETRY_AFTER_SECONDS = 1

REQUEST_VALIDATION_MESSAGE = "The request does not match the contract; see details."
INTERNAL_ERROR_MESSAGE = "An internal service error occurred."

# Pydantic error types with a more specific stable code. Everything else is
# `invalid_value`: the value is present but not acceptable.
_DETAIL_CODES = {
    "extra_forbidden": "unknown_field",
    "missing": "missing_field",
    "missing_argument": "missing_field",
    # Report request rules that carry their own code (Generation Core raises them as
    # Pydantic custom errors whose type is the partner contract's `details[].code`).
    "missing_material": "missing_material",
    "missing_question": "missing_question",
    "data_too_deep": "data_too_deep",
    "input_depth": "data_too_deep",
    "input_size": "input_size",
    # The whole-answer compile request: the answer text alone is limited to 200 KiB of UTF-8.
    "answer_size": "answer_size",
}

# Error types whose message is our own sentence, naming the rule and the place in `data`,
# never a submitted value, so it is passed through like a contract validator's.
_OWN_MESSAGE_TYPES = frozenset({"missing_material", "data_too_deep", "input_depth", "input_size", "answer_size"})


# Pydantic messages can include submitted values, even without `input` or `ctx`.
# Write our own messages and use a fixed fallback for errors not listed here.
_DETAIL_MESSAGES = {
    "missing": "Field required",
    "missing_argument": "Field required",
    "extra_forbidden": "This field is not allowed.",
    "json_invalid": "The request body must contain valid JSON.",
    "string_type": "This field must be text.",
    "string_pattern_mismatch": "The text does not match the required format.",
    "string_too_short": "The text is shorter than allowed.",
    "string_too_long": "The text is longer than allowed.",
    "int_type": "This field must be an integer.",
    "int_parsing": "This field must be an integer.",
    "float_type": "This field must be a number.",
    "float_parsing": "This field must be a number.",
    "bool_type": "This field must be true or false.",
    "bool_parsing": "This field must be true or false.",
    "dict_type": "This field must be an object.",
    "list_type": "This field must be a list.",
    "literal_error": "Choose one of the allowed values.",
    "union_tag_invalid": "Choose a supported input kind.",
    "union_tag_not_found": "The input kind is required.",
}


class ErrorResponse(BaseModel):
    """The body of every non-2xx JSON response."""

    error: GenerationError


def error_response(description: str) -> dict[str, Any]:
    """An OpenAPI `responses` entry that documents the shared error body."""
    return {"model": ErrorResponse, "description": description}


def refusal(
    status_code: int,
    code: str,
    message: str,
    *,
    path: str = "",
    headers: Mapping[str, str] | None = None,
) -> HTTPException:
    """Refuse a request with one structured reason.

    `code` is a stable `details[].code` from the partner API's list, so a caller can
    branch on it without reading `message`. `path` is a JSON Pointer to what the caller
    sent: into the body (`/render_target/catalog/id`), or with the source first for a
    header, query or path parameter (`/header/Idempotency-Key`, `/path/run_id`).
    """
    return HTTPException(
        status_code,
        {"code": code, "path": path, "message": message},
        headers=dict(headers) if headers else None,
    )


def _code_for_status(status_code: int) -> str:
    if status_code in (401, 403):
        return "auth"
    if status_code in (402, 429):
        return "quota"
    if status_code == 501:
        return "unsupported"
    if status_code >= 500:
        return "internal"
    return "validation"


def _is_retryable(status_code: int) -> bool:
    return status_code == 429 or (status_code >= 500 and status_code != 501)


def _retry_after_seconds(headers: Mapping[str, str] | None) -> int | None:
    for name, value in (headers or {}).items():
        if name.lower() == "retry-after":
            try:
                return max(0, int(value))
            except ValueError:
                return None
    return None


def _body(
    code: str,
    message: str,
    *,
    retryable: bool,
    retry_after_seconds: int | None = None,
    details: Sequence[Mapping[str, str]] = (),
) -> dict[str, Any]:
    error = GenerationError.model_validate(
        {
            "code": code,
            "message": message[:MESSAGE_LIMIT] or code,
            "retryable": retryable,
            "retry_after_ms": (
                retry_after_seconds * 1000 if retry_after_seconds is not None else None
            ),
            "details": [
                {
                    "code": detail["code"][:DETAIL_CODE_LIMIT],
                    "path": detail.get("path", "")[:DETAIL_PATH_LIMIT],
                    "message": detail["message"][:MESSAGE_LIMIT] or detail["code"],
                }
                for detail in list(details)[:DETAIL_LIMIT]
            ],
        }
    )
    return ErrorResponse(error=error).model_dump(mode="json")


def _http_exception_body(
    exc: StarletteHTTPException,
) -> tuple[str, list[dict[str, str]]]:
    """Read the sentence, and any structured reason, a route put in `detail`.

    A plain string is the sentence. A mapping with `code`, `path` and `message` is one
    structured reason, as the data-update gate raises it. Anything else is not something
    a route meant a partner to read, so the standard phrase for the status is used.
    """
    detail = exc.detail
    if isinstance(detail, str) and detail:
        return detail, []
    if isinstance(detail, Mapping):
        message = detail.get("message")
        code = detail.get("code")
        if isinstance(message, str) and message:
            reasons: list[dict[str, str]] = []
            if isinstance(code, str) and code:
                path = detail.get("path")
                reasons.append(
                    {
                        "code": code,
                        "path": path if isinstance(path, str) else "",
                        "message": message,
                    }
                )
            return message, reasons
    return HTTPStatus(exc.status_code).phrase, []


async def _handle_http_exception(_: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, StarletteHTTPException)
    status_code = exc.status_code
    message, details = _http_exception_body(exc)
    headers = dict(exc.headers or {})
    retryable = _is_retryable(status_code)
    retry_after = _retry_after_seconds(headers)
    if retryable and retry_after is None:
        retry_after = DEFAULT_RETRY_AFTER_SECONDS
        headers["Retry-After"] = str(retry_after)
    return JSONResponse(
        _body(
            _code_for_status(status_code),
            message,
            retryable=retryable,
            retry_after_seconds=retry_after if retryable else None,
            details=details,
        ),
        status_code=status_code,
        headers=headers or None,
    )


def json_pointer(location: Sequence[int | str], body: Any) -> str:
    """Turn a Pydantic error location into a JSON Pointer into what the caller sent.

    Body errors point from the root of the body, so `("body", "render_target", "theme")`
    becomes `/render_target/theme`. Query, header and path parameters keep their source
    as the first segment (`/query/engine`), because they are not part of the body.

    Walking the submitted document drops validator labels that are not actual fields.
    Keep a missing field's final name so the caller can see where to add it.
    """
    if not location:
        return ""
    source, *rest = location
    segments: list[int | str] = []
    if source == "body":
        node = body
        for index, part in enumerate(rest):
            is_last = index == len(rest) - 1
            if isinstance(node, Mapping) and part in node:
                segments.append(part)
                node = node[part]
            elif isinstance(node, list) and isinstance(part, int) and 0 <= part < len(node):
                segments.append(part)
                node = node[part]
            elif is_last or not isinstance(node, (Mapping, list)):
                segments.append(part)
                node = None
    else:
        segments = [source, *rest]
    return "".join("/" + str(segment).replace("~", "~0").replace("/", "~1") for segment in segments)


def _detail_message(error_type: str, error: Mapping[str, Any]) -> str:
    """A validation message that says what is wrong and never repeats the caller's value.

    Pydantic's own sentences can quote the value, so they are replaced by fixed ones. Two
    kinds are ours and are kept: the sentences our contract validators raise (they name
    fields and rules, see `littlepress_foundation.contracts`), and the allowed values of
    a choice, which come from the contract rather than from the caller.
    """
    ctx = error.get("ctx") or {}
    if error_type == "input_size":
        return "The parsed request exceeds 1 MiB as compact UTF-8 JSON. Send less material; wire JSON can expand after parsing."
    if error_type == "missing_question":
        return "The question must contain text."
    if error_type in _OWN_MESSAGE_TYPES:
        return str(error.get("msg", ""))[:MESSAGE_LIMIT] or error_type
    if error_type == "value_error":
        message = str(error.get("msg", "")).removeprefix("Value error, ")
        return message[:MESSAGE_LIMIT] or "The value does not meet this field's requirements."
    if error_type == "literal_error" and isinstance(ctx.get("expected"), str):
        return f"Choose one of: {ctx['expected']}."[:MESSAGE_LIMIT]
    if error_type == "union_tag_invalid" and isinstance(ctx.get("expected_tags"), str):
        return f"Choose a supported input kind: {ctx['expected_tags']}."[:MESSAGE_LIMIT]
    return _DETAIL_MESSAGES.get(error_type, "The value does not meet this field's requirements.")


async def _handle_request_validation(_: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, RequestValidationError)
    details: list[dict[str, str]] = []
    for error in exc.errors():
        error_type = str(error.get("type", ""))
        location = tuple(error.get("loc", ()))
        # A body that is not JSON at all has no location worth pointing at; the index
        # Pydantic reports is a character offset, not a field.
        path = "" if error_type == "json_invalid" else json_pointer(location, exc.body)
        details.append(
            {
                "code": _DETAIL_CODES.get(error_type, "invalid_value"),
                "path": path,
                "message": _detail_message(error_type, error),
            }
        )
    return JSONResponse(
        _body("validation", REQUEST_VALIDATION_MESSAGE, retryable=False, details=details),
        status_code=422,
    )


class NonRetryableFailure(Exception):
    """Our failure that the same request meets again: 500 `internal`, `retryable: false`.

    The raiser gives a fixed message and logs the cause; nothing about it reaches the caller.
    """


async def _handle_non_retryable(_: Request, exc: Exception) -> JSONResponse:
    return JSONResponse(_body("internal", str(exc), retryable=False), status_code=500)


async def _handle_unexpected(_: Request, exc: Exception) -> JSONResponse:
    """Answer an unhandled exception without saying anything about it.

    `UnexpectedErrorBoundary` normally answers first. This stays as Starlette's last
    resort; without the boundary, Starlette re-raises after answering and the server can
    log the exception message.
    """
    return _unexpected_response()


def _unexpected_response() -> JSONResponse:
    """Build the standard 500 response without exposing the exception.

    `Vary` belongs here rather than at the call site: this middleware sits outside
    compression (which is what lets it answer at all), so compression never sees the
    response. The boundary's own logging path can still fail after catching a route error,
    and Starlette's outer server-error layer then answers through the registered handler,
    which calls this function too. Both of those paths get the header from here. If this
    function is what fails, nothing in this process can still answer — uvicorn closes with
    its own text response — so that case is out of scope rather than covered.
    """
    return JSONResponse(
        _body(
            "internal",
            INTERNAL_ERROR_MESSAGE,
            retryable=True,
            retry_after_seconds=DEFAULT_RETRY_AFTER_SECONDS,
        ),
        status_code=500,
        headers={
            "Retry-After": str(DEFAULT_RETRY_AFTER_SECONDS),
            # The resource is compressed for other clients, so a cache must key on this.
            "Vary": "Accept-Encoding",
        },
    )


class UnexpectedErrorBoundary:
    """Log an unexpected HTTP failure without its message or source text.

    Starlette's outer server-error middleware deliberately re-raises exceptions after it
    answers. Uvicorn then logs the complete exception, whose message can contain request
    data. This user middleware runs inside Starlette's server-error middleware and outside
    every other user middleware and route, so it can stop that re-raise.

    Before a response starts, callers receive the existing standard 500 response. After a
    response starts, HTTP cannot change its status. An unfinished streaming response is
    left unfinished so Uvicorn closes the connection and clients can detect an incomplete
    body. A completed response followed by a failed FastAPI background task remains the
    completed response. Cancellation and other `BaseException` subclasses pass through.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        response_started = False
        response_finished = False

        async def tracked_send(message: Message) -> None:
            nonlocal response_started, response_finished
            if message["type"] == "http.response.start":
                response_started = True
            elif message["type"] == "http.response.body" and not message.get(
                "more_body", False
            ):
                response_finished = True
            await send(message)

        try:
            await self.app(scope, receive, tracked_send)
        except Exception as exc:
            route = getattr(scope.get("route"), "path", None) or "<no route>"
            candidate_run_id = (scope.get("state") or {}).get("run_id") or (
                scope.get("path_params") or {}
            ).get("run_id")
            # A create route records the issued ID before streaming or waiting. Path
            # parameters remain caller input, so validate either source before logging.
            run_id = (
                candidate_run_id
                if isinstance(candidate_run_id, str) and _SERVER_RUN_ID.fullmatch(candidate_run_id)
                else "-"
            )
            _log.error(
                "Unhandled error on %s %s (run_id=%s, response_started=%s, "
                "response_finished=%s) trace=%s",
                scope.get("method", "<unknown>"),
                route,
                run_id,
                response_started,
                response_finished,
                failure_trace(exc),
            )
            if not response_started:
                await _unexpected_response()(scope, receive, send)
            # Returning with an unfinished response is intentional. Uvicorn detects the
            # missing final body, closes the connection and reports only its fixed message.


def install_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(StarletteHTTPException, _handle_http_exception)
    app.add_exception_handler(RequestValidationError, _handle_request_validation)
    app.add_exception_handler(NonRetryableFailure, _handle_non_retryable)
    app.add_exception_handler(Exception, _handle_unexpected)


__all__ = [
    "ErrorResponse",
    "error_response",
    "install_error_handlers",
    "json_pointer",
    "refusal",
]
