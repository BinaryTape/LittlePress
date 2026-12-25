#!/usr/bin/env python3
"""Copy Foundation contract fixtures into private mobile test bundles."""

from __future__ import annotations

import argparse
from pathlib import Path
import shutil


FOUNDATION_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = FOUNDATION_ROOT.parents[1]
SURFACE_ARTIFACT = FOUNDATION_ROOT / "contracts/fixtures/valid/surface-artifact.json"
PROGRAM_CONFORMANCE = FOUNDATION_ROOT / "contracts/fixtures/aegis-conformance.json"
PROGRAM_RUNTIME_CONFORMANCE = FOUNDATION_ROOT / "contracts/fixtures/aegis-runtime-conformance.json"
# What the Web, Android and iOS Hosts of `aegis-quickjs-ui` must do alike, and where they differ.
UI_HOST_CONFORMANCE = FOUNDATION_ROOT / "contracts/fixtures/aegis-ui-host-conformance.json"
# The packaged `aegis-quickjs-ui` manifest itself: the iOS decoder is tested against the real file.
UI_RUNTIME_MANIFEST = REPO_ROOT / "ui-foundation/aegis/spec/runtime/aegis-quickjs-ui/2.0.0/manifest.json"
FIELD_VALIDATION = FOUNDATION_ROOT / "contracts/fixtures/renderer/field-validation.json"
STATUS_TONE = FOUNDATION_ROOT / "contracts/fixtures/renderer/status-tone.json"
APPEARANCE = FOUNDATION_ROOT / "contracts/fixtures/renderer/appearance.json"
THEME_PRESETS = FOUNDATION_ROOT / "contracts/catalog/generated/theme-presets.json"
SCALAR_TEXT = FOUNDATION_ROOT / "contracts/fixtures/renderer/scalar-text.json"
ACTION_PAYLOAD = FOUNDATION_ROOT / "contracts/fixtures/renderer/action-payload.json"
TABLE_LAYOUT = FOUNDATION_ROOT / "contracts/fixtures/renderer/table-layout.json"
GRID_FLOW_LAYOUT = FOUNDATION_ROOT / "contracts/fixtures/renderer/grid-flow-layout.json"
# Grids and carousels that repeat over a bound array.
REPEATED_ITEMS = FOUNDATION_ROOT / "contracts/fixtures/renderer/repeated-items.json"
TONE_SURFACES = FOUNDATION_ROOT / "contracts/fixtures/renderer/tone-surfaces.json"
ANSWER_BLOCKS = FOUNDATION_ROOT / "contracts/fixtures/renderer/answer-blocks.json"
SCATTER_AXES = FOUNDATION_ROOT / "contracts/fixtures/renderer/scatter-axes.json"
# Carousels and tappable images, as the LP-MDX compiler sends them.
CAROUSEL = FOUNDATION_ROOT / "contracts/fixtures/renderer/carousel.json"
ANSWER_STREAMING = FOUNDATION_ROOT / "contracts/fixtures/renderer/answer-streaming.json"
MAP_WIDGET = FOUNDATION_ROOT / "contracts/fixtures/renderer/map-widget.json"
FILE_LIST = FOUNDATION_ROOT / "contracts/fixtures/renderer/file-list.json"
ANSWER_VIDEO = FOUNDATION_ROOT / "contracts/fixtures/renderer/answer-video.json"
WRITING_BLOCK = FOUNDATION_ROOT / "contracts/fixtures/renderer/writing-block.json"
FOLLOW_UP = FOUNDATION_ROOT / "contracts/fixtures/renderer/follow-up.json"
LOCAL_CALCULATION = FOUNDATION_ROOT / "contracts/fixtures/renderer/local-calculation.json"
# The bytes `LPDownload_Default` writes for each case, which every renderer must match exactly.
DOWNLOAD_EXPORT = FOUNDATION_ROOT / "contracts/fixtures/renderer/download-export.json"
INTERACTIVE_QUOTE = FOUNDATION_ROOT / "contracts/fixtures/renderer/interactive-quote.json"
FORM_PROGRESS = FOUNDATION_ROOT / "contracts/fixtures/renderer/form-progress.json"
HOST_VALUES = FOUNDATION_ROOT / "contracts/fixtures/renderer/host-values.json"
HOST_COMPONENT = FOUNDATION_ROOT / "contracts/fixtures/renderer/host-component.json"
ATLAS_COMMERCE_DIVERGING = (
    FOUNDATION_ROOT / "contracts/fixtures/renderer/atlas-commerce-diverging.json"
)
ATLAS_EDITORIAL = FOUNDATION_ROOT / "contracts/fixtures/renderer/atlas-editorial.json"
ATLAS_ACTIONS = FOUNDATION_ROOT / "contracts/fixtures/renderer/atlas-actions.json"
ATLAS_PROSE = FOUNDATION_ROOT / "contracts/fixtures/renderer/atlas-prose.json"
ATLAS_MEDIA = FOUNDATION_ROOT / "contracts/fixtures/renderer/atlas-media.json"
BASE_CATALOG = FOUNDATION_ROOT / "contracts/catalog/base-catalog.json"
COMPONENT_DEFINITIONS = FOUNDATION_ROOT / "contracts/catalog/generated/component-definitions.json"
# (source, private mobile test copy). The iOS Simulator cannot read the checkout (macOS blocks
# it under ~/Desktop and other protected folders), so iOS tests read only their bundle's copy.
COPIES = (
    (
        MAP_WIDGET,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/map-widget.json",
    ),
    (
        MAP_WIDGET,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/map-widget.json",
    ),
    (
        FILE_LIST,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/file-list.json",
    ),
    (
        FILE_LIST,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/file-list.json",
    ),
    (
        ANSWER_VIDEO,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/answer-video.json",
    ),
    (
        ATLAS_MEDIA,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/atlas-media.json",
    ),
    (
        ATLAS_MEDIA,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/atlas-media.json",
    ),
    (
        ATLAS_EDITORIAL,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/atlas-editorial.json",
    ),
    (
        ATLAS_EDITORIAL,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/atlas-editorial.json",
    ),
    (
        APPEARANCE,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/appearance.json",
    ),
    (
        THEME_PRESETS,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/theme-presets.json",
    ),
    (
        APPEARANCE,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/appearance.json",
    ),
    (
        THEME_PRESETS,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/theme-presets.json",
    ),
    (
        PROGRAM_RUNTIME_CONFORMANCE,
        REPO_ROOT / "ui-foundation/android/sdk-export/src/androidHostTest/resources/aegis-runtime-conformance.json",
    ),
    (
        PROGRAM_RUNTIME_CONFORMANCE,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressAegisTests/Fixtures/aegis-runtime-conformance.json",
    ),
    (
        UI_HOST_CONFORMANCE,
        REPO_ROOT / "ui-foundation/android/sdk-aegis-android/src/test/resources/aegis-ui-host-conformance.json",
    ),
    (
        UI_HOST_CONFORMANCE,
        REPO_ROOT
        / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressAegisTests/Fixtures/aegis-ui-host-conformance.json",
    ),
    (
        UI_RUNTIME_MANIFEST,
        REPO_ROOT
        / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressAegisTests/Fixtures/aegis-quickjs-ui-manifest.json",
    ),
    (
        PROGRAM_CONFORMANCE,
        REPO_ROOT / "ui-foundation/android/sdk-export/src/androidHostTest/resources/aegis-conformance.json",
    ),
    (
        PROGRAM_CONFORMANCE,
        REPO_ROOT / "ui-foundation/android/sdk-aegis-android/src/test/resources/aegis-conformance.json",
    ),
    (
        PROGRAM_CONFORMANCE,
        REPO_ROOT
        / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressAegisTests/Fixtures/aegis-conformance.json",
    ),
    (
        BASE_CATALOG,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/base-catalog.json",
    ),
    (
        COMPONENT_DEFINITIONS,
        REPO_ROOT
        / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/component-definitions.json",
    ),
    (
        SCALAR_TEXT,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/scalar-text.json",
    ),
    (
        SCALAR_TEXT,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/scalar-text.json",
    ),
    (
        SURFACE_ARTIFACT,
        REPO_ROOT / "ui-foundation/android/sdk-export/src/androidHostTest/resources/surface-artifact.json",
    ),
    (
        SURFACE_ARTIFACT,
        REPO_ROOT
        / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/surface-artifact.json",
    ),
    (
        FIELD_VALIDATION,
        REPO_ROOT
        / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/field-validation.json",
    ),
    (
        FIELD_VALIDATION,
        REPO_ROOT
        / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/field-validation.json",
    ),
    (
        STATUS_TONE,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/status-tone.json",
    ),
    (
        STATUS_TONE,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/status-tone.json",
    ),
    (
        ACTION_PAYLOAD,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/action-payload.json",
    ),
    (
        ACTION_PAYLOAD,
        REPO_ROOT
        / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/action-payload.json",
    ),
    (
        TABLE_LAYOUT,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/table-layout.json",
    ),
    (
        TABLE_LAYOUT,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/table-layout.json",
    ),
    (
        CAROUSEL,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/carousel.json",
    ),
    (
        CAROUSEL,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/carousel.json",
    ),
    (
        REPEATED_ITEMS,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/repeated-items.json",
    ),
    (
        REPEATED_ITEMS,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/repeated-items.json",
    ),
    (
        GRID_FLOW_LAYOUT,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/grid-flow-layout.json",
    ),
    (
        GRID_FLOW_LAYOUT,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/grid-flow-layout.json",
    ),
    (
        TONE_SURFACES,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/tone-surfaces.json",
    ),
    (
        TONE_SURFACES,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/tone-surfaces.json",
    ),
    (
        ANSWER_BLOCKS,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/answer-blocks.json",
    ),
    (
        SCATTER_AXES,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/scatter-axes.json",
    ),
    (
        SCATTER_AXES,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/scatter-axes.json",
    ),
    (
        ANSWER_BLOCKS,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/answer-blocks.json",
    ),
    (
        WRITING_BLOCK,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/writing-block.json",
    ),
    (
        WRITING_BLOCK,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/writing-block.json",
    ),
    (
        ANSWER_STREAMING,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/answer-streaming.json",
    ),
    (
        ANSWER_STREAMING,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/answer-streaming.json",
    ),
    (
        FOLLOW_UP,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/follow-up.json",
    ),
    (
        DOWNLOAD_EXPORT,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/download-export.json",
    ),
    (
        DOWNLOAD_EXPORT,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/download-export.json",
    ),
    (
        LOCAL_CALCULATION,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/local-calculation.json",
    ),
    (
        LOCAL_CALCULATION,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/local-calculation.json",
    ),
    (
        INTERACTIVE_QUOTE,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/interactive-quote.json",
    ),
    (
        INTERACTIVE_QUOTE,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/interactive-quote.json",
    ),
    (
        ATLAS_COMMERCE_DIVERGING,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/atlas-commerce-diverging.json",
    ),
    (
        ATLAS_COMMERCE_DIVERGING,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/atlas-commerce-diverging.json",
    ),
    (
        ATLAS_ACTIONS,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/atlas-actions.json",
    ),
    (
        ATLAS_ACTIONS,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/atlas-actions.json",
    ),
    (
        ATLAS_PROSE,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/atlas-prose.json",
    ),
    (
        ATLAS_PROSE,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/atlas-prose.json",
    ),
    (
        FORM_PROGRESS,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/form-progress.json",
    ),
    (
        FORM_PROGRESS,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/form-progress.json",
    ),
    (
        HOST_VALUES,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/host-values.json",
    ),
    (
        HOST_VALUES,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/host-values.json",
    ),
    (
        HOST_COMPONENT,
        REPO_ROOT / "ui-foundation/android/sdk-renderer-compose/src/jvmTest/resources/host-component.json",
    ),
    (
        HOST_COMPONENT,
        REPO_ROOT / "ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/host-component.json",
    ),
)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    for source, target in COPIES:
        if args.check:
            if not target.is_file() or target.read_bytes() != source.read_bytes():
                raise SystemExit(f"stale mobile Foundation fixture: {target}")
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
