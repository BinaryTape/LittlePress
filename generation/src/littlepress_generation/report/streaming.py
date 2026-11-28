"""Stream a Flow Report: finished sections appear while the model still writes.

This follows the Widget's compile streaming (``widget/streaming.py``, ADR 0004
section 6) layer by layer (generation output design, section 5.2):

1. The provider streams the text of one LPML element. Foundation's ``LpmlSectionStream``
   offers a parseable snapshot each time an element closes at section depth.
2. A direct child of ``ui-surface`` is shown only when it is complete, so a section is
   never shown half written. When the stream cuts at the root's direct children (an answer
   that opens with an issue), every snapshot ends at a child's own end tag, so the last
   child is complete. Otherwise a snapshot may end inside the last child, closed only to
   parse, so that child waits until the next one starts. The report title is in the root's
   start tag; there is no plan, so how many sections will follow is not known.
3. Each newly finished section is checked once, on its own, with the checks, the data
   reading and the compiler the final answer uses (``workflow.prepare_section``, then
   ``compile_report_body`` and ``validate_report_document`` on a body holding only that
   section). It is compiled numbered as it is in the whole body, so its components get the
   final body's ids. A section already shown is not checked again. What concerns the
   sections together is checked as each one is added, and the root's own layer (its list
   of sections) on every partial: unique section ids, titles and component ids, and the
   root component with its children. A new ``report-issue`` is checked once too. The
   result is a ReportDocument-shaped partial holding the sections and every issue written
   so far, put together from those checked parts. Its body has the final body's surface id
   (fixed by the input and the title) and the same component ids, so a renderer can swap in
   the final document without moving a section already on screen. Checks that compare
   sections with each other in both directions (an earlier sentence against a later table)
   run only on the final answer.
4. Each partial also carries the chat answer read from its first section: provisional
   until the result.
5. The final answer still goes through ``create_report`` (every check, one repair, the
   run record), reusing the streamed text as the first response. A partial is never the
   result: only ``ReportOutput`` is.

The deterministic provider streams its offline answer in small pieces, so the offline
demo shows sections appearing too. A provider without ``stream_text`` yields only the
final result.
"""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
import json
from time import perf_counter
from typing import TYPE_CHECKING, Any
import xml.etree.ElementTree as ET

from pydantic import ValidationError

from littlepress_foundation.catalog import catalog_core_icon_names
from littlepress_generation.lpml.streaming import LpmlSectionStream
from littlepress_generation.a2ui.schema import validate_catalog_messages, validate_envelope_messages
from littlepress_generation.config import InferenceSettings
from littlepress_generation.diagnostics import DiagnosticEmitter
from littlepress_generation.providers.model_client import (
    ProviderRunResult,
    ProviderTextResult,
    TextGenerationClient,
)
from littlepress_generation.providers.registry import build_surface_authoring_client
from littlepress_generation.providers.run_calls import RunCancelled
from littlepress_generation.report.document import validate_report_document

from .answer import report_answer
from .markup import ISSUE_TAG, REPORT_ROOT, SECTION_TAG, ReportMarkup, ReportMarkupError, parse_report_markup
from .models import ReportIssue, ReportOutput, ReportRequest
from .narrative import narrative_errors
from .normalize import normalize_markup
from .offline import offline_answer
from .projection import CheckTable
from .prompts import (
    REPORT_PROMPT_VERSION,
    report_developer_prompt,
    report_prompt_sha256,
    report_user_prompt,
)
from .workflow import (
    COMPILER_NAME,
    _configured_model,
    _StageFailure,
    compile_report_body,
    create_report,
    prepare_section,
    report_input_id,
    report_settings,
)

if TYPE_CHECKING:
    from .knowledge import KnowledgeMaterial

# The offline answer is fed in pieces this long, so its sections close one at a time.
OFFLINE_CHUNK_CHARS = 48


@dataclass(frozen=True)
class ReportPartial:
    """The sections finished so far, as a ReportDocument that is not the result.

    ``document`` passes the ReportDocument checks but holds only the sections written so
    far, with every issue written so far; its provenance note says it is partial. Show it
    marked as unfinished, replacing the previous partial whole (its ``issues`` replace the
    earlier ones, never add to them); never save it or treat it as the report. Each partial
    is its own copy.

    ``answer`` is ``report_answer`` of that document: provisional, because a repair may
    rewrite the first section, and the result's ``answer`` wins.
    """

    document: dict[str, Any]
    answer: str

    @property
    def sections_written(self) -> int:
        return len(self.document["sections"])


@dataclass
class _Section:
    """A section already shown: what it adds to every later partial."""

    id: str
    title: str
    # Elements in the section as read, to notice a later snapshot reading it differently.
    size: int
    entry: dict[str, Any]
    column: str
    components: list[dict[str, Any]]
    views: dict[str, Any]
    tables: list[CheckTable]


def _signature(element: ET.Element) -> tuple[str, str, int]:
    heading = element[0] if len(element) else None
    if heading is None:
        return "", "", 0
    return heading.get("id") or "", heading.get("value") or "", sum(1 for _ in element.iter())


def _numbered(components: list[dict[str, Any]]) -> int:
    """The nodes these components took numbers for: all but the root and list item templates."""
    templates = {
        component["children"]["componentId"]
        for component in components
        if isinstance(component.get("children"), dict)
    }
    return sum(
        1 for component in components if component["id"] != "root" and component["id"] not in templates
    )


class _PartialReports:
    """Turns streamed markup into partial documents, one per new finished section or issue.

    Each section and issue is checked once, when it is first finished (module docstring,
    step 3); every partial is put together from the parts checked so far.
    """

    def __init__(
        self,
        request: ReportRequest,
        settings: InferenceSettings,
        icon_names: tuple[str, ...],
        offline: bool,
    ) -> None:
        self.request = request
        self.settings = settings
        self.icon_names = icon_names
        self.offline = offline
        # No length limit: the provider's output ceiling bounds the answer.
        self.stream = LpmlSectionStream(max_bytes=None)
        self.shown: tuple[int, int] = (0, 0)
        self._stopped = False
        # Direct children of the root in the last snapshot read.
        self._read_children = 0
        self.input_hash = report_input_id(request).rsplit(".", 1)[-1]
        self.sections: list[_Section] = []
        self.issues: list[ReportIssue] = []
        # The nodes the shown sections numbered, so the next section continues after them.
        self.numbered = 0
        # The first section as read, for the rules about the first section, and the first
        # checked one-section document, whose fields every partial repeats.
        self.frame: dict[str, Any] | None = None
        self.root: dict[str, Any] | None = None

    def push(self, delta: str) -> ReportPartial | None:
        if not delta or not self.stream.push(delta):
            return None
        snapshot = self.stream.snapshot()
        # Once the root closes, the final answer follows at once, as the Widget stream does.
        if snapshot is None or self.stream.closed or self._stopped:
            return None
        # Sections at depth 2 or 3: which ones a snapshot finishes changes only when it holds
        # another direct child of the root, so the snapshots in between are not read. Deeper
        # (an extra column around the sections, which the reader removes), every one is.
        children = self.stream.snapshot_children
        if self.stream.section_depth < 4 and children == self._read_children:
            return None
        self._read_children = children
        # Section depth 2: snapshots end only where a direct child of the root ends.
        return self._partial(snapshot, last_ended=self.stream.section_depth == 2)

    def _finished(self, snapshot: str, last_ended: bool) -> ReportMarkup | None:
        fixed, _notes = normalize_markup(snapshot, self.request.data)
        try:
            root = ET.fromstring(fixed.strip())
        except ET.ParseError:
            return None
        if root.tag != REPORT_ROOT:
            return None
        # Unless every snapshot ends at a child's own end tag, the last child may have been
        # closed only to parse and still be half written.
        finished = list(root) if last_ended else list(root)[:-1]
        trimmed = ET.Element(REPORT_ROOT, dict(root.attrib))
        trimmed.extend(child for child in finished if child.tag in (SECTION_TAG, ISSUE_TAG))
        if not any(child.tag == SECTION_TAG for child in trimmed):
            return None
        try:
            parsed = parse_report_markup(ET.tostring(trimmed, encoding="unicode"))
        except ReportMarkupError:
            # The final answer goes to the repair; nothing partial is shown from it.
            self._stopped = True
            return None
        return parsed if isinstance(parsed, ReportMarkup) else None

    def _partial(self, snapshot: str, last_ended: bool) -> ReportPartial | None:
        markup = self._finished(snapshot, last_ended)
        if markup is None:
            return None
        counts = (len(markup.root), len(markup.issues))
        if counts == self.shown:
            return None
        try:
            self._same_as_shown(markup)
            for index in range(len(self.sections), len(markup.root)):
                self._add(markup.title, markup.root[index], index)
            if len(markup.issues) > len(self.issues):
                self._check_issues(markup.title, markup.issues[len(self.issues) :])
            root = self._root_layer()
        except (_StageFailure, ValidationError, ValueError):
            # These sections will go to the repair; do not show them, and show nothing
            # later that would sit under them.
            self._stopped = True
            return None
        self.issues = list(markup.issues)
        self.shown = counts
        payload = self._document(root)
        return ReportPartial(document=payload, answer=report_answer(payload))

    def _same_as_shown(self, markup: ReportMarkup) -> None:
        """Refuse a snapshot that reads a shown section or issue differently.

        A stream only adds text, so this happens only when a fix the reader makes to the
        whole answer (``normalize_markup``) stops applying.
        """
        if len(markup.root) < len(self.sections) or markup.issues[: len(self.issues)] != self.issues:
            raise ValueError("A section or issue already shown is no longer in the answer.")
        for shown, element in zip(self.sections, markup.root):
            if _signature(element) != (shown.id, shown.title, shown.size):
                raise ValueError(f"Section {shown.id!r} reads differently now.")

    def _add(self, title: str, element: ET.Element, index: int) -> None:
        """Check one newly finished section on its own and keep what it adds."""
        prepared = prepare_section(
            title,
            element,
            index + 1,
            self.request,
            tables=[table for section in self.sections for table in section.tables],
            offline=self.offline,
        )
        [(section_id, section_title)] = prepared.sections
        if any(section.id == section_id for section in self.sections):
            raise ValueError(f"section id {section_id!r} is used more than once.")
        if any(section.title == section_title for section in self.sections):
            raise ValueError(f"section title {section_title!r} is used more than once.")
        _compiled, fields = compile_report_body(
            self.request,
            title,
            prepared.data,
            prepared.lpml,
            self.settings,
            self.icon_names,
            report_id=f"report.partial.{self.input_hash}",
            sections=prepared.sections,
            issues=[],
            nodes_before=self.numbered,
        )
        payload = validate_report_document(
            {**fields, "provenance": self._provenance(len(self.sections) + 1, self.input_hash)}
        ).model_dump(mode="json")
        [message] = payload["body"]["messages"]
        created = message["createSurface"]
        components = created["components"]
        [root] = [component for component in components if component["id"] == "root"]
        layer = {key: value for key, value in root.items() if key != "children"}
        # Component and view ids carry the section's place in the body (``nodes_before``,
        # ``s<index>_<n>``) and the root takes only a title, so the parts cannot collide.
        if self.root is None:
            self.root, self.frame = layer, payload
        own = [component for component in components if component["id"] != "root"]
        views = created["dataModel"]["data"]["views"]
        [column] = root["children"]
        [entry] = payload["sections"]
        self.numbered += _numbered(components)
        self.sections.append(
            _Section(
                id=section_id,
                title=section_title,
                size=_signature(element)[2],
                entry=entry,
                column=column,
                components=own,
                views=views,
                tables=prepared.tables,
            )
        )

    def _check_issues(self, title: str, issues: list[ReportIssue]) -> None:
        """The word checks on newly written issues, against the sections shown so far."""
        errors = narrative_errors(
            ET.Element(REPORT_ROOT),
            title,
            [],
            self.request,
            [table for section in self.sections for table in section.tables],
            issues=[issue.message for issue in issues],
        )
        if errors:
            raise _StageFailure("body", "\n".join(dict.fromkeys(errors)))

    def _root_layer(self) -> dict[str, Any]:
        """The body's root component listing every shown section, checked on its own."""
        assert self.root is not None and self.frame is not None
        root = {**self.root, "children": [section.column for section in self.sections]}
        message = {
            "version": self.frame["body"]["messages"][0]["version"],
            "updateComponents": {"surfaceId": self.frame["body"]["surface_id"], "components": [root]},
        }
        errors = validate_envelope_messages([message]) or validate_catalog_messages([message])
        if errors:
            raise ValueError("The body's root component does not pass the A2UI checks.")
        return root

    def _document(self, root: dict[str, Any]) -> dict[str, Any]:
        assert self.frame is not None
        body = self.frame["body"]
        [message] = body["messages"]
        created = message["createSurface"]
        views: dict[str, Any] = {}
        for section in self.sections:
            views.update(section.views)
        document = {
            **self.frame,
            "issues": [issue.model_dump(mode="json") for issue in self.issues],
            "sections": [section.entry for section in self.sections],
            "provenance": self._provenance(len(self.sections), self.input_hash),
            "body": {
                **body,
                "messages": [
                    {
                        **message,
                        "createSurface": {
                            **created,
                            "components": [
                                root,
                                *(component for section in self.sections for component in section.components),
                            ],
                            "dataModel": {
                                **created["dataModel"],
                                "data": {**created["dataModel"]["data"], "views": views},
                            },
                        },
                    }
                ],
            },
        }
        # The parts are shared between partials; each partial is handed out as its own copy.
        copied: dict[str, Any] = json.loads(json.dumps(document))
        return copied

    def _provenance(self, finished: int, input_hash: str) -> dict[str, Any]:
        note = (
            f"Partial: {finished} section{'s' if finished != 1 else ''} written so far, not yet "
            "checked as a whole. Not a finished report."
        )
        if self.offline:
            return {
                "method": "offline_compile",
                "compiler": COMPILER_NAME,
                "compiler_version": self.settings.workflow_version,
                "model_run": None,
                "note": note,
            }
        return {
            "method": "model",
            "compiler": COMPILER_NAME,
            "compiler_version": self.settings.workflow_version,
            "model_run": {
                "provider": self.settings.provider,
                "model": _configured_model(self.settings),
                "prompt_version": f"{REPORT_PROMPT_VERSION}+sha256:{report_prompt_sha256()[:12]}",
                "run_id": f"partial.{input_hash}",
            },
            "note": note,
        }


def stream_report(
    request: ReportRequest,
    settings: InferenceSettings | None = None,
    *,
    client: TextGenerationClient | None = None,
    diagnostic_emit: DiagnosticEmitter | None = None,
    knowledge: KnowledgeMaterial | None = None,
) -> Iterator[ReportPartial | ReportOutput]:
    """Yield a partial each time another section or issue is finished, then the result.

    The last item is always ``create_report``'s result: a ``ReportOutput``. Its failures (``ReportGenerationError`` after the repair, and
    whatever the provider raises) propagate unchanged, after any partials already
    yielded. ``client`` and ``knowledge`` work as in ``create_report``; when the client has
    ``stream_text``, the answer is streamed.
    """
    settings = report_settings(settings or InferenceSettings())
    icon_names = tuple(catalog_core_icon_names())
    offline = settings.provider == "deterministic" and client is None
    partials = _PartialReports(request, settings, icon_names, offline)

    if offline:
        raw_text, _note = offline_answer(request)
        for start in range(0, len(raw_text), OFFLINE_CHUNK_CHARS):
            partial = partials.push(raw_text[start : start + OFFLINE_CHUNK_CHARS])
            if partial is not None:
                yield partial
        yield create_report(request, settings, diagnostic_emit=diagnostic_emit, knowledge=knowledge)
        return

    client_ = client or build_surface_authoring_client(settings)
    stream_text = getattr(client_, "stream_text", None)
    if stream_text is None:
        yield create_report(
            request, settings, client=client_, diagnostic_emit=diagnostic_emit, knowledge=knowledge
        )
        return

    started = perf_counter()
    run = ProviderRunResult()
    pieces: list[str] = []
    if diagnostic_emit is not None:
        diagnostic_emit(stage="report.authoring", attempt=1, outcome="started")
    try:
        for item in stream_text(report_developer_prompt(), report_user_prompt(request, icon_names)):
            if isinstance(item, ProviderRunResult):
                run = item
                continue
            pieces.append(item)
            partial = partials.push(item)
            if partial is not None:
                yield partial
    except (RunCancelled, GeneratorExit) as stop:
        if diagnostic_emit is not None:
            received = (
                stop.raw_text
                if isinstance(stop, RunCancelled) and stop.raw_text is not None
                else "".join(pieces)
            )
            diagnostic_emit(
                stage="report.authoring",
                attempt=1,
                outcome="cancelled",
                elapsed_ms=max(0, round((perf_counter() - started) * 1_000)),
                raw_text=received or None,
                error_code="cancelled",
            )
        raise
    except Exception:
        if diagnostic_emit is not None:
            diagnostic_emit(
                stage="report.authoring",
                attempt=1,
                outcome="partial" if pieces else "failed",
                elapsed_ms=max(0, round((perf_counter() - started) * 1_000)),
                raw_text="".join(pieces) or None,
                error_code="provider_error",
            )
        raise
    elapsed_ms = max(0, round((perf_counter() - started) * 1_000))
    first = ProviderTextResult(text="".join(pieces).strip(), run=run)
    yield create_report(
        request,
        settings,
        client=client_,
        first_response=first,
        first_response_ms=elapsed_ms,
        diagnostic_emit=diagnostic_emit,
        first_diagnostic_started=True,
        knowledge=knowledge,
    )


__all__ = ["ReportPartial", "stream_report"]
