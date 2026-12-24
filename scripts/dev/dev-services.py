"""Own the local development lifecycle and a read-only worktree service directory."""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from collections.abc import Mapping, MutableMapping
from contextlib import contextmanager, suppress
from dataclasses import dataclass
import errno
import fcntl
import hashlib
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import shutil
import signal
import socket
import struct
import subprocess
import sys
import threading
import time

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = Path(__file__).resolve()
ROLES = {
    "web": "Playground",
    "site": "Website",
    "cloud": "Cloud API",
    "api": "Playground API",
    "atlas": "Atlas data",
    "compose": "Compose preview",
    "swiftui": "SwiftUI preview",
}
# Services the instance keeps running without. Each owns its port from the first moment
# (a 503 placeholder) and keeps it when the worker fails, so a failure never stalls
# the launcher and Portless never hands the port to another checkout.
OPTIONAL_ROLES = frozenset({"site", "compose", "swiftui"})
# How long a launcher waits for a service (or its placeholder) to listen.
PORT_WAIT_SECONDS = 60
PREFIXES = {
    "web": "app.",
    "site": "",
    "cloud": "api.",
    "api": "playground-api.",
    "atlas": "atlas.",
    "compose": "compose.",
    "swiftui": "swiftui.",
}


def read_json(path: Path) -> dict:
    try:
        value = json.loads(path.read_text())
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def write_json(path: Path, value: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f"{path.name}.{os.getpid()}.{secrets.token_hex(4)}.tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False) + "\n")
    temporary.replace(path)


def git(root: Path, *args: str) -> str:
    return subprocess.check_output(["git", "-C", str(root), *args], text=True).strip()


def instance_id(root: Path, preview: bool = False) -> str:
    digest = hashlib.sha256(os.fsencode(root.resolve())).hexdigest()[:12]
    return f"wt-{digest}" + ("-preview" if preview else "")


def common_state(root: Path) -> Path:
    common = Path(git(root, "rev-parse", "--path-format=absolute", "--git-common-dir"))
    return common / "littlepress-dev"


@contextmanager
def lock(path: Path, blocking: bool = False):
    """Hold an OS-managed lock; never delete the inode while another process can use it."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB))
        try:
            yield handle
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)


def locked(path: Path) -> bool:
    try:
        with lock(path):
            return False
    except BlockingIOError:
        return True


def alive(pid: object) -> bool:
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 1:
        return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


@dataclass(frozen=True)
class Proxy:
    directory: Path
    port: int

    def url(self, name: str) -> str:
        return f"http://{name}.localhost:{self.port}"

    def responsive(self) -> bool:
        try:
            connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=1)
            try:
                connection.request("GET", "/")
                return connection.getresponse().getheader("X-Portless") == "1"
            finally:
                connection.close()
        except (OSError, ValueError, http.client.HTTPException):
            return False

    def record(self) -> dict:
        return {"directory": str(self.directory), "port": self.port}


def instance_proxy(instance: dict) -> Proxy | None:
    record = instance.get("proxy")
    if isinstance(record, dict) and isinstance(record.get("directory"), str):
        port = record.get("port")
        if isinstance(port, int) and 1024 <= port <= 65535:
            return Proxy(Path(record["directory"]), port)
    return None


def loopback_url(port: int) -> str:
    return f"http://127.0.0.1:{port}"


def reserve_port() -> socket.socket:
    listener = socket.socket()
    try:
        listener.bind(("127.0.0.1", 0))
        return listener
    except OSError:
        listener.close()
        raise


def service_name(role: str, instance: dict) -> str:
    return PREFIXES[role] + instance["id"] + ".littlepress"


def tool_command() -> list[str]:
    return ["node", str(ROOT / "scripts/dev-tools/node_modules/portless/dist/cli.js")]


def local_tool_env() -> dict[str, str]:
    # An inherited public tunnel opt-in must not publish this development directory.
    inherited = {
        key: value for key, value in os.environ.items()
        if key not in {"PORTLESS_APP_PORT", "PORTLESS_LAN_IP"}
    }
    return {
        **inherited,
        "PORTLESS_TAILSCALE": "0",
        "PORTLESS_FUNNEL": "0",
        "PORTLESS_NGROK": "0",
        "PORTLESS_LAN": "0",
        "PORTLESS_SYNC_HOSTS": "0",
        "PORTLESS_WILDCARD": "0",
    }


def proxy_env(proxy: Proxy) -> dict[str, str]:
    return {
        **local_tool_env(),
        "PORTLESS_PORT": str(proxy.port),
        "PORTLESS_STATE_DIR": str(proxy.directory),
        "PORTLESS": "1",
        "PORTLESS_HTTPS": "0",
        "PORTLESS_TLD": "localhost",
    }


def ensure_proxy(state: Path) -> Proxy:
    # One proxy per repository, separate from any global Portless service.
    directory = state / "portless-http"
    try:
        saved = int((directory / "proxy.port").read_text().strip())
    except (OSError, ValueError):
        saved = None
    requested = os.environ.get("PORTLESS_PORT")
    port = int(requested) if requested is not None else saved
    if port is not None and not 1024 <= port <= 65535:
        raise ValueError("PORTLESS_PORT must be an unprivileged port (1024–65535).")
    # Each worktree runs its own pinned tool even when it reuses the repository's proxy.
    tool = Path(tool_command()[1])
    if not tool.exists():
        subprocess.run(
            ["corepack", "pnpm", "--dir", str(tool.parents[3]), "install", "--frozen-lockfile"],
            check=True,
        )
    if saved and Proxy(directory, saved).responsive():
        if saved != port:
            raise RuntimeError(f"This repository's Portless proxy is already running on port {saved}.")
        return Proxy(directory, saved)
    if port is None:
        with reserve_port() as listener:
            port = listener.getsockname()[1]
    proxy = Proxy(directory, port)
    with socket.socket() as listener:
        if listener.connect_ex(("127.0.0.1", port)) == 0:
            raise RuntimeError(f"Port {port} is already in use. Choose an unused PORTLESS_PORT.")
    subprocess.run(
        [*tool_command(), "proxy", "start", "--no-tls", "--port", str(port)],
        check=True,
        env=proxy_env(proxy),
    )
    if not proxy.responsive():
        raise RuntimeError("Portless HTTP did not respond. Check the proxy startup output.")
    return proxy


def worktrees(state: Path) -> list[dict]:
    raw = subprocess.check_output(
        ["git", "--git-dir", str(state.parent), "worktree", "list", "--porcelain", "-z"]
    )
    result: list[dict] = []
    current: dict = {}
    for field in os.fsdecode(raw).split("\0"):
        if field.startswith("worktree "):
            current = {"root": field[9:], "branch": "detached HEAD"}
            result.append(current)
        elif field.startswith("branch "):
            current["branch"] = field[7:].removeprefix("refs/heads/")
    return result


def route_table(proxy: Proxy) -> dict[str, dict]:
    try:
        value = json.loads((proxy.directory / "routes.json").read_text())
        return {
            row["hostname"]: row
            for row in value
            if isinstance(row, dict) and isinstance(row.get("hostname"), str)
        }
    except (OSError, ValueError, TypeError):
        return {}


def service_status(
    role: str, instance: dict, session: Path, proxy: Proxy | None, routes: dict
) -> dict:
    record = read_json(session / f"{role}.json")
    name = service_name(role, instance)
    port = record.get("port")
    current = bool(record) and record.get("token") == instance.get("token")
    url = proxy.url(name) if proxy else loopback_url(port) if current and port else None
    result = {"role": role, "label": ROLES[role], "url": url, "status": "starting"}
    if not current:
        return result
    age = time.time() - record.get("startedAt", 0)
    pending = "starting" if age < (600 if record.get("phase") == "building" else 60) else "failed"
    # A placeholder's 503 means "not ready yet" until the worker takes the port over.
    waiting = record.get("phase") in {"building", "reserved"}
    if record.get("error"):
        return {**result, "status": "failed"}
    route = routes.get(name + ".localhost", {})
    if not alive(record.get("pid")) or (
        proxy and (not alive(route.get("pid")) or route.get("port") != port)
    ):
        return {**result, "status": "failed"}
    try:
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
        try:
            connection.request(
                "GET",
                "/health" if role in {"cloud", "api", "compose", "swiftui"} else "/",
                headers={"Host": name + ".localhost"} if proxy else {},
            )
            status = connection.getresponse().status
            return {
                **result,
                "status": "ready" if status < 500 else pending if waiting else "failed",
            }
        finally:
            connection.close()
    except (OSError, ValueError, http.client.HTTPException):
        return {**result, "status": pending}


def snapshot(state: Path) -> dict:
    rows = []
    proxies: dict[tuple[str, int], bool] = {}
    with ThreadPoolExecutor(max_workers=12) as pool:
        for tree in worktrees(state):
            root = Path(tree["root"])
            if not root.is_dir():
                continue
            for preview in (False, True):
                identity = instance_id(root, preview)
                session = state / "instances" / identity
                instance = read_json(session / "instance.json")
                if preview and not instance:
                    continue
                row = {
                    "id": identity,
                    "branch": tree["branch"],
                    "checkout": root.name,
                    "preview": preview,
                    "status": "stopped",
                    "services": [],
                }
                if (
                    instance.get("id") == identity
                    and instance.get("status") == "failed"
                ):
                    row["status"] = "failed"
                # The checkout lock prevents stale PIDs or old route files from creating a live environment.
                if (
                    instance.get("id") == identity
                    and locked(state / "locks" / f"{instance_id(root)}.lock")
                    and instance.get("status") in {"starting", "running"}
                ):
                    proxy = instance_proxy(instance)
                    routes = route_table(proxy) if proxy else {}
                    roles = [role for role in instance.get("roles", []) if role in ROLES]
                    futures = [
                        pool.submit(service_status, role, instance, session, proxy, routes)
                        for role in roles
                    ]
                    row["services"] = [future.result() for future in futures]
                    if proxy:
                        proxy_key = (str(proxy.directory), proxy.port)
                        if proxy_key not in proxies:
                            proxies[proxy_key] = proxy.responsive()
                        if not proxies[proxy_key]:
                            row["services"] = [
                                {**item, "status": "failed"} for item in row["services"]
                            ]
                    statuses = {item["status"] for item in row["services"]}
                    row["status"] = (
                        "failed"
                        if "failed" in statuses
                        else "ready"
                        if statuses == {"ready"}
                        else "starting"
                    )
                rows.append(row)
    priority = {"ready": 0, "starting": 1, "failed": 2, "stopped": 3}
    return {
        "instances": sorted(rows, key=lambda row: priority[row["status"]]),
        "updatedAt": int(time.time()),
    }


def dashboard(state: Path) -> None:
    html = (SCRIPT.parent / "dev-dashboard.html").read_bytes()
    identity = hashlib.sha256(os.fsencode(state.resolve())).hexdigest()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/health":
                body, kind = json.dumps({"repository": identity}).encode(), "application/json"
            elif self.path == "/api/instances":
                body, kind = (
                    json.dumps(snapshot(state), ensure_ascii=False).encode(),
                    "application/json",
                )
            elif self.path == "/":
                body, kind = html, "text/html; charset=utf-8"
            else:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type", kind)
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", int(os.environ["PORT"])), Handler) as server:
        server.serve_forever()


def ensure_dashboard(state: Path, proxy: Proxy) -> None:
    with lock(state / "locks/dashboard.lock", blocking=True):
        routes = route_table(proxy)
        existing = routes.get("dev.littlepress.localhost")
        if existing and alive(existing.get("pid")):
            connection = http.client.HTTPConnection("127.0.0.1", existing["port"], timeout=2)
            try:
                connection.request("GET", "/health")
                response = connection.getresponse()
                expected = hashlib.sha256(os.fsencode(state.resolve())).hexdigest()
                if (
                    response.status == 200
                    and json.loads(response.read()).get("repository") == expected
                ):
                    return
            finally:
                connection.close()
            raise RuntimeError("dev.littlepress.localhost is already in use by another service; refusing to take over.")
        with (state / "dashboard.log").open("a") as log:
            child = subprocess.Popen(
                [
                    *tool_command(),
                    "dev.littlepress",
                    "--",
                    sys.executable,
                    str(SCRIPT),
                    "dashboard",
                    str(state),
                ],
                cwd=state,
                env=proxy_env(proxy),
                stdout=log,
                stderr=log,
                start_new_session=True,
            )
        for _ in range(100):
            if child.poll() is not None:
                raise RuntimeError(f"Service dashboard failed to start; see {state / 'dashboard.log'}")
            route = route_table(proxy).get("dev.littlepress.localhost", {})
            if route.get("pid") == child.pid and route.get("port"):
                try:
                    with socket.create_connection(("127.0.0.1", route["port"]), timeout=0.2):
                        return
                except OSError:
                    pass
            time.sleep(0.1)
        stop_processes([child])
        raise RuntimeError(f"Service dashboard startup timed out; see {state / 'dashboard.log'}")


def group_alive(group: int) -> bool:
    try:
        os.killpg(group, 0)
        return True
    except (ProcessLookupError, PermissionError):
        return False


def stop_groups(groups: set[int], grace: float) -> None:
    groups.discard(os.getpgrp())
    for group in groups:
        try:
            os.killpg(group, signal.SIGTERM)
        except (ProcessLookupError, PermissionError):
            pass
    deadline = time.monotonic() + grace
    while any(group_alive(group) for group in groups) and time.monotonic() < deadline:
        time.sleep(0.05)
    for group in groups:
        if group_alive(group):
            try:
                os.killpg(group, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass


def stop_processes(children: list[subprocess.Popen], grace: float = 5) -> None:
    # A short-lived wrapper can exit before its descendants release their listeners.
    groups = {child.pid for child in children}
    stop_groups(groups, grace)
    for child in children:
        child.wait()


def stop_instance(children: list[subprocess.Popen], session: Path, token: str) -> None:
    groups = set()
    for role in ROLES:
        record = read_json(session / f"{role}.json")
        if record.get("token") != token:
            continue
        # worker_pid is a session leader; pgid also survives the wrapper's exit.
        for group in (record.get("pgid"), record.get("worker_pid")):
            if isinstance(group, int) and not isinstance(group, bool) and group > 1:
                groups.add(group)
        for key in ("pid", "worker_pid"):
            pid = record.get(key)
            if alive(pid):
                try:
                    group = os.getpgid(pid)
                    if group != os.getpgrp():
                        groups.add(group)
                except ProcessLookupError:
                    pass
    stop_processes(children)
    stop_groups(groups, grace=7)


def interrupted(_signum, _frame):
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    raise KeyboardInterrupt


def launch(
    role: str, session: Path, command: list[str], cwd: Path, env: dict, prepare: str | None = None,
    *, port: int | None = None,
) -> subprocess.Popen:
    instance = read_json(session / "instance.json")
    prefix: list[str] = []
    if instance_proxy(instance):
        prefix = [*tool_command(), service_name(role, instance)]
    else:
        if port is None:
            with reserve_port() as listener:
                port = listener.getsockname()[1]
        env = {**env, "PORT": str(port)}
    return subprocess.Popen(
        [
            *prefix,
            *(["--"] if prefix else []),
            sys.executable,
            str(SCRIPT),
            "child",
            str(session),
            role,
            *(["--prepare", prepare] if prepare else []),
            "--",
            *command,
        ],
        cwd=cwd,
        env=env,
        start_new_session=True,
    )


def await_port(child: subprocess.Popen, session: Path, role: str, token: str) -> int:
    for _ in range(PORT_WAIT_SECONDS * 10):
        record = read_json(session / f"{role}.json")
        if child.poll() is not None:
            raise RuntimeError(f"{ROLES[role]} failed to start; check the output above.")
        if record.get("token") == token and isinstance(record.get("port"), int):
            try:
                with socket.create_connection(("127.0.0.1", record["port"]), timeout=0.1):
                    return record["port"]
            except OSError:
                pass
        time.sleep(0.1)
    raise RuntimeError(f"{ROLES[role]} timed out waiting for a port; check Portless output.")


class Unavailable(BaseHTTPRequestHandler):
    # HTTP/1.1, so the 503 says "Connection: close" and the client hangs up after reading it.
    protocol_version = "HTTP/1.1"
    # A connection that sends nothing gives up its thread after two seconds of silence.
    timeout = 2
    answered = False

    def do_GET(self):
        self.answered = True
        state = getattr(self.server, "state", "starting")
        body = b"This development service is not ready; inspect its worktree output.\n"
        self.send_response(503, "Service Unavailable")
        self.send_header("Connection", "close")
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-LittlePress-Dev-Service-State", state)
        self.end_headers()
        self.wfile.write(body)

    do_POST = do_GET

    def finish(self):
        # This side must never be the one to close first: that leaves the port in FIN_WAIT or
        # TIME_WAIT for up to a minute, and a worker that binds without address reuse (the
        # SwiftUI preview App, whose Network.framework listener cannot opt in) then fails with
        # "Address already in use" when it takes the port over. After a 503, wait up to two
        # seconds for the client to hang up; otherwise reset the connection.
        try:
            super().finish()
            if self.answered:
                deadline = time.monotonic() + 2
                while (left := deadline - time.monotonic()) > 0:
                    self.connection.settimeout(left)
                    if not self.connection.recv(4096):
                        return
        except OSError:
            pass
        reset(self.connection)

    def log_message(self, *_args):
        pass


def reset(connection: socket.socket) -> None:
    """End a connection with a reset rather than a close, which would leave TIME_WAIT behind."""
    with suppress(OSError):
        connection.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
        connection.shutdown(socket.SHUT_RDWR)


class Placeholder(ThreadingHTTPServer):
    """Answers 503 on a worker's port until the worker takes the port over.

    server_close() is the handoff: it stops listening, gives the open connections HANDOFF
    seconds together to finish, resets whatever is still open and waits for every request
    thread, so the port carries no connection when the worker binds it.
    """

    daemon_threads = False
    HANDOFF = 2.0

    def __init__(self, *args, state: str = "starting", **kwargs):
        self.state = state
        self.open_connections: set[socket.socket] = set()
        self.open_lock = threading.Lock()
        super().__init__(*args, **kwargs)

    def process_request(self, request, client_address):
        with self.open_lock:
            self.open_connections.add(request)
        super().process_request(request, client_address)

    def shutdown_request(self, request):
        with self.open_lock:
            self.open_connections.discard(request)
        super().shutdown_request(request)

    def handle_error(self, request, client_address):
        pass  # A connection reset at handoff, or a client that went away: nothing to report.

    def server_close(self):
        self.socket.close()
        deadline = time.monotonic() + self.HANDOFF
        while time.monotonic() < deadline:
            with self.open_lock:
                if not self.open_connections:
                    break
            time.sleep(0.02)
        with self.open_lock:
            remaining = list(self.open_connections)
        for connection in remaining:
            reset(connection)
        super().server_close()


def reserve_unavailable(port: int, *, state: str = "failed") -> ThreadingHTTPServer:
    """Allow a bounded socket handoff after the previous listener has exited."""
    deadline = time.monotonic() + 1
    while True:
        try:
            return Placeholder(("127.0.0.1", port), Unavailable, state=state)
        except OSError as error:
            if error.errno != errno.EADDRINUSE or time.monotonic() >= deadline:
                raise
            time.sleep(0.02)


def child_exec(session: Path, role: str, command: list[str], prepare: str | None = None) -> None:
    instance = read_json(session / "instance.json")
    port = int(os.environ["PORT"])
    if instance_proxy(instance):
        os.environ["__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS"] = service_name(role, instance) + ".localhost"
    if role in {"compose", "swiftui"}:
        os.environ[f"LITTLEPRESS_{role.upper()}_PREVIEW_PORT"] = str(port)
    record = {
        "token": instance["token"],
        "pid": os.getpid(),
        "pgid": os.getpgrp(),
        "port": port,
        "startedAt": time.time(),
    }
    arguments = [str(port) if arg == "{PORT}" else arg for arg in command]
    process = None
    placeholder = None
    try:
        if prepare or role in OPTIONAL_ROLES:
            # Own the allocated port from the start (and throughout a native build). The
            # launcher holds the ports lock until something listens here; answering with
            # the placeholder releases it, so a worker that fails before its first listen
            # never waits on that lock (which would stall and then stop the instance).
            # Other Portless apps must see a listener rather than mistake this route for a
            # free port.
            placeholder = Placeholder(
                ("127.0.0.1", port),
                Unavailable,
                state="building" if prepare else "starting",
            )
            threading.Thread(
                target=placeholder.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True
            ).start()
            if prepare:
                process = subprocess.Popen([prepare], start_new_session=True)
                record.update(phase="building", worker_pid=process.pid)
                write_json(session / f"{role}.json", record)
                build_code = process.wait()
                stop_processes([process])
                record.pop("worker_pid", None)
                if build_code != 0:
                    placeholder.state = "failed"
                    record["error"] = True
                    write_json(session / f"{role}.json", record)
                    while True:
                        time.sleep(1)
            else:
                record["phase"] = "reserved"
                write_json(session / f"{role}.json", record)
            # Coordinate the brief listener handoff with every launch in this repository.
            with lock(session.parents[1] / "locks/ports.lock", blocking=True):
                placeholder.shutdown()
                placeholder.server_close()
                placeholder = None
                process = None
                try:
                    process = subprocess.Popen(arguments, start_new_session=True)
                    record.update(phase="starting", worker_pid=process.pid, startedAt=time.time())
                    write_json(session / f"{role}.json", record)
                    await_port(process, session, role, instance["token"])
                except (OSError, RuntimeError) as error:
                    print(f"{ROLES[role]} failed to start: {error}", file=sys.stderr, flush=True)
                    if process:
                        stop_groups({process.pid}, grace=5)
                        process.wait()
                        process = None
                    # Restore ownership before another repository launcher allocates a port.
                    placeholder = reserve_unavailable(port)
                    record.update(error=True, phase="failed")
                    record.pop("worker_pid", None)
                    write_json(session / f"{role}.json", record)
        else:
            write_json(session / f"{role}.json", record)
            os.execvpe(arguments[0], arguments, os.environ)
        if process:
            process.wait()
        # Retain the failed optional endpoint so existing API targets cannot drift
        # to another checkout when Portless next allocates a service port.
        with lock(session.parents[1] / "locks/ports.lock", blocking=True):
            if process:
                stop_processes([process])
                process = None
                record.pop("worker_pid", None)
            if placeholder is None:
                placeholder = reserve_unavailable(port)
            write_json(session / f"{role}.json", {**record, "error": True})
        placeholder.serve_forever(poll_interval=0.05)
    finally:
        if placeholder:
            placeholder.server_close()
        if process:
            stop_processes([process])


def studio_token() -> str:
    """The one token for this run: `LITTLEPRESS_TOKEN` when set, else a fresh random one.

    The services that check it get the same value (the Cloud API, the Playground service and
    Atlas), so a local run needs no configuration and nothing listens without it. The web dev
    servers do not get it: Portless, in front of them, answers the whole network, so nothing that
    adds the token may sit behind it. Direct loopback browser requests use origin checks.
    """
    configured = os.environ.get("LITTLEPRESS_TOKEN", "").strip()
    return configured or secrets.token_urlsafe(32)


#: Roles that serve pages through Portless and so never hold the token.
WITHOUT_TOKEN = frozenset({"web", "site"})

#: Model settings and credentials passed only to the services that use them.
STUDIO_MODEL_ENV = frozenset({
    "LITTLEPRESS_MODEL_BASE_URL", "LITTLEPRESS_MODEL", "LITTLEPRESS_MODEL_API_KEY",
    "LITTLEPRESS_MODEL_REASONING_EFFORT", "LITTLEPRESS_REPORT_MODEL", "LITTLEPRESS_REPORT_REASONING_EFFORT",
    "OPENAI_API_KEY", "GEMINI_API_KEY", "DEEPSEEK_API_KEY",
})
_MODEL_SETTINGS = """
import json
from pydantic import Field, SecretStr
from littlepress_generation import InferenceSettings

class StudioSettings(InferenceSettings):
    openai_key: SecretStr | None = Field(default=None, validation_alias="OPENAI_API_KEY")
    gemini_key: SecretStr | None = Field(default=None, validation_alias="GEMINI_API_KEY")
    deepseek_key: SecretStr | None = Field(default=None, validation_alias="DEEPSEEK_API_KEY")

names = {
    "LITTLEPRESS_MODEL_BASE_URL": "base_url",
    "LITTLEPRESS_MODEL": "model",
    "LITTLEPRESS_MODEL_API_KEY": "api_key",
    "LITTLEPRESS_MODEL_REASONING_EFFORT": "reasoning_effort",
    "OPENAI_API_KEY": "openai_key",
    "GEMINI_API_KEY": "gemini_key",
    "DEEPSEEK_API_KEY": "deepseek_key",
}
settings = StudioSettings()
resolved = {}
for env_name, setting in names.items():
    value = getattr(settings, setting)
    resolved[env_name] = value.get_secret_value() if isinstance(value, SecretStr) else value or ""
print(json.dumps(resolved))
"""


def studio_model_environment(environment: Mapping[str, str]) -> dict[str, str]:
    """Read the same .env, terminal, and mounted values as the generation service."""
    result = subprocess.run(
        [shutil.which("uv") or "uv", "run", "--frozen", "--directory", str(ROOT / "server/api"),
         "python", "-c", _MODEL_SETTINGS],
        env=dict(environment), capture_output=True, text=True,
    )
    if result.returncode != 0:
        raise RuntimeError(
            "Could not read the model configuration. Check LITTLEPRESS_MODEL_BASE_URL "
            "and LITTLEPRESS_MODEL in your environment or .env file."
        )
    return dict(json.loads(result.stdout))


def role_environment(
    role: str, env: Mapping[str, str], studio_models: Mapping[str, str]
) -> dict[str, str]:
    environment = dict(env)
    if role != "api":
        environment.pop("LITTLEPRESS_LOCAL_STUDIO_ORIGIN", None)
    if role in WITHOUT_TOKEN:
        environment.pop("LITTLEPRESS_TOKEN", None)
    if role != "cloud":
        for name in tuple(environment):
            if name.upper() in STUDIO_MODEL_ENV:
                del environment[name]
    if role == "api":
        environment.update(studio_models)
    return environment


def absolute_env_file(exported: MutableMapping[str, str], launch_directory: Path) -> None:
    """Make `LITTLEPRESS_ENV_FILE` absolute, as seen from where the launcher was started.

    Every service starts in its own module directory, so a relative path would name a different
    file for each of them (or none). Done once, before anything is started, every service then
    reads the same file.
    """
    override = exported.get("LITTLEPRESS_ENV_FILE", "").strip()
    if override:
        path = Path(override).expanduser()
        exported["LITTLEPRESS_ENV_FILE"] = str(path if path.is_absolute() else (launch_directory / path).resolve())


def android_sdk_found() -> bool:
    """Whether the Compose preview's build finds an Android SDK, by the rules the build itself uses
    (ui-foundation/android/scripts/require-sdk.sh)."""
    script = ROOT / "ui-foundation/android/scripts/require-sdk.sh"
    check = subprocess.run(
        ["bash", "-c", 'source "$1"', "require-sdk", str(script)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    return check.returncode == 0


#: Why the Compose preview did not start, for the Playground service to tell the page.
COMPOSE_OFF_ENV = "LITTLEPRESS_COMPOSE_PREVIEW_OFF"
COMPOSE_OFF_NOTICE = (
    "Compose preview did not start: Android SDK was not found on this machine. Install Android Studio "
    "or set ANDROID_HOME and re-run ./scripts/dev.sh; pass --no-native if native preview is not needed."
)


def serve(session: Path, artifact_python: str, native: bool, website: bool) -> int:
    instance = read_json(session / "instance.json")
    token = instance["token"]
    proxy = instance_proxy(instance)
    studio = studio_token()
    env = {
        **(proxy_env(proxy) if proxy else os.environ),
        "LITTLEPRESS_PLAYGROUND_ENV": "local-debug",
        "LITTLEPRESS_TOKEN": studio,
        "LITTLEPRESS_STUDIO_COOKIE_SUFFIX": instance["id"],
        # An inherited LAN opt-in must not open this development run to other machines.
        "LITTLEPRESS_HOST": "127.0.0.1",
        # The generation service lists and saves provider keys for the Playground's Settings,
        # and follows `.env` without a restart (server/README.md, "Local key management").
        "LITTLEPRESS_LOCAL_KEY_MANAGEMENT": "true",
        # It also writes the programs of the Playground's Aegis Live (`/internal/aegis-programs`).
        "LITTLEPRESS_AEGIS_PROGRAMS_ENABLED": "true",
    }
    studio_models = studio_model_environment(os.environ)
    roles = ["cloud", "api", "atlas", "web"] + (["site"] if website else [])
    native_roles = ("compose", "swiftui") if native else ()
    if native and not android_sdk_found():
        # Its build would fail in this terminal and the page would only say the render failed.
        native_roles = ("swiftui",)
        env[COMPOSE_OFF_ENV] = "android_sdk_missing"
        env["LITTLEPRESS_COMPOSE_PREVIEW_PORT"] = "0"
        print(COMPOSE_OFF_NOTICE, file=sys.stderr, flush=True)
    if native:
        roles += list(native_roles)
        env["LITTLEPRESS_LOCAL_NATIVE_PREVIEW"] = "1"
    else:
        # Do not connect disabled workers to another checkout's default native ports.
        env["LITTLEPRESS_LOCAL_NATIVE_PREVIEW"] = "0"
        env["LITTLEPRESS_COMPOSE_PREVIEW_PORT"] = "0"
        env["LITTLEPRESS_SWIFTUI_PREVIEW_PORT"] = "0"
    instance.update(status="running", roles=roles)
    write_json(session / "instance.json", instance)
    children: list[subprocess.Popen] = []
    required: list[subprocess.Popen] = []
    reservations: dict[str, socket.socket] = {}

    def start(
        role: str,
        command: list[str],
        cwd: Path,
        required_service: bool = True,
        prepare: str | None = None,
    ) -> int:
        # The allocator probes then releases a port before spawning. Serialize handoffs
        # until a real listener (or a native build placeholder) owns that port.
        environment = role_environment(role, env, studio_models)
        with lock(session.parents[1] / "locks/ports.lock", blocking=True):
            port = None
            if role in reservations:
                with reservations.pop(role) as listener:
                    port = listener.getsockname()[1]
            process = launch(role, session, command, cwd, environment, prepare, port=port)
            children.append(process)
            if required_service:
                required.append(process)
            return await_port(process, session, role, token)

    try:
        # Web and the website link to each other. Keep their ports reserved until launch
        # so the web address can also be supplied to the API before it starts.
        public = {}
        for role in ("web", "site") if website else ("web",):
            if proxy:
                public[role] = proxy.url(service_name(role, instance))
            else:
                listener = reservations[role] = reserve_port()
                public[role] = loopback_url(listener.getsockname()[1])
        env["PUBLIC_LITTLEPRESS_APP_URL"] = public["web"]
        if proxy:
            env.pop("LITTLEPRESS_LOCAL_STUDIO_ORIGIN", None)
        else:
            env["LITTLEPRESS_LOCAL_STUDIO_ORIGIN"] = public["web"]
        if website:
            env["VITE_LITTLEPRESS_WEBSITE_URL"] = public["site"]
        env["LITTLEPRESS_PLAYGROUND_ORIGINS"] = ",".join(
            filter(None, [env.get("LITTLEPRESS_PLAYGROUND_ORIGINS", ""), public["web"]])
        )
        # The generation service every Playground run relays to, on loopback with the token.
        cloud_port = start(
            "cloud",
            ["uv", "run", "--frozen", "python", "-m", "littlepress_api.server"],
            ROOT / "server/api",
        )
        env["LITTLEPRESS_PLAYGROUND_API_BASE_URL"] = loopback_url(cloud_port)
        for role in native_roles:
            command = [str(ROOT / f"playground/{role}-preview/scripts/dev-{role}-preview.sh"), "--no-build"]
            if role == "swiftui":
                command.append("--supervised")
            port = start(
                role,
                command,
                ROOT,
                required_service=False,
                prepare=str(ROOT / f"playground/{role}-preview/scripts/build-{role}-preview.sh"),
            )
            env[f"LITTLEPRESS_{role.upper()}_PREVIEW_PORT"] = str(port)
        python = (
            [artifact_python, "-m", "uvicorn"]
            if artifact_python
            else ["uv", "run", "--frozen", "uvicorn"]
        )
        api_port = start(
            "api",
            [
                *python,
                "littlepress_playground.main:app",
                *([] if artifact_python else ["--reload"]),
                "--host",
                "127.0.0.1",
                "--port",
                "{PORT}",
            ],
            ROOT / "playground/service",
        )
        atlas_port = start(
            "atlas",
            ["uv", "run", "--frozen", "python", "../catalog/serve.py", "{PORT}"],
            ROOT / "atlas/retrieval",
        )
        env.update(
            {
                "VITE_LITTLEPRESS_PLAYGROUND_URL": loopback_url(api_port),
                "LITTLEPRESS_ATLAS_TEST_URL": loopback_url(atlas_port),
            }
        )
        start(
            "web",
            [
                "corepack",
                "pnpm",
                "exec",
                "vite",
                "--host",
                "127.0.0.1",
                "--port",
                "{PORT}",
                "--strictPort",
            ],
            ROOT / "playground/web",
        )
        if website:
            start(
                "site",
                [
                    "corepack",
                    "pnpm",
                    "exec",
                    "vite",
                    "--host",
                    "127.0.0.1",
                    "--port",
                    "{PORT}",
                    "--strictPort",
                ],
                ROOT / "website",
                required_service=False,
            )
        if proxy:
            print(f"\nDashboard  {proxy.url('dev.littlepress')}", flush=True)
        print(
            f"\nPlayground  {public['web']}/playground/flow/chat-widget"
            f"\nPlayground token (Demo Apps{', Portless browser' if proxy else ''})  {studio}"
            f"\nDocs  {public['web']}/docs",
            flush=True,
        )
        while True:
            if any(process.poll() is not None for process in required):
                raise RuntimeError("A required service exited; stopping this instance without affecting other worktrees.")
            time.sleep(0.5)
    finally:
        for listener in reservations.values():
            listener.close()
        stop_instance(children, session, token)


def run(arguments: list[str]) -> int:
    state = common_state(ROOT)
    if arguments == ["--list"]:
        print(json.dumps(snapshot(state), ensure_ascii=False, indent=2))
        return 0
    identity = instance_id(ROOT, "--preview" in arguments)
    session = state / "instances" / identity
    try:
        with lock(state / "locks" / f"{instance_id(ROOT)}.lock") as checkout_lock:
            instance = {
                "id": identity,
                "token": secrets.token_hex(16),
                "status": "starting",
                "roles": [],
                "pid": os.getpid(),
            }
            if "--portless" in arguments:
                with lock(state / "locks/proxy.lock", blocking=True):
                    proxy = ensure_proxy(state)
                ensure_dashboard(state, proxy)
                instance["proxy"] = proxy.record()
            write_json(session / "instance.json", instance)
            environment = {
                **os.environ,
                "LITTLEPRESS_DEV_SESSION": str(session),
                "LITTLEPRESS_DEV_MANAGED": "1",
            }
            # Hold the checkout lock through the child as well, including an abrupt parent exit.
            child = subprocess.Popen(
                ["bash", str(ROOT / "scripts/dev.sh"), *arguments],
                env=environment,
                start_new_session=True,
                pass_fds=(checkout_lock.fileno(),),
            )
            code = 1
            try:
                code = child.wait()
                return code
            except KeyboardInterrupt:
                code = 130
                raise
            finally:
                stop_processes([child], grace=12)
                instance = read_json(session / "instance.json")
                instance["status"] = (
                    "stopped"
                    if code in {0, -signal.SIGTERM, -signal.SIGINT, 130, 143}
                    else "failed"
                )
                write_json(session / "instance.json", instance)
    except BlockingIOError:
        instance = read_json(session / "instance.json")
        for preview in (False, True):
            active = read_json(state / "instances" / instance_id(ROOT, preview) / "instance.json")
            if active.get("status") in {"starting", "running"} and alive(active.get("pid")):
                instance = active
                break
        active_session = state / "instances" / instance.get("id", identity)
        proxy = instance_proxy(instance)
        record = read_json(active_session / "web.json")
        url = (
            proxy.url(service_name("web", instance))
            if proxy and instance.get("id")
            else loopback_url(record["port"])
            if record.get("port") and record.get("token") == instance.get("token")
            else None
        )
        address = f" Playground: {url}/playground/flow/chat-widget" if url else ""
        print(f"Services for this checkout are already running.{address}", file=sys.stderr)
        return 1


def main() -> int:
    signal.signal(signal.SIGTERM, interrupted)
    parser = argparse.ArgumentParser(description="LittlePress local HTTP and worktree service manager")
    parser.add_argument("operation", choices=["run", "serve", "child", "dashboard"])
    parser.add_argument("arguments", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    rest = args.arguments[1:] if args.arguments[:1] == ["--"] else args.arguments
    try:
        if args.operation == "run":
            # The first entry, still in the directory the launcher was started from.
            absolute_env_file(os.environ, Path.cwd())
            return run(rest)
        if args.operation == "dashboard":
            dashboard(Path(rest[0]))
        elif args.operation == "child":
            child_exec(
                Path(rest[0]),
                rest[1],
                rest[rest.index("--") + 1 :],
                rest[3] if rest[2] == "--prepare" else None,
            )
        else:
            options = argparse.ArgumentParser()
            options.add_argument("--artifact-python", default="")
            options.add_argument("--no-native", action="store_true")
            options.add_argument("--no-website", action="store_true")
            values = options.parse_args(rest)
            return serve(
                Path(os.environ["LITTLEPRESS_DEV_SESSION"]),
                values.artifact_python,
                not values.no_native,
                not values.no_website,
            )
        return 0
    except KeyboardInterrupt:
        return 130
    except (RuntimeError, OSError, subprocess.CalledProcessError, ValueError) as error:
        print(f"Dev services failed to start: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
