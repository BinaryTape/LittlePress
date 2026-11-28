"""Compile a whole answer into a SurfaceArtifact (the Host-facing entry).

The compiler itself lives in ``littlepress_generation.answer``; this module
turns an ``AnswerCompileRequest`` into the standard artifact. Compiling calls no model and
keeps no state: any request can be replayed on its own, and a retry sends the whole text
again. ``run_id`` is ``compile.`` plus a digest and only correlates logs; there is no run to
query, cancel or refresh.
"""

from __future__ import annotations

import base64
import dataclasses
import hashlib
from typing import Any

from littlepress_foundation.catalog import LITTLEPRESS_CATALOG_ID, LITTLEPRESS_CATALOG_VERSION
from littlepress_foundation.contracts import (
    CONTRACT_VERSION,
    AnswerCompileRequest,
    SurfaceArtifact,
    pinned_protocol_descriptor,
)

import jsonschema
from jsonschema import ValidationError

from littlepress_generation.a2ui.schema import catalog_message_validator, validate_catalog_messages
from littlepress_generation.answer.checks import AnswerCompileError
from littlepress_generation.answer.compiler import compile_answer
from littlepress_generation.answer.scripts import ScriptChecker
from littlepress_generation.answer.typeset import MathTypesetter

ANSWER_SOURCE = {"id": "littlepress.answer-compiler", "version": "0.1"}
ANSWER_AUTHORING = {"id": "littlepress.answer-markdown", "version": "0.1"}
LPMDX_AUTHORING = {"id": "littlepress.answer-lp-mdx", "version": "0.1"}


class AnswerRequestRejected(ValueError):
    """The request is well formed but cannot be compiled; ``code`` names why for the Host.

    ``path`` points at what the Host sent, when the reason is one place in it.
    """

    def __init__(self, code: str, message: str, *, path: str = "") -> None:
        super().__init__(message)
        self.code = code
        self.path = path


def _rule(error: ValidationError) -> str:
    """What the value failed, named by the rule alone: a schema message quotes the value."""
    keyword = str(error.validator)
    if keyword == "required" and isinstance(error.instance, dict):
        missing = [name for name in error.validator_value if name not in error.instance]
        return "missing required " + ", ".join(f"'{name}'" for name in missing)
    if keyword in ("additionalProperties", "unevaluatedProperties"):
        return "has a property the catalog does not define"
    if keyword == "type":
        return f"must be of type {error.validator_value}"
    if keyword in ("enum", "const"):
        return "is not one of the allowed values"
    if keyword in ("minLength", "maxLength", "minItems", "maxItems", "minimum", "maximum"):
        return f"breaks {keyword} {error.validator_value}"
    return f"breaks the {keyword} rule"


def _specific(error: ValidationError) -> ValidationError:
    """Within ``oneOf`` / ``anyOf`` over components, the failure in the branch for this component.

    Every other branch fails only because its ``component`` name differs; the one whose name
    matched holds the real reason, such as a missing ``label``.
    """
    while error.context:
        branches: dict[object, list[ValidationError]] = {}
        for sub in error.context:
            branches.setdefault(sub.relative_schema_path[0] if sub.relative_schema_path else None, []).append(sub)
        named = [subs for subs in branches.values() if not any(list(sub.relative_path)[:1] == ["component"] for sub in subs)]
        chosen = jsonschema.exceptions.best_match(named[0] if len(named) == 1 else error.context)
        if chosen is None or chosen is error:
            break
        error = chosen
    return error


def _widget_problem(messages: list[dict[str, Any]]) -> tuple[str, str] | None:
    """The first place the Widget fails the catalog, as a pointer into the request and a rule."""
    if not validate_catalog_messages(messages):  # The quick pass, for every valid Widget.
        return None
    validator = catalog_message_validator()
    for index, message in enumerate(messages):
        error = jsonschema.exceptions.best_match(validator.iter_errors(message))
        if error is not None:
            error = _specific(error)
            pointer = "".join(f"/{part}" for part in error.absolute_path)
            return f"/widget/messages/{index}{pointer}", _rule(error)
    return None


def _script_asset(asset_key: str, program: bytes) -> dict[str, Any]:
    return {"asset_key": asset_key, "media_type": "text/javascript", "size_bytes": len(program),
            "sha256": hashlib.sha256(program).hexdigest(), "content_base64": base64.b64encode(program).decode("ascii")}


def _digest(surface_id: str, revision: int) -> str:
    return hashlib.sha256(f"{surface_id}\n{revision}".encode()).hexdigest()[:32]


def compile_answer_artifact(request: AnswerCompileRequest, *, scripts: ScriptChecker | None = None,
                            typesetter: MathTypesetter | None = None) -> dict[str, Any]:
    """Compile ``request`` into a ``SurfaceArtifact`` (as JSON) for its ``revision``.

    An LP-MDX answer's script blocks are checked by ``scripts`` and its formulas typeset by
    ``typesetter`` (each the process default when ``None``); the artifact's ``scripts`` carry the
    compiled program of each script block drawn, and its data model the outlines of every glyph
    its formulas draw.

    Raises ``AnswerRequestRejected`` with ``invalid_widget`` when the Widget's messages fail the
    catalog or ``widget_conflict`` when the Widget's data would replace the answer's.
    """

    # The Widget joins only a finished answer: while streaming, each new snapshot would
    # otherwise reset whatever the user just typed into it.
    widget = request.widget if request.done else None
    if widget is not None:
        # The artifact's envelope was checked on the way in, not its components' properties: a
        # Widget that fails the catalog is the caller's to fix, not a fault of the compiler. The
        # reason names the place and the rule, never the Widget's own values.
        problem = _widget_problem(widget.messages)
        if problem is not None:
            path, rule = problem
            raise AnswerRequestRejected("invalid_widget", f"The Widget does not match the catalog: {path} {rule}.", path=path)
    try:
        bundle = compile_answer(
            request.answer,
            surface_id=request.surface_id,
            catalog_id=LITTLEPRESS_CATALOG_ID,
            widget_messages=widget.messages if widget is not None else None,
            done=request.done,
            format=request.format,
            actions=request.actions,
            data=request.data,
            exports=request.exports,
            sources=request.sources,
            entities=request.entities,
            scripts=scripts,
            typesetter=typesetter,
        )
    except AnswerCompileError as exc:
        if "would replace the answer" in str(exc):
            raise AnswerRequestRejected("widget_conflict", str(exc)) from exc
        raise
    digest = _digest(request.surface_id, request.revision)
    artifact = SurfaceArtifact.model_validate({
        "contract_version": CONTRACT_VERSION,
        "artifact_id": f"answer.{digest}",
        "request_id": request.request_id,
        "run_id": f"compile.{digest}",
        "surface_id": request.surface_id,
        "revision": request.revision,
        "protocol": dataclasses.asdict(pinned_protocol_descriptor()),
        "catalog": {"id": LITTLEPRESS_CATALOG_ID, "version": LITTLEPRESS_CATALOG_VERSION},
        "messages": bundle["messages"],
        "source": ANSWER_SOURCE,
        "authoring": LPMDX_AUTHORING if request.format == "lp-mdx" else ANSWER_AUTHORING,
        # Notes for the Host's logs only; a Markdown answer never has any.
        "diagnostics": bundle.get("diagnostics") or None,
        # Programs the Host keeps with the answer; the blocks in `messages` name them by asset key.
        "scripts": [_script_asset(key, program) for key, program in bundle.get("scripts", {}).items()] or None,
    })
    return artifact.model_dump(mode="json", exclude_none=True)
