from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shutil
import subprocess


SCRIPT = Path(__file__).parents[1] / "bundle" / "littlepress"
COMPOSE_FILE = SCRIPT.with_name("docker-compose.yml")
INSTANCE_TEMPLATE = SCRIPT.parent / "templates" / "instance.env"
SECRET_NAMES = ("LITTLEPRESS_TOKEN", "LITTLEPRESS_MODEL_API_KEY")


def package(tmp_path: Path) -> tuple[Path, Path, dict[str, str]]:
    root = tmp_path / "package"
    root.mkdir()
    shutil.copy2(SCRIPT, root / "littlepress")
    (root / "docker-compose.yml").write_text("services: {}\n", encoding="utf-8")
    (root / "images.env").write_text(
        "LP_API_IMAGE=littlepress-api:test\n",
        encoding="utf-8",
    )
    config = root / "config"
    config.mkdir()
    (config / "instance.env").write_text(
        "LP_API_PORT=18080\n",
        encoding="utf-8",
    )
    secrets = root / "secrets"
    secrets.mkdir()
    for name in SECRET_NAMES:
        (secrets / name).write_text("value\n" if "API_KEY" not in name else "", encoding="utf-8")

    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    log = tmp_path / "docker.log"
    docker = bin_dir / "docker"
    docker.write_text(
        """#!/usr/bin/env bash
set -eu
printf '%s\\n' "$*" >> "$DOCKER_LOG"
if [[ "$1" == "info" ]]; then exit 0; fi
if [[ "$1 $2" == "compose version" ]]; then exit 0; fi
if [[ "$1" == "compose" ]]; then
  case "$*" in
    *"ps --quiet api") printf '%s\\n' api-container ;;
  esac
  exit 0
fi
if [[ "$1" == "inspect" ]]; then printf '%s\\n' healthy; exit 0; fi
exit 0
""",
        encoding="utf-8",
    )
    docker.chmod(0o755)
    env = dict(os.environ)
    env["PATH"] = f"{bin_dir}:{env['PATH']}"
    env["DOCKER_LOG"] = str(log)
    return root, log, env


def run_start(root: Path, env: dict[str, str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", str(root / "littlepress"), "start"],
        cwd=root,
        env=env,
        text=True,
        capture_output=True,
        check=False,
    )


def duration_seconds(value: str) -> float:
    parts = re.findall(r"([0-9]+(?:\.[0-9]+)?)([hms])", value)
    assert parts and "".join(number + unit for number, unit in parts) == value
    units = {"h": 3600, "m": 60, "s": 1}
    return sum(float(number) * units[unit] for number, unit in parts)


def test_api_stop_grace_period_exceeds_application_shutdown_budget(
    tmp_path: Path,
) -> None:
    root = tmp_path / "compose"
    root.mkdir()
    shutil.copy2(COMPOSE_FILE, root / "docker-compose.yml")
    config = root / "config"
    config.mkdir()
    shutil.copy2(INSTANCE_TEMPLATE, config / "instance.env")
    env = dict(os.environ)
    env.update(LP_API_IMAGE="littlepress-api:test")

    result = subprocess.run(
        ["docker", "compose", "config", "--format", "json"],
        cwd=root,
        env=env,
        text=True,
        capture_output=True,
        check=False,
    )

    assert result.returncode == 0, result.stderr
    api = json.loads(result.stdout)["services"]["api"]
    assert duration_seconds(api["stop_grace_period"]) > float(
        api["environment"]["LITTLEPRESS_CLOUD_SHUTDOWN_GRACE_SECONDS"]
    )


def test_start_refuses_a_missing_token_before_compose(tmp_path: Path) -> None:
    root, log, env = package(tmp_path)
    (root / "secrets" / "LITTLEPRESS_TOKEN").unlink()

    result = run_start(root, env)

    assert result.returncode == 2
    assert "Run './littlepress recover token'" in result.stderr
    assert "bind source path" not in result.stderr
    assert " up " not in log.read_text(encoding="utf-8")


def test_start_recreates_api_to_apply_current_config_and_secrets(tmp_path: Path) -> None:
    root, log, env = package(tmp_path)

    result = run_start(root, env)

    assert result.returncode == 0, result.stderr
    commands = log.read_text(encoding="utf-8")
    assert "up --detach --pull never --force-recreate api" in commands
    assert "postgres" not in commands
    assert "LittlePress is ready at http://127.0.0.1:18080." in result.stdout


def test_the_compose_file_runs_only_the_api_and_gives_it_the_token(tmp_path: Path) -> None:
    root = tmp_path / "compose"
    root.mkdir()
    shutil.copy2(COMPOSE_FILE, root / "docker-compose.yml")
    config = root / "config"
    config.mkdir()
    shutil.copy2(INSTANCE_TEMPLATE, config / "instance.env")
    env = dict(os.environ)
    env.update(LP_API_IMAGE="littlepress-api:test")
    result = subprocess.run(
        ["docker", "compose", "config", "--format", "json"],
        cwd=root, env=env, text=True, capture_output=True, check=False,
    )
    assert result.returncode == 0, result.stderr
    rendered = json.loads(result.stdout)
    assert set(rendered["services"]) == {"api"}
    api = rendered["services"]["api"]
    assert {item["source"] for item in api["secrets"]} == set(SECRET_NAMES)
    assert api["environment"]["LITTLEPRESS_SECRETS_DIR"] == "/run/secrets"
    assert [port["host_ip"] for port in api["ports"]] == ["127.0.0.1"]
    assert "volumes" not in rendered or not rendered["volumes"]
    assert "database" not in COMPOSE_FILE.read_text(encoding="utf-8")


def test_recover_token_regenerates_and_recreates_the_api(tmp_path: Path) -> None:
    root, log, env = package(tmp_path)
    result = subprocess.run(
        ["bash", str(root / "littlepress"), "recover", "token"],
        cwd=root, env=env, text=True, capture_output=True, check=False,
    )
    assert result.returncode == 0, result.stderr
    commands = log.read_text(encoding="utf-8")
    assert "recover-token" in commands
    assert commands.index("recover-token") < commands.index("up --detach --pull never --force-recreate api")
    assert "export-credential" in result.stdout
