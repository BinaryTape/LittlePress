"""Check or extend the Chat Widget preset catalog through the public ``/v1`` API.

New entries use the formal Python SDK: ``--deterministic`` selects ``engine=offline`` and
``--generate`` selects the configured live model. Both need a running API and a server
credential. A live run also needs ``--yes-spend``.
"""

from __future__ import annotations

import argparse
import asyncio
from collections.abc import AsyncIterator, Callable
from datetime import UTC, datetime
import hashlib
import json
import os
from pathlib import Path
import time
from typing import Any
from uuid import uuid4

from littlepress_foundation.catalog import LITTLEPRESS_CATALOG_ID, LITTLEPRESS_CATALOG_VERSION
from littlepress_foundation.contracts import GenerateRequest, GenerationEvent, SurfaceArtifact
from littlepress_integrations import CloudGenerator


ROOT = Path(__file__).resolve().parents[3]
CATALOG = ROOT / "playground/web/public/presets/chat-widget/catalog.json"
CATALOG_VERSION = 1
OFFLINE_PROVIDER = "deterministic"
EMPTY_PAYLOAD_SCHEMA = {"type": "object", "properties": {}, "additionalProperties": False}


class PresetError(ValueError):
    """The catalog or a public generation result is unusable."""


def encoded(value: Any) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def canonical(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def sha256_of(value: Any) -> str:
    return hashlib.sha256(canonical(value).encode()).hexdigest()


def read_catalog(path: Path = CATALOG) -> dict[str, Any]:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise PresetError(f"Cannot read preset catalog {path}: {error}") from error
    if not isinstance(payload, dict) or payload.get("version") != CATALOG_VERSION:
        raise PresetError("Unsupported Chat Widget preset catalog version")
    return payload


def _public_action(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise PresetError("A scenario action must be an object")
    payload_schema = value.get("payload_schema")
    return {
        "name": value.get("name"),
        "label": value.get("label"),
        "risk": value.get("risk"),
        "loading_behavior": value.get("loading_behavior", "component"),
        "invokes_model": value.get("invokes_model", False),
        "payload_schema": payload_schema if isinstance(payload_schema, dict) else EMPTY_PAYLOAD_SCHEMA,
        "payload_bindings": value.get("payload_bindings", {}),
    }


def public_request(
    scenario: dict[str, Any],
    *,
    model_id: str | None = None,
    footprint: str | None = None,
) -> GenerateRequest:
    """Translate a catalog scenario to the formal partner request."""

    source = scenario.get("request")
    if not isinstance(source, dict):
        raise PresetError(f"{scenario.get('id', '<unknown>')}: scenario request is missing")
    payload = {
        "contract_version": "1.0",
        "request_id": f"preset-{scenario['id']}-{uuid4().hex}",
        "model": model_id,
        "question": source.get("question"),
        "answer": source.get("answer"),
        "data": source.get("data"),
        "instructions": source.get("instructions"),
        "actions": {
            "allowed": [_public_action(action) for action in source.get("allowed_actions", [])],
            "required": source.get("required_actions", []),
        },
        "locale": source.get("locale", "en"),
        "footprint": footprint or source.get("footprint", "medium"),
        "state": source.get("state", "success"),
        "chrome": source.get(
            "chrome",
            {"frame": "card", "section_dividers": "subtle", "item_dividers": "inset"},
        ),
        "render_target": {
            "protocol": "a2ui",
            "protocol_version": "1.0",
            "catalog": {"id": LITTLEPRESS_CATALOG_ID, "version": LITTLEPRESS_CATALOG_VERSION},
            "capabilities": source.get("render_capabilities", []),
        },
    }
    try:
        return GenerateRequest.model_validate(payload)
    except ValueError as error:
        raise PresetError(f"{scenario['id']}: scenario cannot become a public request: {error}") from error


async def public_artifact(
    scenario: dict[str, Any],
    generate: Callable[[GenerateRequest], AsyncIterator[GenerationEvent]],
    *,
    model_id: str | None = None,
    footprint: str | None = None,
) -> SurfaceArtifact:
    """Run one formal request and return its terminal artifact."""

    request = public_request(scenario, model_id=model_id, footprint=footprint)
    try:
        async for event in generate(request):
            if event.event == "failed":
                assert event.error is not None
                raise PresetError(
                    f"{scenario['id']}: public Widget generation failed ({event.error.code})"
                )
            if event.event == "cancelled":
                raise PresetError(f"{scenario['id']}: public Widget generation was cancelled")
            if event.event == "completed":
                assert event.artifact is not None
                return event.artifact
    except PresetError:
        raise
    except Exception as error:
        raise PresetError(
            f"{scenario['id']}: public Widget generation failed ({type(error).__name__})"
        ) from error
    raise PresetError(f"{scenario['id']}: public Widget stream ended without a final artifact")


def public_entry(
    scenario: dict[str, Any],
    artifact: SurfaceArtifact,
    *,
    provider_id: str,
    model_id: str | None,
    observed_ms: int,
) -> dict[str, Any]:
    """Build a future preset entry without inventing retired debug fields."""

    request = scenario["request"]
    artifact_payload = artifact.model_dump(mode="json", exclude_none=True)
    fingerprint = sha256_of(
        {"scenario": scenario, "provider": provider_id, "model": model_id, "artifact": artifact_payload}
    )
    return {
        "id": f"baked-{scenario['id']}-{fingerprint[:12]}",
        "scenarioId": scenario["id"],
        "title": scenario["title"],
        "userMessage": scenario["prompt"],
        "createdAt": datetime.now(UTC).isoformat(),
        "providerId": provider_id,
        "model": model_id,
        "footprint": request.get("footprint", "medium"),
        "styleRef": request.get("style_ref", "neutral"),
        "presentation": request,
        "artifact": artifact_payload,
        "timing": {"observedTotalMs": observed_ms},
    }


def _public_entry_problem(entry: dict[str, Any]) -> str | None:
    if "result" in entry or "simulation" in entry:
        return "preset entry must use artifact instead of legacy result/simulation fields"
    try:
        SurfaceArtifact.model_validate(entry.get("artifact"))
    except ValueError as error:
        return f"public entry has an invalid SurfaceArtifact: {error}"
    return None


def check_payload(catalog: dict[str, Any]) -> list[str]:
    """Check fields the preset page and this baker need."""

    problems: list[str] = []
    if catalog.get("version") != CATALOG_VERSION:
        problems.append("the header needs version 1")
    for field in ("providerId", "model", "generatedAt"):
        if not isinstance(catalog.get(field), str):
            problems.append(f"the header needs a string {field}")
    scenarios = catalog.get("scenarios")
    entries = catalog.get("entries")
    if not isinstance(scenarios, list) or not isinstance(entries, list):
        return [*problems, "scenarios and entries must be arrays"]
    scenario_ids: list[str] = []
    for scenario in scenarios:
        if not isinstance(scenario, dict) or not isinstance(scenario.get("id"), str):
            problems.append("a scenario has no text id")
            continue
        identifier = scenario["id"]
        scenario_ids.append(identifier)
        try:
            public_request(scenario)
        except PresetError as error:
            problems.append(str(error))
    if len(scenario_ids) != len(set(scenario_ids)):
        problems.append("scenario ids repeat")
    seen: set[str] = set()
    known = set(scenario_ids)
    for entry in entries:
        if not isinstance(entry, dict):
            problems.append("a preset entry is not an object")
            continue
        identifier = entry.get("scenarioId")
        if not isinstance(identifier, str) or identifier not in known or identifier in seen:
            problems.append(f"entry {identifier!r}: unknown or repeated scenario")
            continue
        seen.add(identifier)
        problem = _public_entry_problem(entry)
        if problem:
            problems.append(f"{identifier}: {problem}")
    missing = known - seen
    if missing:
        problems.append(f"scenarios without a saved result: {', '.join(sorted(missing))}")
    return problems


def check(path: Path = CATALOG) -> list[str]:
    if not path.is_file():
        return [f"{path} does not exist"]
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        return [f"{path} is not JSON: {error}"]
    return check_payload(payload)


async def bake(
    *,
    catalog_path: Path,
    base_url: str,
    api_token: str | None,
    offline: bool,
    model_id: str | None,
    only: set[str] | None,
    replace: bool,
    generate: Callable[[GenerateRequest], AsyncIterator[GenerationEvent]] | None = None,
) -> list[str]:
    before = read_catalog(catalog_path)
    scenarios = {scenario["id"]: scenario for scenario in before["scenarios"]}
    entries = {entry["scenarioId"]: entry for entry in before["entries"]}
    targets = only if only is not None else {identifier for identifier in scenarios if identifier not in entries}
    unknown = targets - set(scenarios)
    if unknown:
        raise PresetError(f"Unknown scenarios: {', '.join(sorted(unknown))}")
    occupied = targets & set(entries)
    if occupied and not replace:
        raise PresetError(
            f"Saved presets already exist for {', '.join(sorted(occupied))}; pass --replace to change them"
        )
    if targets and generate is None:
        if not api_token:
            raise PresetError("The public Widget API credential is missing.")
        generate = CloudGenerator(
            base_url=base_url,
            api_token=api_token,
            engine="offline" if offline else None,
        ).generate
    changed: set[str] = set()
    for identifier in sorted(targets):
        started = time.monotonic()
        assert generate is not None
        artifact = await public_artifact(scenarios[identifier], generate, model_id=model_id)
        entries[identifier] = public_entry(
            scenarios[identifier],
            artifact,
            provider_id=OFFLINE_PROVIDER if offline else "public_api",
            model_id=model_id,
            observed_ms=round((time.monotonic() - started) * 1000),
        )
        changed.add(identifier)
        print(f"generated {identifier} through /v1", flush=True)

    payload = {**before, "generatedAt": datetime.now(UTC).isoformat()}
    payload["entries"] = [
        entries[scenario["id"]]
        for scenario in before["scenarios"]
        if scenario["id"] in entries
    ]
    problems = check_payload(payload)
    if problems:
        raise PresetError("The new catalog is invalid:\n" + "\n".join(problems))
    for entry in before["entries"]:
        identifier = entry["scenarioId"]
        if identifier not in changed and canonical(entries[identifier]) != canonical(entry):
            raise PresetError(f"{identifier}: an entry outside this run changed")
    if changed:
        temporary = catalog_path.with_suffix(".tmp")
        temporary.write_bytes(encoded(payload))
        temporary.replace(catalog_path)
    return sorted(changed)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--check", action="store_true")
    modes.add_argument("--deterministic", action="store_true")
    modes.add_argument("--generate", action="store_true")
    parser.add_argument("--catalog", type=Path, default=CATALOG)
    parser.add_argument("--base-url", default="http://127.0.0.1:8000")
    parser.add_argument("--api-token-env", default="LITTLEPRESS_API_KEY")
    parser.add_argument("--model-id")
    parser.add_argument("--only", help="Comma-separated scenario ids")
    parser.add_argument("--replace", action="store_true")
    parser.add_argument("--yes-spend", action="store_true")
    args = parser.parse_args(argv)
    if args.generate and not args.yes_spend:
        parser.error("--generate makes paid model calls; it needs --yes-spend and current authorization")
    if args.generate and not args.model_id:
        parser.error("--generate needs --model-id")
    if args.deterministic and args.model_id:
        parser.error("--model-id cannot be supplied with the offline engine")
    if args.check:
        problems = check(args.catalog)
        if problems:
            print("The Chat Widget preset catalog is invalid:\n" + "\n".join(problems))
            return 1
        print(f"Checked {args.catalog}")
        return 0
    only = {item.strip() for item in args.only.split(",") if item.strip()} if args.only else None
    try:
        changed = asyncio.run(
            bake(
                catalog_path=args.catalog,
                base_url=args.base_url,
                api_token=os.environ.get(args.api_token_env),
                offline=args.deterministic,
                model_id=args.model_id,
                only=only,
                replace=args.replace,
            )
        )
    except PresetError as error:
        print(error)
        return 1
    print(f"Saved {args.catalog} ({len(changed)} changed: {', '.join(changed) or 'none'})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
