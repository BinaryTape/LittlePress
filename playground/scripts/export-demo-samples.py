#!/usr/bin/env python3
"""Export the web Playground's Answer samples and two of its Report presets for the demo apps.

The files go into each demo app's own resources, under ``answers/`` and ``reports/``: the iOS app
(``ui-foundation/ios/DemoApp/Resources``) and the Android app (``ui-foundation/android/demo-app/src/main/assets``).
Another app is one more entry in ``PLATFORMS``.
``--platform all`` (the default) writes every app listed there.

Answer: the web Answer page plays each sample in ``answerSamples.ts`` through the Playground
service (``answer_demo.py``), which feeds the Markdown to the Python SDK's ``AnswerStream`` at a
model's pace and sends the page the first compiled artifact as a snapshot and every later one as
a ``SurfaceUpdate``. This script does the same, offline: the same ``AnswerStream``, with the
compiler Cloud's ``/v1/answers/compile`` runs (``compile_answer_artifact``) called in process, and
a fixed pace so the output is reproducible. It records what a Host would send the app, in order.
No network, no model, no credentials.

Report: the web Report page opens presets from ``public/presets/report/catalog.json`` and
``catalog.zh.json``. This copies the saved ``ReportDocument`` of the first presets the page lists
(``presetOrder.ts``) in both languages, keeping only what the apps show: the title, the question,
the issues to check, the sections and the body. How the report was made (model, prompt, run) and
its data references stay in the catalog.

Both modules are used through their registered entry points only: ``compile_answer_artifact``
from ``littlepress_generation`` and ``AnswerStream`` from ``littlepress_integrations``.

Run from the repository root; ``--check`` fails instead of writing when a file is out of date:

    uv run --directory generation --frozen --with-editable ../integrations/python \\
      python ../playground/scripts/export-demo-samples.py [--platform ios|android|all] [--check]
"""

from __future__ import annotations

import argparse
import asyncio
from dataclasses import dataclass
import json
from pathlib import Path
import subprocess
import sys
from typing import Any, Literal

from littlepress_contracts.contracts import AnswerAction, AnswerCompileRequest, SurfaceArtifact
from littlepress_generation import compile_answer_artifact
from littlepress_integrations import AnswerStream

ROOT = Path(__file__).resolve().parents[2]
ANSWER_SAMPLES = ROOT / "playground/web/src/playground/answer/answerSamples.ts"
REPORT_CATALOGS = {
    "en": ROOT / "playground/web/public/presets/report/catalog.json",
    "zh": ROOT / "playground/web/public/presets/report/catalog.zh.json",
}
#: The command that writes the files again, as a person runs it from the repository root.
COMMAND = (
    "uv run --directory generation --frozen --with-editable ../integrations/python "
    "python ../playground/scripts/export-demo-samples.py"
)


@dataclass(frozen=True)
class Platform:
    """Where one demo app keeps its packaged files."""

    label: str
    resources: Path


#: Every demo app that packages the samples. Both sets of files are the same for every app.
PLATFORMS = {
    "ios": Platform("iOS", ROOT / "ui-foundation/ios/DemoApp/Resources"),
    "android": Platform("Android", ROOT / "ui-foundation/android/demo-app/src/main/assets"),
}
#: The locale the web page sends for each interface language.
LOCALES = {"en": "en-US", "zh": "zh-Hans"}
#: The first presets the web Report page lists (`reportPresetOrder` in presetOrder.ts).
REPORT_IDS = ("field-ops-1", "marketing-profit-conflict")
#: The service writes 6 characters every 40 ms and `AnswerStream` compiles at most every 150 ms,
#: so each compile covers about 24 more characters. The apps replay one event every 150 ms.
CHARACTERS_PER_COMPILE = 24


def encoded(value: Any) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def read_answer_samples() -> list[dict[str, Any]]:
    """The samples exactly as the web page imports them: Node 24 runs the TypeScript file as is."""
    script = (
        "const m = await import(process.argv[1]);"
        "process.stdout.write(JSON.stringify(m.answerSamples));"
    )
    output = subprocess.run(
        ["node", "--no-warnings", "--input-type=module", "-e", script, ANSWER_SAMPLES.as_uri()],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    samples = json.loads(output)
    if not isinstance(samples, list) or not samples:
        raise ValueError("answerSamples.ts exports no samples")
    return samples


class LocalCompiler:
    """The compile Cloud's `/v1/answers/compile` runs, in process. Counts calls to prove pacing."""

    def __init__(self) -> None:
        self.calls = 0

    async def compile(self, request: AnswerCompileRequest) -> SurfaceArtifact:
        self.calls += 1
        return SurfaceArtifact.model_validate(compile_answer_artifact(request))


async def record_answer(
    answer: str, *, surface_id: str, locale: str, format: Literal["markdown", "lp-mdx"] = "markdown",
    actions: list[dict[str, Any]] | None = None, data: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """What the Host sends the app while the answer is written: one snapshot, then updates."""
    events: list[dict[str, Any]] = []
    compiler = LocalCompiler()
    stream = AnswerStream(
        compiler=compiler, surface_id=surface_id, locale=locale, format=format, min_interval=0,
        actions=[AnswerAction.model_validate(action) for action in actions or []] or None, data=data,
    )
    # The same JSON the Playground service puts in its `snapshot` and `update` events.
    stream.on_snapshot(lambda artifact: events.append(
        {"kind": "snapshot", "body": artifact.model_dump(mode="json", exclude_none=True)}))
    stream.on_update(lambda update: events.append(
        {"kind": "update", "body": update.model_dump(mode="json")}))
    steps = 0
    for start in range(0, len(answer), CHARACTERS_PER_COMPILE):
        stream.append(answer[start : start + CHARACTERS_PER_COMPILE])
        steps += 1
        # The compile runs in the stream's own task and never waits, so one turn finishes it.
        await asyncio.sleep(0)
    await stream.finish()
    if compiler.calls != steps + 1:
        raise RuntimeError(f"{surface_id}: expected one compile per step, got {compiler.calls}")
    if not events or events[0]["kind"] != "snapshot":
        raise RuntimeError(f"{surface_id}: the first event is not a snapshot")
    return events


def answer_outputs() -> dict[str, bytes]:
    outputs: dict[str, bytes] = {}
    index: list[dict[str, Any]] = []
    for sample in read_answer_samples():
        identifier = sample["id"]
        index.append({"id": identifier, "title": sample["title"]})
        for language, locale in LOCALES.items():
            surface_id = f"answer.{identifier}.{language}"
            events = asyncio.run(
                record_answer(sample["answer"][language], surface_id=surface_id, locale=locale,
                              format=sample.get("nativeFormat", "markdown"),
                              actions=sample.get("actions"), data=(sample.get("data") or {}).get(language))
            )
            outputs[f"{identifier}.{language}.json"] = encoded({"events": events})
    outputs["index.json"] = encoded({"version": 1, "samples": index})
    return outputs


def shown_report(document: dict[str, Any], label: str) -> dict[str, Any]:
    """The parts of a saved `ReportDocument` the apps show, in its own field names."""
    if document.get("format_version") != "0" or not document.get("sections"):
        raise ValueError(f"{label}: not a report with sections")
    return {
        "format_version": document["format_version"],
        "title": document["title"],
        "question": document["question"],
        "issues": [{"message": issue["message"]} for issue in document.get("issues", [])],
        "sections": document["sections"],
        "body": document["body"],
    }


def report_outputs() -> dict[str, bytes]:
    outputs: dict[str, bytes] = {}
    titles: dict[str, dict[str, str]] = {identifier: {} for identifier in REPORT_IDS}
    for language, path in REPORT_CATALOGS.items():
        catalog = json.loads(path.read_text(encoding="utf-8"))
        if catalog.get("version") != 1:
            raise ValueError(f"{path.name}: unsupported catalog version")
        scenarios = {scenario["id"]: scenario for scenario in catalog["scenarios"]}
        entries = {entry["scenarioId"]: entry for entry in catalog["entries"]}
        for identifier in REPORT_IDS:
            document = entries[identifier]["result"]["document"]
            titles[identifier][language] = scenarios[identifier]["title"]
            outputs[f"{identifier}.{language}.json"] = encoded(
                shown_report(document, f"{path.name} ({identifier})")
            )
    outputs["index.json"] = encoded({
        "version": 1,
        "reports": [{"id": identifier, "title": titles[identifier]} for identifier in REPORT_IDS],
    })
    return outputs


def write(target: Path, outputs: dict[str, bytes], *, check: bool) -> list[str]:
    """Writes `outputs` into `target`, or with `check` returns what differs from them."""
    if check:
        stale = [
            str((target / name).relative_to(ROOT)) for name, payload in outputs.items()
            if not (target / name).is_file() or (target / name).read_bytes() != payload
        ]
        extra = sorted(path.name for path in target.glob("*.json") if path.name not in outputs)
        return stale + [f"{(target / name).relative_to(ROOT)} (not generated)" for name in extra]
    target.mkdir(parents=True, exist_ok=True)
    for path in target.glob("*.json"):
        if path.name not in outputs:
            path.unlink()
    for name, payload in outputs.items():
        temporary = (target / name).with_suffix(".tmp")
        temporary.write_bytes(payload)
        temporary.replace(target / name)
    return []


def main() -> int:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument(
        "--platform",
        choices=[*PLATFORMS, "all"],
        default="all",
        help="the demo app to write (default: all of them)",
    )
    parser.add_argument("--check", action="store_true", help="fail when a file is out of date")
    args = parser.parse_args()
    chosen = list(PLATFORMS.values()) if args.platform == "all" else [PLATFORMS[args.platform]]
    answers = answer_outputs()
    reports = report_outputs()
    problems: list[str] = []
    for platform in chosen:
        problems += write(platform.resources / "answers", answers, check=args.check)
        problems += write(platform.resources / "reports", reports, check=args.check)
    if problems:
        command = COMMAND if args.platform == "all" else f"{COMMAND} --platform {args.platform}"
        print("These files are out of date:", *problems, sep="\n  ", file=sys.stderr)
        print(f"Write them again from the repository root:\n  {command}", file=sys.stderr)
        return 1
    verb = "Checked" if args.check else "Exported"
    print(f"{verb} {len(answers) - 1} answer recordings and {len(reports) - 1} report documents"
          f" for {' and '.join(platform.label for platform in chosen)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
