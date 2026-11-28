"""The Atlas Report list is exactly what the Report compiler can put in a report.

The Atlas Lab shows "available in Report" from the Report browse scope that Atlas exports
(``browseScopes["report"]`` in ``littlepress_atlas.atlas_export()``). A report compiles
through the Widget compiler (``report_surface/workflow.py``), and
``report_surface/checks.py`` rejects every tag in ``ACTION_TAGS`` before compilation.
These tests hold the two together in both directions: nothing the compiler can put in a
report is missing from the list, and every component on the list really comes out of a
body with none of the tags the checks reject.
"""

from __future__ import annotations

import xml.etree.ElementTree as ET
from typing import Any

from littlepress_atlas import atlas_export
from littlepress_generation.report.checks import ACTION_TAGS
from littlepress_generation.widget.compiler import (
    CHART_COMPONENTS,
    SEMANTIC_COMPONENTS,
    _BASE_COMPONENT_NAMES,
    compile_widget,
)
from littlepress_generation.widget.models import (
    WidgetChrome,
    WidgetSurfaceRequest,
)

# The Foundation component each tag a report may not use compiles to. A tag added to
# ACTION_TAGS without a row here fails the first assertion below.
_ACTION_TAG_COMPONENTS = {
    "ui-button": "LPButton_Default",
    "ui-form": "LPForm_Default",
    "ui-input": "LPInputField_Default",
    "ui-textarea": "LPInputField_Default",
    "ui-select": "LPSelect_Default",
    "ui-radio-group": "LPChoiceGroup_Default",
    "ui-checkbox-group": "LPChoiceGroup_Default",
    "ui-checkbox": "LPCheckbox_Default",
    "ui-slider": "LPSlider_Default",
}

_SERIES = [
    {"label": "W1", "web": 10, "app": 5},
    {"label": "W2", "web": 12, "app": 6},
    {"label": "W3", "web": 14, "app": 7},
]
_DATA: dict[str, Any] = {
    "series": _SERIES,
    "parts": [{"label": "Web", "share": 3}, {"label": "App", "share": 2}],
    "scores": [{"label": f"Axis {index}", "score": 0.5} for index in range(5)],
    "points": [{"label": "P", "x": 1, "y": 2}, {"label": "Q", "x": 2, "y": 3}],
    "metrics": [{"label": "Orders", "value": 120}, {"label": "Refunds", "value": 8}],
    "steps": [
        {"title": "Collected", "detail": "All channels", "state": "done"},
        {"title": "Checked", "detail": "Totals match", "state": "current"},
    ],
    "columns": [{"label": "Paid"}, {"label": "Organic"}],
    "rows": [{"label": "Orders", "cells": [{"value": 120}, {"value": 80}]}],
    "records": [{"id": "a", "title": "Paid ads"}, {"id": "b", "title": "Affiliates"}],
    "done": 4,
    "total": 9,
    "revenue": 5800,
    "cover": "https://example.com/cover.png",
}
# One report body that uses every tag a report may use, with no action anywhere.
_BODY = """
<ui-column>
  <ui-kicker value="Weekly report" />
  <ui-title value="Sales rose" role="heading" />
  <ui-text value="Contribution profit fell." />
  <ui-meta value="Data as of Monday" />
  <ui-chip label="Paid" tone="accent" />
  <ui-icon name="star" decorative="true" />
  <ui-image source="{$/cover}" alt="Cover" ratio="wide" />
  <ui-divider />
  <ui-card><ui-stat value="{$/revenue}" label="Revenue" unit="USD" /></ui-card>
  <ui-progress value="{$/done}" total="{$/total}" label="Checks done" />
  <ui-grid columns="2"><ui-text value="Left" /><ui-text value="Right" /></ui-grid>
  <ui-result-list source="{$/records}" title-path="title" />
  <ui-tabs><ui-tab label="One"><ui-text value="First" /></ui-tab><ui-tab label="Two"><ui-text value="Second" /></ui-tab></ui-tabs>
  <ui-metric-group source="{$/metrics}" heading="Totals" />
  <ui-timeline source="{$/steps}" />
  <ui-comparison rows="{$/rows}" columns="{$/columns}" />
  <ui-chart source="{$/series}" kind="bar" label-path="label" series-paths="web,app" title="Bar" />
  <ui-chart source="{$/series}" kind="line" label-path="label" series-paths="web,app" title="Line" />
  <ui-chart source="{$/series}" kind="area" label-path="label" series-paths="web,app" title="Area" />
  <ui-chart source="{$/parts}" kind="pie" label-path="label" series-paths="share" title="Pie" />
  <ui-chart source="{$/scores}" kind="radar" label-path="label" series-paths="score" title="Radar" />
  <ui-chart source="{$/parts}" kind="radial" label-path="label" series-paths="share" title="Radial" />
  <ui-chart source="{$/points}" kind="scatter" label-path="label" series-paths="x,y" series-labels="X,Y" title="Scatter" />
</ui-column>
"""


def _report_components() -> frozenset[str]:
    return frozenset(atlas_export()["browseScopes"]["report"])


def test_nothing_the_report_compiler_can_emit_is_missing_from_the_atlas_list() -> None:
    """What the Widget compiler emits, less what only a rejected tag produces.

    ``LPAsyncState_Default`` is left out on purpose: only the hand-written Widget loading
    and error frames emit it, and a report never uses them.
    """
    assert set(_ACTION_TAG_COMPONENTS) == ACTION_TAGS
    emittable = {
        *_BASE_COMPONENT_NAMES.values(),
        *SEMANTIC_COMPONENTS.values(),
        *CHART_COMPONENTS.values(),
    }
    reachable = emittable - set(_ACTION_TAG_COMPONENTS.values())
    assert reachable <= _report_components()


def test_every_component_on_the_atlas_list_comes_out_of_a_body_without_actions() -> None:
    body = f"<ui-surface>{_BODY}</ui-surface>"
    root = ET.fromstring(body)
    # The same rule report_surface/checks.py applies to a model's report body.
    assert not [
        element.tag
        for element in root.iter()
        if element.tag in ACTION_TAGS or element.get("action") is not None
    ]
    bundle = compile_widget(
        WidgetSurfaceRequest(answer="Compiler policy test.",
            question="Flow Report: weekly",
            data=_DATA,

            footprint="wide",
            chrome=WidgetChrome(frame="none"),
        ),
        body,
        "test",
    )
    emitted = {
        component["component"]
        for message in bundle["messages"]
        for operation in ("createSurface", "updateComponents")
        if isinstance(message.get(operation), dict)
        for component in message[operation].get("components") or []
    }
    assert emitted == _report_components()
