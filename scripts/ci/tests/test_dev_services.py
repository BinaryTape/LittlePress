"""Exercise worktree discovery and lifecycle with real local processes, without models."""

from __future__ import annotations

import http.client
import importlib.util
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import threading
import time
from contextlib import suppress
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "dev/dev-services.py"
SPEC = importlib.util.spec_from_file_location("dev_services", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
services = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = services
SPEC.loader.exec_module(services)

# Put before the code of a child process whose file a test waits for and then reads. `write_text`
# creates the file before it fills it, so the test could read it empty; a renamed file is complete.
PUBLISH = """import os, pathlib
def publish(path, text):
    part = pathlib.Path(path + ".part")
    part.write_text(text)
    os.replace(part, path)
"""


@pytest.fixture
def repository(tmp_path: Path) -> tuple[Path, Path]:
    root = tmp_path / "repository"
    root.mkdir()
    subprocess.run(["git", "init", "--quiet", str(root)], check=True)
    subprocess.run(
        [
            "git",
            "-C",
            str(root),
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "--quiet",
            "--allow-empty",
            "-m",
            "test",
        ],
        check=True,
    )
    linked = tmp_path / "arbitrary folder" / "linked"
    subprocess.run(
        ["git", "-C", str(root), "worktree", "add", "--quiet", "-b", "feature/test", str(linked)],
        check=True,
    )
    return root, linked


def test_arbitrary_worktree_paths_share_registry_but_keep_identity(repository):
    root, linked = repository
    assert services.common_state(root) == services.common_state(linked)
    rows = services.worktrees(services.common_state(linked))
    assert {row["root"] for row in rows} == {str(root), str(linked)}
    assert next(row["branch"] for row in rows if row["root"] == str(linked)) == "feature/test"
    assert services.instance_id(root) != services.instance_id(linked)
    before = services.instance_id(linked)
    subprocess.run(["git", "-C", str(linked), "branch", "-m", "renamed"], check=True)
    assert services.instance_id(linked) == before


def test_checkout_lock_survives_owner_crash_without_stale_pid_files(tmp_path):
    path = tmp_path / "checkout.lock"
    code = "import fcntl,sys,time; f=open(sys.argv[1],'a+'); fcntl.flock(f,fcntl.LOCK_EX); print('locked',flush=True); time.sleep(60)"
    child = subprocess.Popen(
        [sys.executable, "-c", code, str(path)], stdout=subprocess.PIPE, text=True
    )
    try:
        assert child.stdout.readline().strip() == "locked"
        with pytest.raises(BlockingIOError):
            with services.lock(path):
                pytest.fail("Concurrent launcher acquired the checkout lock")
    finally:
        child.kill()
        child.wait(timeout=5)
    with services.lock(path):
        assert path.exists()


def test_opt_in_proxy_uses_repository_state_without_tls_or_hosts_changes(tmp_path, monkeypatch):
    tool = tmp_path / "portless.js"
    tool.touch()
    monkeypatch.setattr(services, "tool_command", lambda: ["node", str(tool)])
    monkeypatch.setattr(services.Proxy, "responsive", lambda self: True)
    monkeypatch.setenv("PORTLESS_STATE_DIR", str(tmp_path / "other-proxy"))
    monkeypatch.setenv("PORTLESS_HTTPS", "1")
    monkeypatch.setenv("PORTLESS_SYNC_HOSTS", "1")
    monkeypatch.setenv("PORTLESS_APP_PORT", "3000")

    def check_start(command, *, check, env):
        assert check and command[-5:] == ["proxy", "start", "--no-tls", "--port", env["PORTLESS_PORT"]]
        assert 1024 <= int(env["PORTLESS_PORT"]) <= 65535
        assert env["PORTLESS_STATE_DIR"] == str(tmp_path / "portless-http")
        assert env["PORTLESS_HTTPS"] == env["PORTLESS_SYNC_HOSTS"] == "0"
        assert "PORTLESS_APP_PORT" not in env

    monkeypatch.setattr(services.subprocess, "run", check_start)
    monkeypatch.delenv("PORTLESS_PORT", raising=False)
    proxy = services.ensure_proxy(tmp_path)
    assert proxy.url("dev.littlepress").startswith("http://dev.littlepress.localhost:")
    monkeypatch.setenv("PORTLESS_PORT", "80")
    with pytest.raises(ValueError, match="unprivileged port"):
        services.ensure_proxy(tmp_path)


def test_new_worktree_installs_its_tool_before_reusing_proxy(tmp_path, monkeypatch):
    state = tmp_path / "repo"
    proxy_dir = state / "portless-http"
    proxy_dir.mkdir(parents=True)
    (proxy_dir / "proxy.port").write_text("1355")
    tool = tmp_path / "worktree" / "dev-tools" / "node_modules" / "portless" / "dist" / "cli.js"
    monkeypatch.setattr(services, "tool_command", lambda: ["node", str(tool)])
    monkeypatch.setattr(services.Proxy, "responsive", lambda self: True)
    monkeypatch.delenv("PORTLESS_PORT", raising=False)
    commands = []
    monkeypatch.setattr(services.subprocess, "run", lambda command, **kwargs: commands.append(command))
    assert services.ensure_proxy(state) == services.Proxy(proxy_dir, 1355)
    assert commands == [
        ["corepack", "pnpm", "--dir", str(tool.parents[3]), "install", "--frozen-lockfile"]
    ]


def test_optional_worker_failure_keeps_its_port_and_exact_vite_host(tmp_path):
    identity = "wt-test"
    token = "this-start"
    services.write_json(
        tmp_path / "instance.json",
        {"id": identity, "token": token, "proxy": {"directory": str(tmp_path), "port": 1355}},
    )
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    output = tmp_path / "child-output.json"
    code = "import json,os,pathlib,sys; pathlib.Path(sys.argv[1]).write_text(json.dumps([sys.argv[2],os.environ['LITTLEPRESS_COMPOSE_PREVIEW_PORT'],os.environ['__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS']]))"
    process = subprocess.Popen(
        [
            sys.executable,
            str(SCRIPT),
            "child",
            str(tmp_path),
            "compose",
            "--",
            sys.executable,
            "-c",
            code,
            str(output),
            "{PORT}",
        ],
        env={**os.environ, "PORT": str(port)},
        start_new_session=True,
    )
    try:
        for _ in range(100):
            if output.exists() and services.read_json(tmp_path / "compose.json").get("error"):
                break
            time.sleep(0.02)
        assert json.loads(output.read_text()) == [
            str(port),
            str(port),
            "compose.wt-test.littlepress.localhost",
        ]
        record = services.read_json(tmp_path / "compose.json")
        assert record["port"] == port and record["token"] == token and record["error"]
        assert services.alive(record["pid"])
        import http.client

        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
        connection.request("GET", "/health")
        response = connection.getresponse()
        assert response.status == 503
        assert response.getheader("X-LittlePress-Dev-Service-State") == "failed"
        connection.close()
    finally:
        services.stop_processes([process])


def test_stale_registry_cannot_present_a_listening_unrelated_port_as_ready(repository):
    root, _ = repository
    state = services.common_state(root)
    identity = services.instance_id(root)
    session = state / "instances" / identity
    services.write_json(
        session / "instance.json",
        {
            "id": identity,
            "token": "old",
            "status": "running",
            "roles": ["web"],
            "proxy": {"directory": str(state), "port": 1355},
        },
    )
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        port = listener.getsockname()[1]
        services.write_json(
            session / "web.json", {"pid": os.getpid(), "port": port, "token": "old"}
        )
        (state / "routes.json").write_text(
            json.dumps(
                [
                    {
                        "hostname": f"app.{identity}.littlepress.localhost",
                        "pid": os.getpid(),
                        "port": port,
                    }
                ]
            )
        )
        row = next(row for row in services.snapshot(state)["instances"] if row["id"] == identity)
        assert row["status"] == "stopped" and row["services"] == []


@pytest.mark.parametrize("proxied", [False, True])
def test_live_environment_and_http_links(repository, monkeypatch, proxied):
    root, _ = repository
    state = services.common_state(root)
    identity = services.instance_id(root)
    session = state / "instances" / identity
    monkeypatch.setattr(services.Proxy, "responsive", lambda self: True)

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.end_headers()

        def log_message(self, *_args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        services.write_json(
            session / "instance.json",
            {
                "id": identity,
                "token": "current",
                "status": "running",
                "roles": ["web"],
                **({"proxy": {"directory": str(state), "port": 1355}} if proxied else {}),
            },
        )
        services.write_json(
            session / "web.json",
            {"pid": os.getpid(), "port": server.server_port, "token": "current"},
        )
        (state / "routes.json").write_text(
            json.dumps(
                [
                    {
                        "hostname": f"app.{identity}.littlepress.localhost",
                        "pid": os.getpid(),
                        "port": server.server_port,
                    }
                ]
            )
        )
        with services.lock(state / "locks" / f"{identity}.lock"):
            row = next(
                row for row in services.snapshot(state)["instances"] if row["id"] == identity
            )
            assert row["status"] == "ready"
            expected_url = (
                f"http://app.{identity}.littlepress.localhost:1355"
                if proxied else f"http://127.0.0.1:{server.server_port}"
            )
            assert row["services"][0]["url"] == expected_url
            monkeypatch.setattr(services.Proxy, "responsive", lambda self: False)
            assert (
                next(row for row in services.snapshot(state)["instances"] if row["id"] == identity)[
                    "status"
                ]
                == ("failed" if proxied else "ready")
            )
            monkeypatch.setattr(services.Proxy, "responsive", lambda self: True)
            # A previous run's child record cannot satisfy the new launch.
            services.write_json(
                session / "web.json",
                {"pid": os.getpid(), "port": server.server_port, "token": "previous"},
            )
            assert (
                next(row for row in services.snapshot(state)["instances"] if row["id"] == identity)[
                    "status"
                ]
                == "starting"
            )
    finally:
        server.shutdown()
        server.server_close()


def test_stopping_one_process_group_keeps_other_environment_running():
    first = subprocess.Popen(
        [sys.executable, "-c", "import time; time.sleep(60)"], start_new_session=True
    )
    second = subprocess.Popen(
        [sys.executable, "-c", "import time; time.sleep(60)"], start_new_session=True
    )
    try:
        services.stop_processes([first])
        assert first.returncode == -signal.SIGTERM
        assert second.poll() is None
    finally:
        services.stop_processes([first, second])


@pytest.mark.parametrize("exit_before_stop", [False, True])
def test_stop_waits_for_descendants_even_when_outer_wrapper_exits(tmp_path, exit_before_stop):
    marker = tmp_path / "grandchild.pid"
    grandchild_code = PUBLISH + "import signal,sys,time; signal.signal(signal.SIGTERM,signal.SIG_IGN); publish(sys.argv[1],str(os.getpid())); time.sleep(60)"
    parent_code = "import subprocess,sys,time,pathlib; subprocess.Popen([sys.executable,'-c',sys.argv[1],sys.argv[2]]);\nwhile not pathlib.Path(sys.argv[2]).exists(): time.sleep(.01)\nif sys.argv[3]=='wait': time.sleep(60)"
    parent = subprocess.Popen(
        [sys.executable, "-c", parent_code, grandchild_code, str(marker), "exit" if exit_before_stop else "wait"],
        start_new_session=True,
    )
    try:
        for _ in range(100):
            if marker.exists():
                break
            time.sleep(0.02)
        descendant = int(marker.read_text())
        if exit_before_stop:
            parent.wait(timeout=5)
        services.stop_processes([parent], grace=0.2)
        for _ in range(20):
            if not services.alive(descendant):
                break
            time.sleep(0.02)
        assert not services.alive(descendant), "Outer wrapper exited while its descendant survived"
    finally:
        try:
            os.killpg(parent.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        parent.wait(timeout=5)


@pytest.mark.parametrize("group_field", ["pgid", "worker_pid"])
def test_stop_instance_cleans_recorded_group_after_leader_exit(tmp_path, group_field):
    marker = tmp_path / "listener.json"
    server = PUBLISH + "import json,socket,sys,time; s=socket.socket(); s.bind(('127.0.0.1',0)); s.listen(); publish(sys.argv[1],json.dumps([os.getpid(),s.getsockname()[1]])); time.sleep(60)"
    wrapper = "import pathlib,subprocess,sys,time; subprocess.Popen([sys.executable,'-c',sys.argv[1],sys.argv[2]]);\nwhile not pathlib.Path(sys.argv[2]).exists(): time.sleep(.01)"
    child = subprocess.Popen(
        [sys.executable, "-c", wrapper, server, str(marker)], start_new_session=True
    )
    unrelated = subprocess.Popen(
        [sys.executable, "-c", "import time; time.sleep(60)"], start_new_session=True
    )
    try:
        child.wait(timeout=5)
        descendant, port = json.loads(marker.read_text())
        services.write_json(tmp_path / "site.json", {"token": "current", group_field: child.pid})
        services.write_json(tmp_path / "cloud.json", {"token": "previous", "worker_pid": unrelated.pid})
        services.stop_instance([], tmp_path, "current")
        assert not services.alive(descendant), "A dead group leader hid a live descendant"
        with pytest.raises(OSError):
            socket.create_connection(("127.0.0.1", port), timeout=0.2)
        assert unrelated.poll() is None, "Another startup token's group was stopped"
    finally:
        for process in (child, unrelated):
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait(timeout=5)


@pytest.mark.parametrize(
    ("native_build", "transient_bind_failure"), [(False, False), (True, False), (True, True)]
)
def test_optional_worker_exit_cleans_descendants_before_503(
    tmp_path, native_build, transient_bind_failure
):
    session = tmp_path / "state" / "instances" / "wt-orphan"
    services.write_json(session / "instance.json", {"id": "wt-orphan", "token": "current"})
    marker = tmp_path / "listener.pid"
    release = tmp_path / "exit-worker"
    server = PUBLISH + "import sys; from http.server import HTTPServer,BaseHTTPRequestHandler; s=HTTPServer(('127.0.0.1',int(os.environ['PORT'])),BaseHTTPRequestHandler); publish(sys.argv[1],str(os.getpid())); s.serve_forever()"
    wrapper = "import pathlib,subprocess,sys,time; subprocess.Popen([sys.executable,'-c',sys.argv[1],sys.argv[2]]);\nwhile not pathlib.Path(sys.argv[3]).exists(): time.sleep(.01)"
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    prepare_args = []
    if native_build:
        prepare = tmp_path / "prepare"
        prepare.write_text(f"#!{sys.executable}\n")
        prepare.chmod(0o755)
        prepare_args = ["--prepare", str(prepare)]
    role = "compose" if native_build else "site"
    child_script = SCRIPT
    if transient_bind_failure:
        child_script = tmp_path / "transient-bind.py"
        child_script.write_text(
            "import errno,http.server,runpy\n"
            "original=http.server.ThreadingHTTPServer.__init__\n"
            "attempts=0\n"
            "def bind(self,*args,**kwargs):\n"
            " global attempts\n"
            " attempts+=1\n"
            " if attempts==2: raise OSError(errno.EADDRINUSE,'temporary endpoint handoff conflict')\n"
            " return original(self,*args,**kwargs)\n"
            "http.server.ThreadingHTTPServer.__init__=bind\n"
            f"runpy.run_path({str(SCRIPT)!r},run_name='__main__')\n"
        )
    child = subprocess.Popen(
        [sys.executable, str(child_script), "child", str(session), role, *prepare_args,
         "--", sys.executable, "-c", wrapper, server, str(marker), str(release)],
        env={**os.environ, "PORT": str(port)}, start_new_session=True,
    )
    try:
        for _ in range(250):
            if marker.exists():
                break
            assert child.poll() is None
            time.sleep(0.02)
        descendant = int(marker.read_text())
        # Let native handoff finish before the running worker exits.
        with services.lock(session.parents[1] / "locks/ports.lock", blocking=True):
            release.touch()
        for _ in range(300):
            if child.poll() is not None or (
                services.read_json(session / f"{role}.json").get("error")
                and not services.alive(descendant)
            ):
                break
            time.sleep(0.02)
        assert child.poll() is None, "A leftover listener prevented the 503 placeholder"
        assert not services.alive(descendant)
        record = services.read_json(session / f"{role}.json")
        assert record["pgid"] == child.pid
        assert "worker_pid" not in record
        import http.client

        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
        try:
            connection.request("GET", "/health")
            response = connection.getresponse()
            assert response.status == 503
            assert response.getheader("X-LittlePress-Dev-Service-State") == "failed"
        finally:
            connection.close()
        services.stop_instance([child], session, "current")
        with pytest.raises(OSError):
            socket.create_connection(("127.0.0.1", port), timeout=0.2)
    finally:
        record = services.read_json(session / f"{role}.json")
        for group in (record.get("worker_pid"), child.pid):
            if isinstance(group, int):
                try:
                    os.killpg(group, signal.SIGKILL)
                except ProcessLookupError:
                    pass
        child.wait(timeout=5)


def test_native_build_owns_port_before_other_services_are_allocated(tmp_path):
    session = tmp_path / "state" / "instances" / "wt-native"
    services.write_json(session / "instance.json", {"id": "wt-native", "token": "native-build"})
    release = tmp_path / "release-build"
    prepare = tmp_path / "prepare"
    prepare.write_text(
        f"#!{sys.executable}\nimport pathlib,time\nwhile not pathlib.Path({str(release)!r}).exists(): time.sleep(0.02)\n"
    )
    prepare.chmod(0o755)
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    command = "import os; from http.server import HTTPServer,BaseHTTPRequestHandler; HTTPServer(('127.0.0.1',int(os.environ['PORT'])),BaseHTTPRequestHandler).serve_forever()"
    child = subprocess.Popen(
        [
            sys.executable,
            str(SCRIPT),
            "child",
            str(session),
            "compose",
            "--prepare",
            str(prepare),
            "--",
            sys.executable,
            "-c",
            command,
        ],
        env={**os.environ, "PORT": str(port)},
        start_new_session=True,
    )
    try:
        assert services.await_port(child, session, "compose", "native-build") == port
        assert services.read_json(session / "compose.json")["phase"] == "building"
        with socket.socket() as second_allocator:
            with pytest.raises(OSError):
                second_allocator.bind(("127.0.0.1", port))
        release.touch()
        for _ in range(100):
            record = services.read_json(session / "compose.json")
            if record.get("phase") == "starting":
                break
            time.sleep(0.02)
        assert record["phase"] == "starting"
        assert services.await_port(child, session, "compose", "native-build") == port
    finally:
        services.stop_processes([child])


@pytest.mark.parametrize("failure", ["missing-executable", "exit-before-listening"])
def test_native_handoff_failure_retains_the_allocated_endpoint(tmp_path, failure):
    session = tmp_path / "state" / "instances" / "wt-native"
    services.write_json(session / "instance.json", {"id": "wt-native", "token": "handoff"})
    release = tmp_path / "release-build"
    prepare = tmp_path / "prepare"
    prepare.write_text(
        f"#!{sys.executable}\nimport pathlib,time\nwhile not pathlib.Path({str(release)!r}).exists(): time.sleep(0.02)\n"
    )
    prepare.chmod(0o755)
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    command = (
        [str(tmp_path / "missing-worker")]
        if failure == "missing-executable"
        else [sys.executable, "-c", "raise SystemExit(1)"]
    )
    child = subprocess.Popen(
        [
            sys.executable, str(SCRIPT), "child", str(session), "compose",
            "--prepare", str(prepare), "--", *command,
        ],
        env={**os.environ, "PORT": str(port)},
        start_new_session=True,
    )
    try:
        assert services.await_port(child, session, "compose", "handoff") == port
        release.touch()
        for _ in range(150):
            if services.read_json(session / "compose.json").get("error") or child.poll() is not None:
                break
            time.sleep(0.02)
        assert child.poll() is None, "Optional worker failure released its assigned endpoint"
        assert services.read_json(session / "compose.json")["error"]
        import http.client

        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
        try:
            connection.request("GET", "/health")
            response = connection.getresponse()
            assert response.status == 503
            assert response.getheader("X-LittlePress-Dev-Service-State") == "failed"
        finally:
            connection.close()
        with socket.socket() as next_allocator:
            with pytest.raises(OSError):
                next_allocator.bind(("127.0.0.1", port))
    finally:
        services.stop_processes([child])


def test_prepare_build_failure_reports_failed_dev_service_state(tmp_path):
    session = tmp_path / "state" / "instances" / "wt-build-fail"
    services.write_json(session / "instance.json", {"id": "wt-build-fail", "token": "build-fail"})
    prepare = tmp_path / "failing-prepare.sh"
    prepare.write_text("#!/usr/bin/env bash\nexit 1\n", encoding="utf-8")
    prepare.chmod(0o755)
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    child = subprocess.Popen(
        [
            sys.executable, str(SCRIPT), "child", str(session), "compose",
            "--prepare", str(prepare), "--", sys.executable, "-c", "pass",
        ],
        env={**os.environ, "PORT": str(port)},
        start_new_session=True,
    )
    try:
        for _ in range(150):
            if services.read_json(session / "compose.json").get("error") or child.poll() is not None:
                break
            time.sleep(0.02)
        assert child.poll() is None
        assert services.read_json(session / "compose.json")["error"]
        import http.client

        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
        try:
            connection.request("POST", "/render")
            response = connection.getresponse()
            assert response.status == 503
            assert response.getheader("X-LittlePress-Dev-Service-State") == "failed"
        finally:
            connection.close()
    finally:
        services.stop_processes([child])


@pytest.mark.parametrize("failure", ["exit-before-listening", "missing-executable"])
def test_website_failing_before_its_first_listen_leaves_the_instance_running(
    tmp_path, monkeypatch, capsys, failure
):
    """Through the real loopback launch path, using lightweight HTTP workers."""
    session = tmp_path / "state" / "instances" / "wt-site"
    services.write_json(
        session / "instance.json",
        {"id": "wt-site", "token": "first-listen"},
    )
    monkeypatch.delenv("LITTLEPRESS_TOKEN", raising=False)
    # Before the fix the launcher and the site child waited on the same lock until this ran out.
    monkeypatch.setattr(services, "PORT_WAIT_SECONDS", 5)
    listen = "import os; from http.server import HTTPServer,BaseHTTPRequestHandler; HTTPServer(('127.0.0.1',int(os.environ['PORT'])),BaseHTTPRequestHandler).serve_forever()"
    broken = (
        [str(tmp_path / "missing-next")]
        if failure == "missing-executable"
        else [sys.executable, "-c", "raise SystemExit(1)"]
    )
    launched: dict[str, subprocess.Popen] = {}
    environments: dict[str, dict[str, str]] = {}

    original_launch = services.launch

    def launch(role, session, command, cwd, env, prepare=None, *, port=None):
        environments[role] = env
        worker = broken if role == "site" else [sys.executable, "-c", listen]
        child = original_launch(role, session, worker, cwd, env, prepare, port=port)
        launched[role] = child
        return child

    monkeypatch.setattr(services, "launch", launch)
    # This test is about a failing website, with a short wait; asking Generation Core for the
    # assistant's keys starts a process of its own and has its own tests below.
    monkeypatch.setattr(services, "studio_model_environment", lambda environment: {})
    outcome: list[BaseException] = []

    def run() -> None:
        try:
            services.serve(session, "", False, True)
        except BaseException as error:  # noqa: BLE001 - reported to the test thread
            outcome.append(error)

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    try:
        for _ in range(300):
            if services.read_json(session / "site.json").get("error"):
                break
            assert thread.is_alive(), f"serve stopped: {outcome}"
            time.sleep(0.02)
        assert services.read_json(session / "site.json")["error"]
        import http.client

        site_child = launched["site"]
        site_port = services.read_json(session / "site.json")["port"]
        web_port = services.read_json(session / "web.json")["port"]
        cloud_port = services.read_json(session / "cloud.json")["port"]
        connection = http.client.HTTPConnection("127.0.0.1", site_port, timeout=2)
        try:
            connection.request("GET", "/")
            assert connection.getresponse().status == 503
        finally:
            connection.close()
        # The other services keep running, and the next launch can allocate a port.
        assert thread.is_alive() and not outcome
        assert all(launched[role].poll() is None for role in ("cloud", "api", "atlas", "web"))
        # One token per run, generated here, reaches the API, the service and Atlas; the web dev
        # servers, behind a proxy the whole network can reach, never hold it.
        tokens = {environments[role]["LITTLEPRESS_TOKEN"] for role in ("cloud", "api", "atlas")}
        assert len(tokens) == 1 and len(token := tokens.pop()) >= 32
        assert "LITTLEPRESS_TOKEN" not in environments["web"]
        assert "LITTLEPRESS_TOKEN" not in environments["site"]
        assert environments["api"]["LITTLEPRESS_PLAYGROUND_API_BASE_URL"] == (
            f"http://127.0.0.1:{cloud_port}"
        )
        assert environments["api"]["LITTLEPRESS_PLAYGROUND_ORIGINS"].endswith(f"http://127.0.0.1:{web_port}")
        assert environments["api"]["LITTLEPRESS_STUDIO_COOKIE_SUFFIX"] == "wt-site"
        assert environments["api"]["LITTLEPRESS_LOCAL_STUDIO_ORIGIN"] == f"http://127.0.0.1:{web_port}"
        assert "LITTLEPRESS_LOCAL_STUDIO_ORIGIN" not in environments["web"]
        assert environments["web"]["VITE_LITTLEPRESS_WEBSITE_URL"] == f"http://127.0.0.1:{site_port}"
        assert environments["site"]["PUBLIC_LITTLEPRESS_APP_URL"] == f"http://127.0.0.1:{web_port}"
        assert not any("CONSOLE" in name or name.endswith("_LOGIN") for name in environments["web"])
        with services.lock(session.parents[1] / "locks/ports.lock"):
            pass
        # A required service exiting still stops this instance, the website included.
        services.stop_processes([launched["web"]], grace=0.2)
        thread.join(timeout=20)
        assert not thread.is_alive()
        assert isinstance(outcome[0], RuntimeError)
        assert site_child.poll() is not None
        printed = capsys.readouterr().out
        assert f"Playground  http://127.0.0.1:{web_port}/playground/flow/chat-widget\n" in printed
        assert f"Playground token (Demo Apps)  {token}\n" in printed
        assert "#lp-token=" not in printed
    finally:
        for child in launched.values():
            if child.poll() is None:
                services.stop_processes([child], grace=0.2)


def test_a_configured_token_is_used_as_is(monkeypatch):
    monkeypatch.setenv("LITTLEPRESS_TOKEN", " configured-token-0001 ")
    assert services.studio_token() == "configured-token-0001"
    monkeypatch.delenv("LITTLEPRESS_TOKEN")
    first, second = services.studio_token(), services.studio_token()
    assert first != second and len(first) >= 32


def _studio_settings(tmp_path, file_lines, exported=None):
    for local in (services.ROOT / ".env", services.ROOT / "server/api/.env"):
        if local.exists():
            pytest.skip(f"{local} exists; its settings would take part in the result")
    env_file = tmp_path / "model.env"
    env_file.write_text("".join(f"{line}\n" for line in file_lines), encoding="utf-8")
    environment = {
        name: os.environ[name] for name in ("PATH", "HOME", "UV_CACHE_DIR", "TMPDIR") if name in os.environ
    }
    environment["LITTLEPRESS_ENV_FILE"] = str(env_file)
    environment.update(exported or {})
    return services.studio_model_environment(environment)


def test_studio_resolves_the_configured_endpoint_and_key(tmp_path):
    assert _studio_settings(tmp_path, [
        "LITTLEPRESS_MODEL_BASE_URL=https://example.invalid/v1",
        "LITTLEPRESS_MODEL=fixture",
        'LITTLEPRESS_MODEL_API_KEY="synthetic#model" # trailing comment',
        "KEY_PREFIX=synthetic",
        "gemini_api_key=${KEY_PREFIX}-voice",
    ]) == {
        "LITTLEPRESS_MODEL_BASE_URL": "https://example.invalid/v1",
        "LITTLEPRESS_MODEL": "fixture",
        "LITTLEPRESS_MODEL_API_KEY": "synthetic#model",
        "LITTLEPRESS_MODEL_REASONING_EFFORT": "",
        "OPENAI_API_KEY": "",
        "GEMINI_API_KEY": "synthetic-voice",
        "DEEPSEEK_API_KEY": "",
    }


def test_terminal_and_dotenv_can_override_mounted_keys(tmp_path):
    (tmp_path / "GEMINI_API_KEY").write_text("synthetic-mounted")
    (tmp_path / "DEEPSEEK_API_KEY").write_text("synthetic-mounted")
    settings = _studio_settings(
        tmp_path,
        ["OPENAI_API_KEY=synthetic-dotenv", "GEMINI_API_KEY="],
        exported={"LITTLEPRESS_SECRETS_DIR": str(tmp_path), "OPENAI_API_KEY": "synthetic-terminal"},
    )
    assert settings["OPENAI_API_KEY"] == "synthetic-terminal"
    assert settings["GEMINI_API_KEY"] == ""
    assert settings["DEEPSEEK_API_KEY"] == "synthetic-mounted"


def test_invalid_model_settings_fail_before_services_start(tmp_path):
    with pytest.raises(RuntimeError, match="Could not read the model configuration"):
        _studio_settings(tmp_path, ["LITTLEPRESS_MODEL=missing-endpoint"])


def test_a_relative_env_file_is_resolved_from_where_the_launcher_started(tmp_path):
    """Services start in their own directories; a relative path must not mean a file per service."""
    launch = tmp_path / "worktree"
    launch.mkdir()
    exported = {"LITTLEPRESS_ENV_FILE": "../main.env"}
    services.absolute_env_file(exported, launch)
    assert exported == {"LITTLEPRESS_ENV_FILE": str((tmp_path / "main.env").resolve())}

    absolute = {"LITTLEPRESS_ENV_FILE": str(tmp_path / "main.env")}
    services.absolute_env_file(absolute, launch)
    assert absolute == {"LITTLEPRESS_ENV_FILE": str(tmp_path / "main.env")}
    untouched: dict[str, str] = {}
    services.absolute_env_file(untouched, launch)
    assert untouched == {}


def test_only_the_two_services_that_call_a_model_start_with_model_keys():
    exported = {
        "OPENAI_API_KEY": "synthetic-terminal",
        "LITTLEPRESS_MODEL_API_KEY": "synthetic-model",
        "deepseek_api_key": "synthetic-speech",
    }
    report_options = {
        "LITTLEPRESS_REPORT_MODEL": "fixture-report",
        "LITTLEPRESS_REPORT_REASONING_EFFORT": "low",
    }
    env = {
        "LITTLEPRESS_TOKEN": "token-for-this-run-0001", "PATH": "/usr/bin",
        **exported, **report_options,
    }
    studio_models = {
        "OPENAI_API_KEY": "",
        "GEMINI_API_KEY": "synthetic-resolved",
        "LITTLEPRESS_MODEL_API_KEY": "synthetic-model",
    }
    for role in services.ROLES:
        environment = services.role_environment(role, env, studio_models)
        held = {name: value for name, value in environment.items() if name.upper().endswith("_API_KEY")}
        assert held == {"api": studio_models, "cloud": exported}.get(role, {}), role
        for name, value in report_options.items():
            assert environment.get(name) == (value if role == "cloud" else None), role
        assert environment["PATH"] == "/usr/bin"
        assert ("LITTLEPRESS_TOKEN" in environment) == (role not in services.WITHOUT_TOKEN), role
    assert set(env) == {"LITTLEPRESS_TOKEN", "PATH", *exported, *report_options}


def test_placeholder_hands_its_port_to_a_worker_that_binds_without_address_reuse() -> None:
    # The SwiftUI preview App cannot set SO_REUSEADDR. If the placeholder closed its connections
    # first, or still held one at handoff, the App's bind would fail with EADDRINUSE.
    class Counting(services.Placeholder):
        accepted = 0

        def process_request(self, request, client_address):
            type(self).accepted += 1
            super().process_request(request, client_address)

    placeholder = Counting(("127.0.0.1", 0), services.Unavailable)
    port = placeholder.server_address[1]
    threading.Thread(target=placeholder.serve_forever, daemon=True).start()
    for method in ("GET", "POST", "GET"):
        client = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
        client.request(method, "/health" if method == "GET" else "/render", body=b"{}" if method == "POST" else None)
        response = client.getresponse()
        response.read()
        assert (response.status, response.getheader("Connection")) == (503, "close")
        client.close()
    # Then three connections the handoff must not wait on for long: one keeps its 503 open, one
    # never sends a request, one sends its request a byte at a time, each inside the read timeout.
    lingering = socket.create_connection(("127.0.0.1", port), timeout=3)
    lingering.sendall(b"GET /health HTTP/1.1\r\nHost: preview\r\n\r\n")
    assert lingering.recv(12) == b"HTTP/1.1 503"
    silent = socket.create_connection(("127.0.0.1", port), timeout=3)
    trickling = socket.create_connection(("127.0.0.1", port), timeout=3)
    stop = threading.Event()

    def trickle() -> None:
        with suppress(OSError):
            while not stop.wait(0.5):
                trickling.sendall(b"G")

    threading.Thread(target=trickle, daemon=True).start()
    deadline = time.monotonic() + 3
    while Counting.accepted < 6 and time.monotonic() < deadline:
        time.sleep(0.01)
    assert Counting.accepted == 6, "every connection reached a request thread before the handoff"
    started = time.monotonic()
    placeholder.shutdown()
    placeholder.server_close()
    assert time.monotonic() - started < services.Placeholder.HANDOFF + 1
    worker = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        worker.bind(("127.0.0.1", port))
        worker.listen()
    finally:
        worker.close()
        stop.set()
        lingering.close()
        silent.close()
        trickling.close()


def test_the_android_sdk_is_found_by_the_build_s_own_rules(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = tmp_path / "checkout"
    scripts = root / "ui-foundation/android/scripts"
    scripts.mkdir(parents=True)
    real = Path(__file__).resolve().parents[3] / "ui-foundation/android/scripts/require-sdk.sh"
    (scripts / "require-sdk.sh").write_text(real.read_text())
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setattr(services, "ROOT", root)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.delenv("ANDROID_HOME", raising=False)
    monkeypatch.delenv("ANDROID_SDK_ROOT", raising=False)
    assert services.android_sdk_found() is False

    # Android Studio's own location, which it never puts in the environment.
    studio = home / ("Library/Android/sdk" if sys.platform == "darwin" else "Android/Sdk")
    studio.mkdir(parents=True)
    assert services.android_sdk_found() is True

    # An explicit setting wins, and one that points nowhere is not quietly replaced.
    monkeypatch.setenv("ANDROID_HOME", str(tmp_path / "missing"))
    assert services.android_sdk_found() is False
    monkeypatch.delenv("ANDROID_HOME")
    (root / "ui-foundation/android/local.properties").write_text(f"sdk.dir={tmp_path / 'missing'}\n")
    assert services.android_sdk_found() is False
