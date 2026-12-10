"""The Rust core releases the GIL while it compiles.

`littlepress-answer-py` wraps every compile entry point in `guarded`, which runs the core with
the GIL released and takes it back only inside a host callback. The tests call the binding
directly: the Python face around it (`compile_answer`) does its own GIL-held work (request and
response JSON, validation) that is many times the core's share.

Neither test measures a speed-up, which would wobble on a loaded runner. Both ask what only
the GIL decides: whether another Python thread runs at all while the core works.
"""

from __future__ import annotations

import json
import subprocess
import sys
import threading
import time

import _littlepress_answer_core as core
import pytest

ROUNDS = 5


def _document() -> str:
    paragraph = "Some *emphasis*, `code`, and a [link](https://example.com/a/b) in a line. " * 16
    return "\n\n".join(f"## Section {index}\n\n{paragraph}" for index in range(400))


def _compile(text: str) -> None:
    core.compile_partial_markdown(text, True)


def test_the_main_thread_runs_while_a_worker_compiles() -> None:
    """Main gets to run between the start and the end of a worker's compile.

    The worker records when it enters the compile; main waits for that mark and records
    when it next runs. With the GIL held through the compile, main cannot run a single
    bytecode until the compile ends, so its mark lands after the worker's end mark. With
    the GIL released it lands right after the start. Five rounds, every one must pass.
    """
    text = _document()
    _compile(text)  # warm up: the first call pays for the core's lazy statics
    for _ in range(ROUNDS):
        marks: dict[str, float] = {}

        def work() -> None:
            marks["begin"] = time.perf_counter()
            _compile(text)
            marks["end"] = time.perf_counter()

        worker = threading.Thread(target=work)
        worker.start()
        while "begin" not in marks:
            time.sleep(0)
        resumed = time.perf_counter()
        worker.join()
        duration = marks["end"] - marks["begin"]
        assert duration > 0.01, f"document compiles too fast to measure ({duration * 1000:.1f} ms)"
        assert resumed < marks["end"] - duration / 2, (
            f"main ran again {(resumed - marks['begin']) * 1000:.1f} ms into a "
            f"{duration * 1000:.1f} ms compile; the GIL was held"
        )


def test_a_python_thread_keeps_its_pace_while_the_core_compiles() -> None:
    """A counting thread keeps counting during a compile instead of stalling.

    Held for the whole compile, the GIL starves the counter: no bytecode runs in the core,
    so the switch interval never hands it over and the count stays near zero. Released,
    the counter keeps a rate comparable to an idle main thread, even on one core.
    """
    text = _document()
    _compile(text)
    ticks = 0
    stop = threading.Event()

    def count() -> None:
        nonlocal ticks
        while not stop.is_set():
            ticks += 1

    counter = threading.Thread(target=count)
    counter.start()
    try:
        started = time.perf_counter()
        time.sleep(0.05)
        idle = time.perf_counter() - started
        baseline = ticks
        ticks = 0
        started = time.perf_counter()
        _compile(text)
        busy = time.perf_counter() - started
    finally:
        stop.set()
        counter.join()
    rate_idle = baseline / idle
    rate_busy = ticks / busy
    assert (
        rate_busy > rate_idle * 0.25
    ), f"counter ran at {rate_busy:.0f}/s during the compile vs {rate_idle:.0f}/s idle"


def _run_isolated(source: str) -> str:
    """Run ``source`` in a fresh interpreter, so a deadlock fails the test instead of hanging it."""
    try:
        result = subprocess.run(
            [sys.executable, "-c", source], capture_output=True, text=True, timeout=60
        )
    except subprocess.TimeoutExpired:
        pytest.fail("the AnswerStream calls deadlocked")
    assert result.returncode == 0, result.stderr
    return result.stdout


_FENCED = "```python\\nprint(1)\\n```\\n\\nmore text\\n"


def test_scripts_base64_waits_for_a_feed_on_another_thread() -> None:
    """``scripts_base64`` from a second thread while ``feed`` runs a callback finishes.

    ``feed`` holds the stream with the GIL released and takes the GIL back for the highlight
    callback. The reader asks for the scripts while the callback sleeps; it must wait for the
    stream without holding the GIL, or neither thread can go on.
    """
    out = _run_isolated(f"""
import threading, time
import _littlepress_answer_core as core
stream = core.AnswerStream("s", "c", 0.0, "markdown")
entered = threading.Event()
done = []

def highlight(code, language):
    entered.set()
    time.sleep(0.3)
    return None

def feed():
    stream.feed("{_FENCED}", 1.0, highlight)
    done.append("feed")

def read():
    entered.wait()
    stream.scripts_base64()
    done.append("scripts")

threads = [threading.Thread(target=feed), threading.Thread(target=read)]
for thread in threads:
    thread.start()
for thread in threads:
    thread.join()
print(",".join(sorted(done)))
""")
    assert out.strip() == "feed,scripts"


def test_a_callback_that_calls_back_into_its_own_stream_gets_an_error() -> None:
    """A callback calling ``feed``, ``finish`` or ``scripts_base64`` on the stream that is
    calling it raises ``RuntimeError``, where waiting for the lock would hang for good. The
    stream works normally afterwards, and an uncaught error leaves through ``feed``."""
    out = _run_isolated(f"""
import json
import _littlepress_answer_core as core
stream = core.AnswerStream("s", "c", 0.0, "markdown")
errors = []

def reenter(code, language):
    for name, call in (
        ("feed", lambda: stream.feed("x", 2.0)),
        ("finish", lambda: stream.finish()),
        ("scripts_base64", stream.scripts_base64),
    ):
        try:
            call()
        except RuntimeError as error:
            errors.append([name, str(error)])
    return None

stream.feed("{_FENCED}", 1.0, reenter)
assert json.loads(stream.finish()), "the stream still finishes"

other = core.AnswerStream("s2", "c", 0.0, "markdown")
try:
    other.feed("{_FENCED}", 1.0, lambda code, language: other.scripts_base64())
except RuntimeError as error:
    errors.append(["uncaught", str(error)])
other.scripts_base64()
print(json.dumps(errors))
""")
    errors = json.loads(out)
    assert [name for name, _message in errors] == ["feed", "finish", "scripts_base64", "uncaught"]
    assert all("already compiling on this thread" in message for _name, message in errors)
