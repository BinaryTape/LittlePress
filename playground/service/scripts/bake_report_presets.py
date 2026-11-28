"""Check or extend the Report preset catalog through the public ``/v1`` API.

The checked-in catalog keeps historical model, offline, and hand-authored results. They
remain readable, but this script no longer imports Generation Core to compile saved text
or rebuild hand-authored samples. ``--deterministic`` uses the formal Python SDK with
``engine=offline``. ``--generate`` uses the same SDK with a selected live model and needs
``--yes-spend``.
"""

from __future__ import annotations

import argparse
import asyncio
from collections.abc import Awaitable, Callable, Iterable
from datetime import UTC, datetime
import hashlib
import json
import os
from pathlib import Path
import time
from typing import Any
from uuid import uuid4

from littlepress_foundation.contracts import SurfaceArtifact
from littlepress_integrations import (
    CloudReportClient,
    ReportFailed,
    ReportGenerationRequest,
    ReportOutcome,
    ReportReady,
)


SERVICE_ROOT = Path(__file__).resolve().parents[1]
CATALOG = SERVICE_ROOT.parent / "web/public/presets/report/catalog.json"
CATALOG_VERSION = 1
OFFLINE_PROVIDER = "deterministic"
DEFAULT_PROVIDER = "gemini"
DEFAULT_MODEL = "gemini-3.8-flash"
GROUPS = ("reference", "portfolio", "engineering", "fpa", "permits", "field-ops")
ANSWER_KEY_FIELDS = frozenset(
    {"mainFinding", "mustNotSay", "expectedSections", "checks", "key_values", "traps", "score"}
)
PROVENANCE = {"model": "model", "offline_compile": "offline", "hand_authored": "hand_authored"}


class PresetError(ValueError):
    """The catalog, an input, or a public result is unusable."""


def encoded(value: Any) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def canonical(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def sha256_of(value: Any) -> str:
    return hashlib.sha256(canonical(value).encode()).hexdigest()


def empty_catalog() -> dict[str, Any]:
    return {
        "version": CATALOG_VERSION,
        "providerId": DEFAULT_PROVIDER,
        "model": DEFAULT_MODEL,
        "mock": True,
        "generatedAt": "",
        "scenarios": [],
        "entries": [],
    }


def read_catalog(path: Path) -> dict[str, Any]:
    if not path.is_file():
        return empty_catalog()
    try:
        catalog = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        raise PresetError(f"{path} is not JSON: {error}") from error
    if not isinstance(catalog, dict) or catalog.get("version") != CATALOG_VERSION:
        raise PresetError(f"{path}: unsupported preset catalog version")
    return catalog


def answer_key_fields(value: Any, path: str = "$") -> list[str]:
    found: list[str] = []
    if isinstance(value, dict):
        for key, item in value.items():
            if key in ANSWER_KEY_FIELDS:
                found.append(f"{path}.{key}")
            found.extend(answer_key_fields(item, f"{path}.{key}"))
    elif isinstance(value, list):
        for index, item in enumerate(value):
            found.extend(answer_key_fields(item, f"{path}[{index}]"))
    return found


def public_request(
    identifier: str,
    request: dict[str, Any],
    *,
    model_id: str | None = None,
) -> ReportGenerationRequest:
    payload = {
        "contract_version": "1.0",
        "request_id": f"preset-{identifier}-{uuid4().hex}",
        "model": model_id,
        "question": request.get("question"),
        "locale": request.get("locale"),
        "answer": request.get("answer"),
        "data": request.get("data"),
        "instructions": request.get("instructions"),
        "sources": request.get("sources", []),
    }
    try:
        return ReportGenerationRequest.model_validate(payload)
    except ValueError as error:
        raise PresetError(f"{identifier}: the input is not a valid public Report request: {error}") from error


def checked_request(identifier: str, request: Any) -> dict[str, Any]:
    if not isinstance(request, dict):
        raise PresetError(f"{identifier}: the input must be an object")
    public_request(identifier, request)
    if not any(isinstance(source, dict) and source.get("mock") is True for source in request.get("sources", [])):
        raise PresetError(f"{identifier}: the input names no mock source; presets hold mock data only")
    return request


def _checked_document(identifier: str, value: Any) -> dict[str, Any]:
    """Validate only the fields the preset display reads, plus its public body artifact."""

    if not isinstance(value, dict):
        raise PresetError(f"{identifier}: report document must be an object")
    for field in ("report_id", "title", "question"):
        if not isinstance(value.get(field), str) or not value[field]:
            raise PresetError(f"{identifier}: report document needs text {field}")
    for field in ("sources", "issues", "sections"):
        if not isinstance(value.get(field), list):
            raise PresetError(f"{identifier}: report document needs an array {field}")
    provenance = value.get("provenance")
    if not isinstance(provenance, dict) or provenance.get("method") not in PROVENANCE:
        raise PresetError(f"{identifier}: report document has unknown provenance")
    try:
        artifact = SurfaceArtifact.model_validate(value.get("body"))
    except ValueError as error:
        raise PresetError(f"{identifier}: report body is not a valid SurfaceArtifact: {error}") from error
    create = artifact.messages[0].get("createSurface", {})
    components = create.get("components", []) if isinstance(create, dict) else []
    component_ids = {
        component.get("id")
        for component in components
        if isinstance(component, dict) and isinstance(component.get("id"), str)
    }
    for section in value["sections"]:
        target = section.get("target") if isinstance(section, dict) else None
        if not isinstance(target, dict) or target.get("surface_id") != artifact.surface_id:
            raise PresetError(f"{identifier}: a report section targets another surface")
        if target.get("component_id") not in component_ids:
            raise PresetError(f"{identifier}: a report section targets a missing component")
    return value


def checked_result(identifier: str, result: Any) -> dict[str, Any]:
    """Accept a historical saved result or the formal API result saved by this script."""

    if not isinstance(result, dict):
        raise PresetError(f"{identifier}: result must be an object")
    document = _checked_document(identifier, result.get("document"))
    if not isinstance(result.get("answer"), str) or not result["answer"].strip():
        raise PresetError(f"{identifier}: result needs a non-empty answer")
    if set(result) == {"document", "answer", "request_id", "run_id"}:
        if not all(isinstance(result[field], str) and result[field] for field in ("request_id", "run_id")):
            raise PresetError(f"{identifier}: public request_id and run_id need text")
        if document["provenance"]["method"] == "hand_authored":
            raise PresetError(f"{identifier}: a public generation cannot be hand-authored")
        return result
    if "run" not in result:
        raise PresetError(f"{identifier}: result needs public ids or a historical run record")
    run = result["run"]
    if run is None:
        if document["provenance"]["method"] != "hand_authored":
            raise PresetError(f"{identifier}: only a hand-authored result may have no run record")
        return result
    if not isinstance(run, dict) or run.get("method") not in ("model", "offline_compile"):
        raise PresetError(f"{identifier}: historical run record is invalid")
    if PROVENANCE[run["method"]] != PROVENANCE[document["provenance"]["method"]]:
        raise PresetError(f"{identifier}: run and document provenance disagree")
    return result


def entry_for(
    scenario: dict[str, Any],
    result: dict[str, Any],
    *,
    created_at: str,
    benchmark_run: str | None = None,
    observed_ms: int | None = None,
) -> dict[str, Any]:
    identifier = scenario["id"]
    checked_result(identifier, result)
    document = result["document"]
    run = result.get("run") if isinstance(result.get("run"), dict) else None
    public_run_id = result.get("run_id")
    provenance = PROVENANCE[document["provenance"]["method"]]
    model_run = document["provenance"].get("model_run")
    provider = (
        run.get("provider")
        if run
        else model_run.get("provider")
        if isinstance(model_run, dict)
        else OFFLINE_PROVIDER
        if provenance == "offline"
        else None
    )
    model = (
        run.get("model")
        if run and provenance == "model"
        else model_run.get("model")
        if isinstance(model_run, dict)
        else None
    )
    prompt_version = (
        run.get("prompt_version")
        if run and provenance == "model"
        else model_run.get("prompt_version")
        if isinstance(model_run, dict)
        else None
    )
    entry: dict[str, Any] = {
        "id": "",
        "scenarioId": identifier,
        "title": document["title"],
        "createdAt": created_at,
        "provenance": provenance,
        "providerId": provider,
        "model": model,
        "promptVersion": prompt_version,
        "promptSha256": run.get("prompt_sha256") if run and provenance == "model" else None,
        "benchmarkRun": benchmark_run,
        "requestSha256": sha256_of(scenario["request"]),
        "costUsd": run.get("cost_usd") if run else None,
        "timing": {
            "totalMs": run.get("timings_ms", {}).get("total") if run else None,
            "observedTotalMs": observed_ms,
        },
        "result": result,
    }
    fingerprint = sha256_of(
        {
            "request": entry["requestSha256"],
            "provenance": provenance,
            "model": entry["model"],
            "prompt": entry["promptSha256"],
            "run": run.get("run_id") if run else public_run_id or document["report_id"],
        }
    )
    entry["id"] = f"baked-{identifier}-{fingerprint[:12]}"
    return entry


def ordered(scenarios: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    items = list(scenarios)
    position = {scenario["id"]: index for index, scenario in enumerate(items)}
    return sorted(
        items,
        key=lambda item: (
            GROUPS.index(item["group"]),
            item["origin"] != "hand_authored",
            position[item["id"]],
        ),
    )


def guard_replace(identifier: str, entries: dict[str, dict[str, Any]], replace: bool) -> None:
    existing = entries.get(identifier)
    if existing is not None and existing["provenance"] != "hand_authored" and not replace:
        raise PresetError(
            f"{identifier}: already has a saved {existing['provenance']} result; pass --replace to change it"
        )


def save(
    path: Path,
    before: dict[str, Any],
    scenarios: dict[str, dict[str, Any]],
    entries: dict[str, dict[str, Any]],
    changed: set[str],
) -> None:
    old_entries = {entry["scenarioId"]: entry for entry in before["entries"]}
    old_scenarios = {scenario["id"]: scenario for scenario in before["scenarios"]}
    for identifier, entry in entries.items():
        if identifier in changed:
            continue
        if canonical(entry) != canonical(old_entries.get(identifier)) or canonical(
            scenarios[identifier]
        ) != canonical(old_scenarios.get(identifier)):
            raise PresetError(f"{identifier}: an entry outside this run changed")
    order = ordered(scenarios.values())
    payload = {
        "version": CATALOG_VERSION,
        "providerId": before.get("providerId") or DEFAULT_PROVIDER,
        "model": before.get("model") or DEFAULT_MODEL,
        "mock": True,
        "generatedAt": datetime.now(UTC).isoformat(),
        "scenarios": order,
        "entries": [entries[item["id"]] for item in order if item["id"] in entries],
    }
    problems = check_payload(payload)
    if problems:
        raise PresetError("The new catalog is invalid:\n" + "\n".join(problems))
    temporary = path.with_suffix(".tmp")
    temporary.write_bytes(encoded(payload))
    temporary.replace(path)


def public_result(
    identifier: str,
    request: dict[str, Any],
    generate: Callable[[ReportGenerationRequest], Awaitable[ReportOutcome]],
    *,
    model_id: str | None = None,
) -> dict[str, Any]:
    formal = public_request(identifier, request, model_id=model_id)

    async def wait_for_outcome() -> ReportOutcome:
        return await generate(formal)

    try:
        outcome = asyncio.run(wait_for_outcome())
    except Exception as error:
        raise PresetError(
            f"{identifier}: the public Report generation failed ({type(error).__name__})"
        ) from error
    if isinstance(outcome, ReportFailed):
        code = outcome.error.code if outcome.error is not None else "cancelled"
        raise PresetError(f"{identifier}: public Report generation ended without a report ({code})")
    if not isinstance(outcome, ReportReady):
        raise PresetError(f"{identifier}: public Report generation returned no final report")
    return checked_result(
        identifier,
        {
            "document": outcome.report,
            "answer": outcome.answer,
            "request_id": outcome.request_id,
            "run_id": outcome.run_id,
        },
    )


def bake(
    api: str,
    api_token: str | None,
    *,
    offline: bool,
    model_id: str | None,
    catalog_path: Path = CATALOG,
    only: set[str] | None = None,
    replace: bool = False,
    generate: Callable[[ReportGenerationRequest], Awaitable[ReportOutcome]] | None = None,
) -> list[str]:
    before = read_catalog(catalog_path)
    scenarios = {scenario["id"]: scenario for scenario in before["scenarios"]}
    entries = {entry["scenarioId"]: entry for entry in before["entries"]}
    targets = only if only is not None else {identifier for identifier in scenarios if identifier not in entries}
    unknown = targets - set(scenarios)
    if unknown:
        raise PresetError(f"Unknown presets: {', '.join(sorted(unknown))}")
    for identifier in targets:
        guard_replace(identifier, entries, replace)
        if scenarios[identifier]["origin"] == "hand_authored":
            raise PresetError(f"{identifier}: the hand-authored saved preset is not generated")
    if targets and generate is None:
        if not api_token:
            raise PresetError("The public Report API credential is missing.")
        generate = CloudReportClient(
            base_url=api,
            api_token=api_token,
            engine="offline" if offline else None,
        ).generate
    for identifier in sorted(targets):
        started = time.monotonic()
        assert generate is not None
        result = public_result(
            identifier,
            scenarios[identifier]["request"],
            generate,
            model_id=model_id,
        )
        entries[identifier] = entry_for(
            scenarios[identifier],
            result,
            created_at=datetime.now(UTC).isoformat(),
            observed_ms=round((time.monotonic() - started) * 1000),
        )
        print(f"generated {identifier} through /v1", flush=True)
    if targets:
        save(catalog_path, before, scenarios, entries, set(targets))
    return sorted(targets)


def check_payload(catalog: dict[str, Any]) -> list[str]:
    problems: list[str] = []
    if catalog.get("version") != CATALOG_VERSION or catalog.get("mock") is not True:
        problems.append("the header needs version 1 and mock: true")
    for field in ("providerId", "model", "generatedAt"):
        if not isinstance(catalog.get(field), str):
            problems.append(f"the header needs a string {field}")
    problems += [f"answer-key field at {path}" for path in answer_key_fields(catalog)]
    scenarios = catalog.get("scenarios")
    entries = catalog.get("entries")
    if not isinstance(scenarios, list) or not isinstance(entries, list):
        return [*problems, "scenarios and entries must be arrays"]
    ids = [scenario.get("id") for scenario in scenarios if isinstance(scenario, dict)]
    if len(ids) != len(set(ids)):
        problems.append("preset ids repeat")
    by_id = {scenario["id"]: scenario for scenario in scenarios if isinstance(scenario, dict) and "id" in scenario}
    for identifier, scenario in by_id.items():
        if scenario.get("group") not in GROUPS or scenario.get("origin") not in ("benchmark", "hand_authored"):
            problems.append(f"{identifier}: unknown group or origin")
        try:
            checked_request(identifier, scenario.get("request"))
        except PresetError as error:
            problems.append(str(error))
            continue
        if scenario.get("question") != scenario["request"]["question"]:
            problems.append(f"{identifier}: listed question differs from the input")
    try:
        if ordered(scenarios) != scenarios:
            problems.append("presets are not in page order")
    except (KeyError, ValueError):
        problems.append("presets cannot be ordered")
    seen: set[str] = set()
    for entry in entries:
        identifier = entry.get("scenarioId") if isinstance(entry, dict) else None
        if identifier not in by_id or identifier in seen:
            problems.append(f"entry {identifier!r}: unknown or repeated preset")
            continue
        seen.add(identifier)
        scenario = by_id[identifier]
        try:
            result = checked_result(identifier, entry.get("result"))
            expected = entry_for(
                scenario,
                result,
                created_at=entry["createdAt"],
                benchmark_run=entry.get("benchmarkRun"),
                observed_ms=entry["timing"].get("observedTotalMs"),
            )
        except (PresetError, KeyError, TypeError, AttributeError) as error:
            problems.append(f"{identifier}: {error}")
            continue
        if canonical(expected) != canonical(entry):
            problems.append(f"{identifier}: entry provenance fields do not match its result")
        if (scenario["origin"] == "hand_authored") != (entry["provenance"] == "hand_authored"):
            problems.append(f"{identifier}: only hand-authored presets hold hand-authored results")
    missing = set(by_id) - seen
    if missing:
        problems.append(f"presets without a saved result: {', '.join(sorted(missing))}")
    return problems


def check(catalog_path: Path = CATALOG) -> list[str]:
    if not catalog_path.is_file():
        return [f"{catalog_path} does not exist"]
    try:
        catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        return [f"{catalog_path} is not JSON: {error}"]
    return check_payload(catalog)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--check", action="store_true")
    modes.add_argument("--deterministic", action="store_true")
    modes.add_argument("--generate", action="store_true")
    modes.add_argument("--samples", action="store_true", help=argparse.SUPPRESS)
    modes.add_argument("--recompile", action="store_true", help=argparse.SUPPRESS)
    modes.add_argument("--from-benchmark", type=Path, help=argparse.SUPPRESS)
    parser.add_argument("--catalog", type=Path, default=CATALOG)
    parser.add_argument("--api", default="http://127.0.0.1:8000")
    parser.add_argument("--api-token-env", default="LITTLEPRESS_API_KEY")
    parser.add_argument("--model-id")
    parser.add_argument("--only", help="Comma-separated preset ids")
    parser.add_argument("--replace", action="store_true")
    parser.add_argument("--yes-spend", action="store_true")
    args = parser.parse_args(argv)
    if args.samples or args.recompile:
        retired = "--samples" if args.samples else "--recompile"
        parser.error(
            f"{retired} is retired; keep existing saved presets or generate through the public /v1 API"
        )
    if args.from_benchmark is not None:
        parser.error("--from-benchmark moved to the public /v1 benchmark workflow")
    if args.generate and not args.yes_spend:
        parser.error("--generate makes paid model calls; it needs --yes-spend and current authorization")
    if args.generate and not args.model_id:
        parser.error("--generate needs --model-id")
    if args.deterministic and args.model_id:
        parser.error("--model-id cannot be supplied with the offline engine")
    if args.check:
        problems = check(args.catalog)
        if problems:
            print("The Report preset catalog is invalid:\n" + "\n".join(problems))
            return 1
        print(f"Checked {args.catalog}")
        return 0
    only = {item.strip() for item in args.only.split(",") if item.strip()} if args.only else None
    try:
        changed = bake(
            args.api,
            os.environ.get(args.api_token_env),
            offline=args.deterministic,
            model_id=args.model_id,
            catalog_path=args.catalog,
            only=only,
            replace=args.replace,
        )
    except PresetError as error:
        print(error)
        return 1
    print(f"Saved {args.catalog} ({len(changed)} changed: {', '.join(changed) or 'none'})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
