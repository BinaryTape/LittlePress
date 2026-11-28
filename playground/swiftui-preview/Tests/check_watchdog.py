"""Prove the HTTP watchdog survives a blocked main thread, using a test-only process."""
import concurrent.futures
import http.client
import json
import os
import pathlib
import select
import subprocess
import time

root = pathlib.Path(__file__).resolve().parents[1]

# The probe's default deadline matches production (15s); waiting that long just to prove the
# watchdog fires is pure CI cost. Shrink it here -- WatchdogProbe.swift reads this override -- and
# leave production (CatalystMain.swift) on its unchanged default.
WATCHDOG_DEADLINE_SECONDS = os.environ.get("LITTLEPRESS_SWIFTUI_WATCHDOG_DEADLINE_SECONDS", "2")
PROBE_ENV = {**os.environ, "LITTLEPRESS_SWIFTUI_WATCHDOG_DEADLINE_SECONDS": WATCHDOG_DEADLINE_SECONDS}


def request(port, method="GET", path="/health"):
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=20)
    try:
        connection.request(method, path, body=b"{}" if method == "POST" else None,
                           headers={"Content-Type": "application/json"})
        response = connection.getresponse()
        body = response.read()
        return response.status, body
    finally:
        connection.close()


process = subprocess.Popen(
    [str(root / "build/watchdog-probe")],
    env=PROBE_ENV,
    stdin=subprocess.PIPE,
    stdout=subprocess.PIPE,
    text=True,
)
try:
    readable, _, _ = select.select([process.stdout], [], [], 5)
    assert readable, "Probe did not report a listening port"
    listening_port = process.stdout.readline().strip()
    assert listening_port.isdecimal(), f"Probe did not report a port: {listening_port!r}"
    port = int(listening_port)
    assert 0 < port <= 65535, f"Probe reported an invalid port: {port}"
    status, body = request(port)
    assert status == 503 and json.loads(body)["status"] == "starting"
    assert request(port, "POST", "/render")[0] == 503
    process.stdin.write("ready\n")
    process.stdin.flush()
    for attempt in range(50):
        if request(port)[0] == 200:
            break
        time.sleep(0.1)
    else:
        raise AssertionError("Ready probe did not return healthy")
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(request, port, "POST", "/render")
        time.sleep(min(0.3, float(WATCHDOG_DEADLINE_SECONDS) / 2))
        assert request(port)[0] == 200, "Health must remain responsive during a main-thread stall"
        assert request(port, "POST", "/render")[0] == 503, "Only one render is admitted"
        assert pending.result()[0] == 504, "Stall must produce a deadline response"
    assert process.wait(timeout=float(WATCHDOG_DEADLINE_SECONDS) + 3) == 70, "Unhealthy worker must fail-stop"
    print("SwiftUI preview: startup admission, responsive health, busy rejection, 504 and fail-stop passed")
finally:
    if process.poll() is None:
        process.terminate()
        process.wait(timeout=3)
