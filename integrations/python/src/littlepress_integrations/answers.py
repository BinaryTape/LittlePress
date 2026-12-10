"""Whole answers, Host side.

The Host's own model writes Markdown; ``AnswerStream`` sends the text so far to
``POST /v1/answers/compile`` (one request in flight, the newest text waiting), and turns each
compiled artifact into either the first snapshot or a ``SurfaceUpdate`` for the app that draws
it. The app applies updates with its renderer's surface stream and asks for a snapshot when it
cannot; call ``resync()`` then. The TypeScript SDK's ``AnswerStream`` follows the same rules.

For an LP-MDX answer the model needs to know how to write one: ``CloudAnswerCompiler``'s
``get_authoring_guide()`` reads the guide (``GET /v1/answers/authoring-guide``), and
``answer_system_prompt`` puts it together with the Host's own section, which
``answer_host_section`` renders from the Host's instructions, actions, data and exports. The TypeScript
SDK renders the same text (``answerHostSection``, ``answerSystemPrompt``).
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Mapping, Sequence
import json
import re
import time
from typing import Any, Literal, NotRequired, Protocol, TypedDict

from littlepress_contracts.contracts import (
    CONTRACT_VERSION,
    AnswerAction,
    AnswerCompileRequest,
    AnswerEntity,
    AnswerSource,
    SurfaceArtifact,
    SurfaceUpdate,
)

from .cloud import (
    CloudProtocolError,
    HttpRequest,
    HttpTransport,
    HttpxTransport,
    _http_error,
    _response_body,
    _stream_url,
)

DEFAULT_ANSWER_COMPILE_PATH = "/v1/answers/compile"
DEFAULT_ANSWER_GUIDE_PATH = "/v1/answers/authoring-guide"
#: The longest id the contracts accept.
_MAX_ID_LENGTH = 160
#: The shortest gap between two compile requests; slower compiles set a slower pace.
DEFAULT_ANSWER_INTERVAL_SECONDS = 0.15
#: A compile starts no sooner than this many times the last one took after that one started, so
#: compiling a long answer keeps at most this share of the compiler busy (1 / _ANSWER_PACE).
_ANSWER_PACE = 2.0
#: The longest the pace may stretch the gap, so one slow compile cannot freeze the live view.
_MAX_ANSWER_INTERVAL_SECONDS = 2.0


class CloudAnswerCompiler:
    """One stateless compile call. A retry is the same request again."""

    def __init__(
        self,
        *,
        base_url: str,
        api_token: str | None = None,
        transport: HttpTransport | None = None,
        headers: Mapping[str, str] | None = None,
        compile_path: str = DEFAULT_ANSWER_COMPILE_PATH,
        guide_path: str = DEFAULT_ANSWER_GUIDE_PATH,
    ) -> None:
        self._url = _stream_url(base_url, compile_path)
        self._guide_url = _stream_url(base_url, guide_path)
        self._api_token = api_token
        self._transport = transport or HttpxTransport()
        self._headers = dict(headers or {})

    def _auth(self, headers: dict[str, str]) -> dict[str, str]:
        if self._api_token:
            headers["Authorization"] = f"Bearer {self._api_token}"
        return headers

    async def get_authoring_guide(self) -> str:
        """The LP-MDX authoring guide, Markdown for the system prompt of the model.

        The same text on every call until the service is updated, so read it once and keep it.
        It names no action and no data key; ``answer_system_prompt`` adds the Host's section.
        """
        response = await self._transport.send(
            HttpRequest(
                method="GET",
                url=self._guide_url,
                headers=self._auth(
                    {
                        **self._headers,
                        "X-LittlePress-Contract-Version": CONTRACT_VERSION,
                        "Accept": "application/json",
                    }
                ),
                body=b"",
            )
        )
        if not 200 <= response.status_code < 300:
            raise await _http_error("Cloud authoring guide", response)
        try:
            payload = json.loads(await _response_body(response))
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise CloudProtocolError("Cloud authoring guide is not valid JSON.") from exc
        if not isinstance(payload, dict):
            raise CloudProtocolError("Cloud authoring guide has no LP-MDX guide.")
        guide = payload.get("guide")
        if payload.get("format") != "lp-mdx" or not isinstance(guide, str) or not guide:
            raise CloudProtocolError("Cloud authoring guide has no LP-MDX guide.")
        return guide

    async def compile(self, request: AnswerCompileRequest) -> SurfaceArtifact:
        """Compile the answer so far into the artifact for ``request.revision``."""
        try:
            validated = AnswerCompileRequest.model_validate(request.model_dump(mode="json"))
        except ValueError as exc:
            raise CloudProtocolError(f"AnswerCompileRequest is invalid: {exc}") from exc
        headers = self._auth(
            {
                **self._headers,
                "X-LittlePress-Contract-Version": CONTRACT_VERSION,
                "Accept": "application/json",
                "Content-Type": "application/json",
            }
        )
        response = await self._transport.send(
            HttpRequest(
                method="POST",
                url=self._url,
                headers=headers,
                body=validated.model_dump_json(exclude_none=True).encode(),
            )
        )
        if not 200 <= response.status_code < 300:
            raise await _http_error("Cloud answer compile", response)
        try:
            artifact = SurfaceArtifact.model_validate(json.loads(await _response_body(response)))
        except ValueError as exc:
            raise CloudProtocolError("Cloud answer compile has no valid SurfaceArtifact.") from exc
        if (
            artifact.surface_id != validated.surface_id
            or artifact.revision != validated.revision
            or artifact.request_id != validated.request_id
        ):
            raise CloudProtocolError("Cloud answer compile correlation does not match the request.")
        return artifact


# --- The prompt for an LP-MDX answer --------------------------------------------------------

#: How many top-level keys of ``data`` and of one object the Host's section describes.
_MAX_DATA_KEYS = 40
_MAX_OBJECT_KEYS = 12
_MAX_DEPTH = 3
#: What ``AnswerCompileRequest.exports`` accepts: at most 16 unique JSON Pointers below
#: ``/data/``, each at most 512 characters, with no empty segment and only ``~0``/``~1`` escapes.
_MAX_EXPORTS = 16
_MAX_EXPORT_LENGTH = 512
_EXPORT_PATH = re.compile(r"/data(?:/(?:[^/~]|~[01])+)+")


def _export_paths(exports: Sequence[str] | None) -> list[str]:
    """``exports`` as given, checked by the rules of ``AnswerCompileRequest.exports``, so a bad
    path fails here rather than on every compile. The TypeScript SDK checks the same rules."""
    if exports is None:
        return []
    if isinstance(exports, str):
        raise ValueError("exports is a list of /data/ paths, not one path.")
    paths = list(exports)
    if len(paths) > _MAX_EXPORTS:
        raise ValueError(f"exports lists at most {_MAX_EXPORTS} paths.")
    for path in paths:
        if (
            not isinstance(path, str)
            or len(path) > _MAX_EXPORT_LENGTH
            or not _EXPORT_PATH.fullmatch(path)
        ):
            raise ValueError(
                f"exports: {_json(path)} is not a JSON Pointer below /data/ of at most "
                f"{_MAX_EXPORT_LENGTH} characters."
            )
    if len(set(paths)) != len(paths):
        raise ValueError("exports: export paths must be unique.")
    return paths


def _keys(value: Mapping[str, Any]) -> list[str]:
    """Object keys in Unicode code-point order, as the TypeScript SDK sorts them: JSON key order
    is not kept alike (JavaScript puts keys such as ``"1"`` first)."""
    return sorted(str(key) for key in value)


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _field_type(schema: Any) -> str:
    """One payload field, as the model should write it: its type, or the values it may take."""
    if not isinstance(schema, Mapping):
        return "any"
    if "const" in schema:
        return _json(schema["const"])
    if isinstance(schema.get("enum"), list):
        return "|".join(_json(value) for value in schema["enum"])
    kind = schema.get("type")
    if isinstance(kind, list):
        return "|".join(str(item) for item in kind)
    return str(kind) if isinstance(kind, str) else "any"


def _payload(schema: Mapping[str, Any]) -> str:
    properties = schema.get("properties")
    if not isinstance(properties, Mapping) or not properties:
        return "{}"
    required = schema.get("required")
    needed = set(required) if isinstance(required, list) else set()
    fields = [
        f"{name}{'' if name in needed else '?'}: {_field_type(properties[name])}"
        for name in _keys(properties)
    ]
    return "{" + ", ".join(fields) + "}"


def _shape(value: Any, depth: int = 0) -> str:
    """What a JSON value looks like, without its values."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, (int, float)):
        return "number"
    if isinstance(value, str):
        return "URL" if value.startswith("https://") else "string"
    if isinstance(value, list):
        if not value:
            return "empty list"
        return f"list of {len(value)} × {_shape(value[0], depth + 1)}"
    if isinstance(value, Mapping):
        if depth >= _MAX_DEPTH:
            return "object"
        keys = _keys(value)
        fields = [f"{key}: {_shape(value[key], depth + 1)}" for key in keys[:_MAX_OBJECT_KEYS]]
        if len(keys) > _MAX_OBJECT_KEYS:
            fields.append("…")
        return "{" + ", ".join(fields) + "}"
    return "any"


def _one_line(value: str) -> str:
    return " ".join(value.split())


def answer_host_section(
    *,
    instructions: str | None = None,
    actions: Sequence[AnswerAction | Mapping[str, Any]] | None = None,
    data: Mapping[str, Any] | None = None,
    exports: Sequence[str] | None = None,
    sources: Sequence[AnswerSource | Mapping[str, Any]] | None = None,
    entities: Sequence[AnswerEntity | Mapping[str, Any]] | None = None,
) -> str:
    """The Host's part of the prompt for an LP-MDX answer, written after the authoring guide.

    It lists the ``instructions`` as written, each action an answer may name with its payload
    fields (``?`` marks an optional one), each top-level key of ``data`` as a ``/data/``
    path with the shape of its value (never the value itself), ``exports`` (the ``/data/`` paths
    the reader may save with ``<download>``, listed after the data in code-point order when
    present; a path the compile request would refuse raises ``ValueError``), and any Host-supplied
    ``sources`` and ``entities`` the answer may cite or tag by id. Keys are listed in Unicode
    code-point order at every level, before the lists are cut to their limits. Pass the same
    ``actions``, ``data``, ``exports``, ``sources`` and ``entities`` to the compile; the
    TypeScript SDK's ``answerHostSection`` writes the same text.
    """
    lines = ["## From the Host"]
    if instructions and instructions.strip():
        lines += ["", instructions.strip()]
    declared = [
        action if isinstance(action, AnswerAction) else AnswerAction.model_validate(action)
        for action in actions or []
    ]
    lines += ["", "Actions you may name:" if declared else "Actions: none."]
    lines += [f"- `{action.name}` {_payload(action.payload_schema)}" for action in declared]
    keys = _keys(data or {})
    lines += ["", "Data you may read (shapes, not values):" if keys else "Data: none."]
    for key in keys[:_MAX_DATA_KEYS]:
        path = "/data/" + _escape(str(key))
        lines.append(f"- `{path}`: {_shape((data or {})[key], 1)}")
    if len(keys) > _MAX_DATA_KEYS:
        lines.append(f"- and {len(keys) - _MAX_DATA_KEYS} more")
    paths = sorted(_export_paths(exports))
    if paths:
        lines += ["", "Data you may offer for download (with <download>):"]
        lines += [f"- `{path}`" for path in paths]
    declared_sources = [
        source if isinstance(source, AnswerSource) else AnswerSource.model_validate(source)
        for source in sources or []
    ]
    if declared_sources:
        lines += ["", 'Sources you may cite (`<cite source="id"/>`):']
        for source in declared_sources:
            if source.kind == "code" and source.path and source.line_start is not None:
                loc = (
                    f"{source.path}:{source.line_start}-{source.line_end}"
                    if source.line_end is not None and source.line_end > source.line_start
                    else f"{source.path}:{source.line_start}"
                )
                label = _one_line(loc)
            elif source.kind == "file" and source.file_name:
                label = _one_line(source.file_name)
            else:
                label = _one_line(source.site or source.title)
            lines.append(f"- `{source.id}`: {_one_line(source.title)} ({label})")
    declared_entities = [
        entity if isinstance(entity, AnswerEntity) else AnswerEntity.model_validate(entity)
        for entity in entities or []
    ]
    if declared_entities:
        lines += ["", 'Entities you may tag (`<entity id="id"/>`):']
        for entity in declared_entities:
            lines.append(
                f"- `{entity.id}`: {_one_line(entity.name)} ({_one_line(entity.category)})"
            )
    return "\n".join(lines) + "\n"


def answer_system_prompt(
    guide: str,
    *,
    instructions: str | None = None,
    actions: Sequence[AnswerAction | Mapping[str, Any]] | None = None,
    data: Mapping[str, Any] | None = None,
    exports: Sequence[str] | None = None,
    sources: Sequence[AnswerSource | Mapping[str, Any]] | None = None,
    entities: Sequence[AnswerEntity | Mapping[str, Any]] | None = None,
) -> str:
    """The system prompt section for an LP-MDX answer: the guide, then the Host's section."""
    host = answer_host_section(
        instructions=instructions,
        actions=actions,
        data=data,
        exports=exports,
        sources=sources,
        entities=entities,
    )
    return f"{guide.rstrip()}\n\n{host}"


def _default_request_id(surface_id: str, revision: int) -> str:
    """``<surface>.r<revision>``, the surface part shortened when the whole would be too long."""
    suffix = f".r{revision}"
    return f"{surface_id[: _MAX_ID_LENGTH - len(suffix)]}{suffix}"


def _create_of(artifact: SurfaceArtifact) -> dict[str, Any]:
    create = artifact.messages[0].get("createSurface") if artifact.messages else None
    if not isinstance(create, dict):
        raise CloudProtocolError("An answer artifact starts with one createSurface.")
    return create


def _escape(token: str) -> str:
    return token.replace("~", "~0").replace("/", "~1")


def _unescape(token: str) -> str:
    return token.replace("~1", "/").replace("~0", "~")


# The renderer's JSON Pointer rules (renderer-web ``pointer.ts``), so a Widget folds here as it
# draws there: a missing container is a list when the next token is a number, ``-`` appends.
def _is_index(token: str) -> bool:
    return token.isascii() and token.isdigit()


def _read_token(container: Any, token: str) -> Any:
    if isinstance(container, list):
        position = int(token) if _is_index(token) else -1
        return container[position] if 0 <= position < len(container) else None
    return container.get(token) if isinstance(container, dict) else None


def _clone_container(container: Any, next_token: str) -> list[Any] | dict[str, Any]:
    if isinstance(container, list):
        return list(container)
    if isinstance(container, dict):
        return dict(container)
    return [] if _is_index(next_token) else {}


def _assign(container: list[Any] | dict[str, Any], token: str, value: Any) -> None:
    if isinstance(container, dict):
        container[token] = value
        return
    if token == "-":
        container.append(value)
    elif _is_index(token):
        position = int(token)
        while len(container) <= position:
            container.append(None)
        container[position] = value


def _write_pointer(root: Any, pointer: str, value: Any) -> Any:
    """``root`` with ``value`` written at ``pointer``; ``None`` deletes, as an A2UI data update does."""
    path = "" if pointer == "/" else pointer
    if path == "":
        return {} if value is None else value
    if not path.startswith("/"):
        return root
    tokens = [_unescape(token) for token in path[1:].split("/")]
    result = _clone_container(root, tokens[0])
    cursor = result
    for position, token in enumerate(tokens[:-1]):
        child = _clone_container(_read_token(cursor, token), tokens[position + 1])
        _assign(cursor, token, child)
        cursor = child
    last = tokens[-1]
    if value is not None:
        _assign(cursor, last, value)
    elif isinstance(cursor, list):
        if _is_index(last) and int(last) < len(cursor):
            del cursor[int(last)]
    else:
        cursor.pop(last, None)
    return result


_NO_DATA = object()


def _widget_data(widget: SurfaceArtifact) -> Any:
    """A Widget's ``/data`` after all of its messages, as the compiler folds them into the answer."""
    model: Any = {}
    for message in widget.messages:
        create = message.get("createSurface")
        update = message.get("updateDataModel")
        if isinstance(create, dict):
            model = create.get("dataModel") or {}
        elif isinstance(update, dict):
            model = _write_pointer(model, str(update.get("path") or ""), update.get("value"))
    # A Widget without `data` and one whose `data` is null are different models; keep them apart.
    return model.get("data", _NO_DATA) if isinstance(model, dict) else _NO_DATA


def _refreshed_data(current: Any, before: Any, after: Any) -> Any:
    """The answer's ``/data`` once its Widget's data goes from ``before`` to ``after``.

    An LP-MDX answer keeps its own keys in ``/data`` next to the Widget's (the compiler merges
    them and refuses a key both use). A refresh replaces only the Widget's keys and keeps the
    answer's; a refreshed Widget that now uses one of the answer's keys is refused, as the
    compiler refuses it. ``_NO_DATA`` means no ``data`` at all.
    """
    widget_keys = set(before) if isinstance(before, dict) else set()
    own = (
        {key: value for key, value in current.items() if key not in widget_keys}
        if isinstance(current, dict) and (before is _NO_DATA or isinstance(before, dict))
        else {}
    )
    if not own:
        return after
    if after is _NO_DATA:
        return own
    if not isinstance(after, dict):
        raise RuntimeError(
            "refresh_widget(): the Widget's data would replace the answer's `/data`."
        )
    shared = sorted(set(own) & set(after))
    if shared:
        raise RuntimeError(
            f"refresh_widget(): the Widget's data `/data/{shared[0]}` would replace the answer's."
        )
    return {**own, **after}


def _same(a: Any, b: Any) -> bool:
    """JSON equality: ``True`` is not ``1`` here, as it is not for the app that reads it."""
    return json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)


def _data_writes(before: Any, after: Any, path: str, out: list[tuple[str, Any]]) -> bool:
    """Data-model writes that turn ``before`` into ``after``; ``False`` when only a snapshot can.

    A write of ``None`` deletes a field, so a field that becomes ``None`` is written with its
    whole parent object instead; at the root that would replace the whole model, which a
    finished answer refuses, so it needs a snapshot. Otherwise objects are written field by field.
    """
    if _same(before, after):
        return True
    if not isinstance(before, dict) or not isinstance(after, dict):
        if path == "":
            return False
        out.append((path, after))
        return True
    if any(
        value is None and not (key in before and before[key] is None)
        for key, value in after.items()
    ):
        if path == "":
            return False
        out.append((path, after))
        return True
    for key in dict.fromkeys([*before, *after]):
        child = f"{path}/{_escape(key)}"
        if key not in after:
            out.append((child, None))
        elif not _data_writes(before.get(key), after[key], child, out):
            return False
    return True


def _settings(create: dict[str, Any]) -> dict[str, Any]:
    """Everything ``createSurface`` says besides its components and data: catalog, renderer hints."""
    return {key: value for key, value in create.items() if key not in ("components", "dataModel")}


def diff_artifacts(
    previous: SurfaceArtifact, next: SurfaceArtifact
) -> SurfaceUpdate | Literal["snapshot"] | None:
    """The update that turns ``previous`` into ``next``.

    ``"snapshot"`` when it cannot be expressed as updates of the same surface (another surface,
    catalog or renderer hints, a field of the root that becomes ``None``, or not a newer
    revision), ``None`` when nothing changed. Both are compile results: one ``createSurface`` each.
    """
    before = _create_of(previous)
    after = _create_of(next)
    # Updates carry only components and data: anything else createSurface says (the catalog,
    # the renderer hints such as mode or style pack) changes only with a snapshot.
    if (
        previous.surface_id != next.surface_id
        or next.revision <= previous.revision
        or len(previous.messages) != 1
        or len(next.messages) != 1
        or not _same(_settings(before), _settings(after))
    ):
        return "snapshot"
    old = {str(component.get("id")): component for component in before.get("components") or []}
    changed = [
        component
        for component in after.get("components") or []
        if not _same(old.get(str(component.get("id"))), component)
    ]
    writes: list[tuple[str, Any]] = []
    if not _data_writes(before.get("dataModel") or {}, after.get("dataModel") or {}, "", writes):
        return "snapshot"
    if not changed and not writes:
        return None
    messages: list[dict[str, Any]] = []
    if changed:
        messages.append(
            {
                "version": "v1.0",
                "updateComponents": {"surfaceId": next.surface_id, "components": changed},
            }
        )
    messages.extend(
        {
            "version": "v1.0",
            "updateDataModel": {"surfaceId": next.surface_id, "path": path, "value": value},
        }
        for path, value in writes
    )
    return SurfaceUpdate.model_validate(
        {
            "contract_version": CONTRACT_VERSION,
            "surface_id": next.surface_id,
            "base_revision": previous.revision,
            "revision": next.revision,
            "messages": messages,
        }
    )


SnapshotListener = Callable[[SurfaceArtifact], None]
UpdateListener = Callable[[SurfaceUpdate], None]


class AnswerCompiler(Protocol):
    """What ``AnswerStream`` needs: ``CloudAnswerCompiler``, or a fake in tests."""

    async def compile(self, request: AnswerCompileRequest) -> SurfaceArtifact: ...


class AnswerStream:
    """Sends the answer as it grows and hands the app snapshots and updates.

    One compile is in flight at a time; text that arrives meanwhile waits, and only the newest
    text is sent next. Updates are computed against the last artifact actually handed out,
    never one that was not. Call it from one event loop.

    An artifact that brings a script-block program the Host has not been handed yet (an asset
    key in ``scripts`` not seen before) is always handed out as a snapshot, so the Host receives
    the program's bytes in the same callback as the block that runs it, and can store them
    before it forwards the snapshot to the app.
    """

    def __init__(
        self,
        *,
        compiler: AnswerCompiler,
        surface_id: str,
        locale: str,
        widget: SurfaceArtifact | None = None,
        format: Literal["markdown", "lp-mdx"] = "markdown",
        actions: list[AnswerAction] | None = None,
        data: dict[str, Any] | None = None,
        exports: Sequence[str] | None = None,
        sources: Sequence[AnswerSource | Mapping[str, Any]] | None = None,
        entities: Sequence[AnswerEntity | Mapping[str, Any]] | None = None,
        min_interval: float = DEFAULT_ANSWER_INTERVAL_SECONDS,
        request_id: Callable[[int], str] | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        """``widget`` is this turn's Widget artifact, joined to the answer only when it is done.

        ``format="lp-mdx"`` compiles component tags; ``actions``, ``data``, ``exports``,
        ``sources`` and ``entities`` are the Host actions, JSON, downloadable ``/data/`` paths,
        grounding sources and entities an LP-MDX answer may use, all sent with every compile.
        """
        self._compiler = compiler
        self._format = format
        self._actions = actions
        self._data = data
        self._exports = list(exports) if exports is not None else None
        self._sources = list(sources) if sources is not None else None
        self._entities = list(entities) if entities is not None else None
        self._surface_id = surface_id
        self._locale = locale
        self._widget = widget
        self._min_interval = min_interval
        self._request_id = request_id or (
            lambda revision: _default_request_id(surface_id, revision)
        )
        self._clock = clock
        self._snapshot_listeners: list[SnapshotListener] = []
        self._update_listeners: list[UpdateListener] = []
        self._text = ""
        self._revision = 0
        self._in_flight = False
        self._pending = False
        self._finishing: asyncio.Future[SurfaceArtifact] | None = None
        self._done = False
        self._disposed = False
        self._last_sent: SurfaceArtifact | None = None
        self._latest: SurfaceArtifact | None = None
        self._last_started = float("-inf")
        #: How long the last compile took, request to artifact (or failure).
        self._last_took = 0.0
        self._task: asyncio.Task[None] | None = None
        #: The scheduled compile is only waiting for its turn; nothing is being compiled.
        self._waiting = False
        self._widget_revision: int | None = None
        #: The Widget's ``/data`` as last handed out, so a refresh knows which keys are its own.
        self._widget_data: Any = _NO_DATA
        #: Asset keys of the script-block programs handed out so far, in snapshots.
        self._handed_scripts: set[str] = set()

    def on_snapshot(self, listener: SnapshotListener) -> None:
        self._snapshot_listeners.append(listener)

    def on_update(self, listener: UpdateListener) -> None:
        self._update_listeners.append(listener)

    def append(self, text: str) -> None:
        """Add model text. Sends at most one compile at a time, no faster than ``min_interval`` and
        no sooner than twice the last compile took after it started."""
        if self._disposed or self._done:
            return
        self._text += text
        self._request()

    async def finish(self) -> SurfaceArtifact:
        """The model is done: compile once more with ``done`` and return the final artifact."""
        if self._disposed:
            raise RuntimeError("The answer stream was cancelled.")
        if self._finishing is not None:
            raise RuntimeError("finish() was already called.")
        self._done = True
        self._finishing = asyncio.get_running_loop().create_future()
        self._request(immediate=True)
        return await self._finishing

    def refresh_widget(self, widget: SurfaceArtifact) -> SurfaceUpdate | None:
        """The Widget after the finished answer was refreshed (the artifact ``update_data`` returns).

        Hands the app its new data as an update of the answer, on top of the last revision handed
        out. Only the Widget's ``/data`` changes, which a done answer still takes. Returns the
        update, or ``None`` when the data is the same or the refresh is not newer than the last
        one taken. It must be the same Widget: its request, run and surface.
        """
        current = self._last_sent
        model = _create_of(current).get("dataModel") if current is not None else None
        runtime = model.get("runtimeState") if isinstance(model, dict) else None
        state = runtime.get("answerState") if isinstance(runtime, dict) else None
        if self._disposed or current is None or state != "done" or self._finishing is not None:
            raise RuntimeError("refresh_widget() needs a finished answer.")
        original = self._widget
        if (
            original is None
            or widget.surface_id != original.surface_id
            or widget.request_id != original.request_id
            or widget.run_id != original.run_id
        ):
            raise RuntimeError("refresh_widget() takes the Widget this answer was compiled with.")
        # A late or repeated refresh is not newer than the Widget already handed out: nothing to send.
        taken = self._widget_revision if self._widget_revision is not None else original.revision
        if widget.revision <= taken:
            return None
        payload = current.model_dump(mode="json", exclude_none=True)
        # After everything sent so far, whatever the compiles numbered.
        payload["revision"] = max(self._revision, current.revision) + 1
        next_model = payload["messages"][0]["createSurface"].setdefault("dataModel", {})
        before = self._widget_data if self._widget_revision is not None else _widget_data(original)
        after = _widget_data(widget)
        # Raises before anything changes when the Widget now uses one of the answer's keys.
        data = _refreshed_data(next_model.get("data", _NO_DATA), before, after)
        self._widget_revision = widget.revision
        self._widget_data = after
        if data is _NO_DATA:
            next_model.pop("data", None)
        else:
            next_model["data"] = data
        artifact = SurfaceArtifact.model_validate(payload)
        update = diff_artifacts(current, artifact)
        if update is None:
            return None
        self._revision = artifact.revision
        self._latest = artifact
        self._hand_out(artifact)
        return None if update == "snapshot" else update

    def resync(self) -> None:
        """The app asked for a snapshot: hand out the newest artifact whole."""
        if self._disposed or self._latest is None:
            return
        self._snapshot(self._latest)

    def cancel(self) -> None:
        """Stop: no more requests and no more callbacks."""
        self._disposed = True
        if self._finishing is not None and not self._finishing.done():
            self._finishing.set_exception(RuntimeError("The answer stream was cancelled."))
        self._finishing = None
        if self._task is not None and self._task is not asyncio.current_task():
            self._task.cancel()

    def _request(self, *, immediate: bool = False) -> None:
        if self._in_flight and immediate and self._waiting and self._task is not None:
            # The next compile is only waiting for its turn: start it now.
            self._task.cancel()
            self._waiting = False
            self._pending = False
            self._task = asyncio.get_running_loop().create_task(self._send_after(0.0))
            return
        if self._in_flight:
            self._pending = True
            return
        wait = 0.0 if immediate else max(0.0, self._last_started + self._interval() - self._clock())
        self._in_flight = True
        self._pending = False
        # Marked before the task first runs, so a finish() right after this call skips the wait.
        self._waiting = wait > 0
        self._task = asyncio.get_running_loop().create_task(self._send_after(wait))

    def _interval(self) -> float:
        # A zero ``min_interval`` sends the newest text as soon as the last compile returns.
        if self._min_interval <= 0:
            return 0.0
        paced = min(_ANSWER_PACE * self._last_took, _MAX_ANSWER_INTERVAL_SECONDS)
        return max(self._min_interval, paced)

    async def _send_after(self, wait: float) -> None:
        if wait > 0:
            try:
                await asyncio.sleep(wait)
            except asyncio.CancelledError:
                return
            self._waiting = False
        await self._send()

    async def _send(self) -> None:
        if self._disposed:
            return
        self._last_started = self._clock()
        done = self._done
        self._revision += 1
        revision = self._revision
        try:
            request = AnswerCompileRequest.model_validate(
                {
                    "contract_version": CONTRACT_VERSION,
                    "request_id": self._request_id(revision),
                    "surface_id": self._surface_id,
                    "revision": revision,
                    "answer": self._text,
                    "done": done,
                    "locale": self._locale,
                    **({"widget": self._widget} if done and self._widget is not None else {}),
                    **({"format": self._format} if self._format != "markdown" else {}),
                    **({"actions": self._actions} if self._actions is not None else {}),
                    **({"data": self._data} if self._data is not None else {}),
                    **({"exports": self._exports} if self._exports is not None else {}),
                    **({"sources": self._sources} if self._sources is not None else {}),
                    **({"entities": self._entities} if self._entities is not None else {}),
                }
            )
            try:
                artifact = await self._compiler.compile(request)
            except BaseException:
                # A failed compile (a timeout, a dropped connection) says nothing about how long
                # the next one takes, so the pace falls back to ``min_interval``.
                self._last_took = 0.0
                raise
            self._last_took = self._clock() - self._last_started
            if self._disposed:
                return
            if self._latest is None or artifact.revision > self._latest.revision:
                self._latest = artifact
            self._hand_out(artifact)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            if self._disposed:
                return
            if done:
                self._settle(error=exc)
                return
            # A failed in-progress compile is skipped; the next text (or finish) sends again.
        else:
            if done:
                self._settle(artifact=artifact)
                return
        self._in_flight = False
        if self._done and self._finishing is not None:
            self._request(immediate=True)
        elif self._pending:
            self._request()

    def _settle(
        self, *, artifact: SurfaceArtifact | None = None, error: Exception | None = None
    ) -> None:
        self._in_flight = False
        finishing, self._finishing = self._finishing, None
        if finishing is None or finishing.done():
            return
        if error is not None:
            finishing.set_exception(error)
        else:
            assert artifact is not None
            finishing.set_result(artifact)

    def _snapshot(self, artifact: SurfaceArtifact) -> None:
        self._last_sent = artifact
        self._handed_scripts.update(script.asset_key for script in artifact.scripts or [])
        for listener in list(self._snapshot_listeners):
            listener(artifact)

    def _hand_out(self, artifact: SurfaceArtifact) -> None:
        if self._last_sent is None:
            self._snapshot(artifact)
            return
        if artifact.revision <= self._last_sent.revision:
            return
        update = diff_artifacts(self._last_sent, artifact)
        if update is None:
            return  # Nothing changed: the base stays the last artifact handed out.
        brings_scripts = any(
            script.asset_key not in self._handed_scripts for script in artifact.scripts or []
        )
        if update == "snapshot" or brings_scripts:
            # A block whose program the Host does not have yet comes with that program.
            self._snapshot(artifact)
            return
        self._last_sent = artifact
        for update_listener in list(self._update_listeners):
            update_listener(update)


# --- Answer turns in an agent framework ------------------------------------------------------
# What ``langchain.answer_node`` and ``adk.stream_answer`` share: the frames they hand the Host,
# the turn they record, and the ids they make. Neither framework is imported here.

#: The ``type`` of every answer frame ``answer_node`` and ``stream_answer`` hand the Host.
ANSWER_FRAME = "littlepress.answer"


class AnswerTurn(TypedDict):
    """One answer turn, as plain JSON a checkpointer or a database can save.

    ``enabled`` is the switch's value for this turn; the prompt and the display both followed
    it. ``rendered_by`` says how to show the turn, now and in history: ``littlepress`` means
    draw ``artifact`` (the final ``SurfaceArtifact``; its ``scripts`` hold the compiled program
    of each script block, to serve by ``asset_key``); ``host`` means show ``text`` as you show
    any answer, because the switch was off or, with ``error``, because LittlePress could not
    compile it. ``text`` is what the model wrote. ``turn_id`` names the turn and
    ``surface_id`` the surface its frames drew. ``message_id`` is the Host's own record of the
    turn: the id of the ``AIMessage`` ``answer_node`` added (the same as ``turn_id``), or the
    ADK ``invocation_id`` of the run ``stream_answer`` followed.
    """

    enabled: bool
    rendered_by: Literal["littlepress", "host"]
    turn_id: str
    surface_id: str
    message_id: str
    text: str
    artifact: NotRequired[dict[str, Any]]
    error: NotRequired[dict[str, Any]]


# A surface id is ``<prefix>_<turn>.a<10 characters>``: the turn is 12 hex digits, so the
# suffix is always 25 characters and the prefix may take the rest of the contract's 160.
_TURN_DIGITS = 12
_ID_SUFFIX = len(f"_{'0' * _TURN_DIGITS}.a00{'0' * 8}")
#: The longest ``surface_id_prefix`` ``answer_node`` and ``stream_answer`` take.
MAX_ANSWER_PREFIX_LENGTH = _MAX_ID_LENGTH - _ID_SUFFIX
_PREFIX = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]*")


def _check_prefix(surface_id_prefix: str) -> None:
    if len(surface_id_prefix) > MAX_ANSWER_PREFIX_LENGTH or not _PREFIX.fullmatch(
        surface_id_prefix
    ):
        raise ValueError(
            f"surface_id_prefix must be 1 to {MAX_ANSWER_PREFIX_LENGTH} letters, digits, '.', "
            "'_', ':' or '-', starting with a letter or digit: 25 characters are added to it "
            "and a surface id has at most 160."
        )


def _snapshot_frame(turn_id: str, surface_id: str, artifact: SurfaceArtifact) -> dict[str, Any]:
    return {
        "type": ANSWER_FRAME,
        "event": "snapshot",
        "turn_id": turn_id,
        "surface_id": surface_id,
        "artifact": artifact.model_dump(mode="json", exclude_none=True),
    }


def _update_frame(turn_id: str, surface_id: str, update: SurfaceUpdate) -> dict[str, Any]:
    return {
        "type": ANSWER_FRAME,
        "event": "update",
        "turn_id": turn_id,
        "surface_id": surface_id,
        "update": update.model_dump(mode="json", exclude_none=True),
    }


def _host_rendered_frame(turn_id: str, surface_id: str, text: str) -> dict[str, Any]:
    return {
        "type": ANSWER_FRAME,
        "event": "host_rendered",
        "turn_id": turn_id,
        "surface_id": surface_id,
        "text": text,
    }
