"""Compile streaming: section boundaries are stable however the text is chunked."""

from __future__ import annotations

import json
import random
from pathlib import Path

from littlepress_generation.lpml import WidgetLpmlFrontend
from littlepress_generation.lpml.streaming import (
    LpmlSectionStream,
    iter_snapshots,
    strip_pending_actions,
)
from littlepress_foundation.contracts import GenerateRequest
from lpml_test_helpers import compile_authoring_document

DOCUMENT = """<ui-surface recipe="result.list" state="success">
  <ui-column gap="md">
    <ui-kicker value="{$/note}" tone="default" />
    <ui-row gap="sm" align="center" justify="between" wrap="true">
      <ui-title value="{$/title}" role="title" />
      <ui-chip label="{$/status}" tone="accent" />
    </ui-row>
    <ui-result-list source="{$/items}" id-path="id" title-path="title" meta-path="meta" action="reservation.slot.select" />
    <ui-caption value="{$/status}" />
    <ui-divider emphasis="normal" />
    <ui-button label="Ask the restaurant" action="reservation.help" intent="ghost" />
  </ui-column>
</ui-surface>"""


def _chunks(text: str, seed: int) -> list[str]:
    rng = random.Random(seed)
    chunks: list[str] = []
    position = 0
    while position < len(text):
        size = rng.randint(1, 17)
        chunks.append(text[position : position + size])
        position += size
    return chunks


def test_every_section_close_yields_a_parseable_snapshot() -> None:
    snapshots = iter_snapshots(list(DOCUMENT))
    # kicker, row, list, caption, divider, button, then the closing column and root.
    assert len(snapshots) == 8
    frontend = WidgetLpmlFrontend()
    for snapshot in snapshots:
        frontend.parse(snapshot)
    assert snapshots[-1] == DOCUMENT
    first = frontend.parse(snapshots[0])
    assert [child.tag for child in first.root.children[0].children] == ["ui-kicker"]
    third = frontend.parse(snapshots[2])
    assert [child.tag for child in third.root.children[0].children] == [
        "ui-kicker",
        "ui-row",
        "ui-result-list",
    ]


def test_chunking_only_skips_intermediate_states_never_invents_them() -> None:
    """Several sections closing inside one chunk collapse into the latest state.

    Whatever the chunking, every snapshot is one of the character-level states, the order
    is preserved, and the last snapshot is the whole document.
    """
    reference = iter_snapshots(list(DOCUMENT))
    for seed in range(12):
        snapshots = iter_snapshots(_chunks(DOCUMENT, seed))
        positions = [reference.index(snapshot) for snapshot in snapshots]
        assert positions == sorted(positions) and len(set(positions)) == len(positions)
        assert snapshots[-1] == DOCUMENT
    assert iter_snapshots([DOCUMENT]) == [DOCUMENT]


def test_a_push_past_the_boundary_closes_only_what_was_open_there() -> None:
    """One push can close a section and open the next one; the snapshot ends at the close.

    A Flow Report streams sections as columns under the root. A delta that holds the end of
    one column and the start tag of the next must still give a snapshot that parses, with
    the second column left out: it closes the root alone, not the column opened after it.
    """
    stream = LpmlSectionStream()
    stream.push('<ui-surface><ui-text value="a" />')
    assert stream.push('<ui-column><ui-text value="b" /></ui-column><ui-column><ui-text value="c"')
    snapshot = stream.snapshot()
    assert snapshot == '<ui-surface><ui-text value="a" /><ui-column><ui-text value="b" /></ui-column></ui-surface>'
    WidgetLpmlFrontend().parse(snapshot)


def test_a_stream_without_a_byte_limit_keeps_reading() -> None:
    long_text = '<ui-surface><ui-text value="' + "y" * 40_000 + '" />'
    limited = LpmlSectionStream()
    assert not limited.push(long_text) and limited.malformed
    unlimited = LpmlSectionStream(max_bytes=None)
    assert unlimited.push(long_text) and not unlimited.malformed and unlimited.snapshot() is not None


def test_prose_before_the_document_and_quoted_angle_brackets_are_ignored() -> None:
    text = (
        'Here is the card:\n```xml\n<ui-surface state="success">'
        '<ui-title value="a > b" role="title" /><ui-text value="{$/summary}" /></ui-surface>'
    )
    stream = LpmlSectionStream()
    stream.push(text)
    assert stream.sections == 3 and stream.closed
    assert stream.snapshot() is not None and stream.section_depth == 2


def test_malformed_close_stops_snapshots() -> None:
    stream = LpmlSectionStream()
    stream.push('<ui-surface state="success"><ui-column><ui-text value="x" /></ui-row>')
    assert stream.malformed is True
    assert stream.push("<ui-text />") is False


def test_pending_actions_are_stripped_until_the_document_completes() -> None:
    frontend = WidgetLpmlFrontend()
    stream = LpmlSectionStream()
    stream.push(DOCUMENT)
    document = frontend.parse(stream.snapshot() or "")
    trimmed = strip_pending_actions(document, stream.section_depth)
    assert trimmed is not None
    assert [child.tag for child in trimmed.root.children[0].children] == [
        "ui-kicker",
        "ui-row",
        "ui-result-list",
        "ui-caption",
    ]
    only_button = frontend.parse(
        '<ui-surface state="success"><ui-column>'
        '<ui-button label="Go" action="x" intent="ink" /></ui-column></ui-surface>'
    )
    assert strip_pending_actions(only_button, 3) is None


def test_partial_component_ids_are_a_prefix_of_the_final_ids() -> None:
    request = GenerateRequest.model_validate(
        json.loads(
            (Path(__file__).parent / "fixtures/lpml/requests/layout-adjustments.json").read_text(
                encoding="utf-8"
            )
        )
    )
    relaxed = request.model_copy(
        update={"actions": request.actions.model_copy(update={"required": []})}
    )
    frontend = WidgetLpmlFrontend()
    stream = LpmlSectionStream()
    previous: list[str] = []
    for chunk in _chunks(DOCUMENT, 3):
        if not stream.push(chunk):
            continue
        snapshot = stream.snapshot()
        assert snapshot is not None
        document = frontend.parse(snapshot)
        trimmed = (
            document if stream.closed else strip_pending_actions(document, stream.section_depth)
        )
        if trimmed is None:
            continue
        ids = [
            component["id"] for component in compile_authoring_document(trimmed, relaxed).components
        ]
        # Ids come from document order, so each partial is a prefix of the next (root first).
        assert ids[: len(previous)] == previous
        previous = ids
    assert previous and previous[-1].startswith("button_")


def test_a_snapshot_says_how_many_top_level_children_it_holds() -> None:
    """Counted where the snapshot ends, not where the push stopped reading.

    A Flow Report shows only whole sections, so a snapshot holding no more of them than the
    last one it read cannot show anything new.
    """
    stream = LpmlSectionStream(max_bytes=None)
    assert stream.push('<ui-surface><ui-column><ui-title value="A" role="title" />')
    assert stream.snapshot() is not None and stream.snapshot_children == 1
    assert stream.push('<ui-text value="a" />')
    assert stream.snapshot() is not None and stream.snapshot_children == 1
    # The first column closes, and the next one opens in the same push: the snapshot ends
    # where the first one closed, so it holds one child.
    assert stream.push('</ui-column><ui-column><ui-text value="b"')
    assert stream.snapshot() is not None and stream.snapshot_children == 1
    assert stream.push(" /></ui-column>")
    assert stream.snapshot() is not None and stream.snapshot_children == 2
    assert stream.push('<report-issue kind="conflict" message="m" />')
    assert stream.snapshot() is not None and stream.snapshot_children == 3
