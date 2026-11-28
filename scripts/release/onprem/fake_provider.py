"""A stand-in for Chat Completions, for scripts/check-onprem-live.sh. Standard library only.

It answers `/chat/completions` with one fixed report (the
file given as --answer) and counts every model call. `POST /control` with
`{"mode": "answer"}` or `{"mode": "fail"}` switches between answering and an HTTP 500 whose
body echoes the API key it was sent, so the check can prove the key never reaches a partner;
`GET /control` reads the count.
"""

from __future__ import annotations

import argparse
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

PIECE = 400


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8090)
    parser.add_argument("--answer", type=Path, required=True)
    arguments = parser.parse_args()
    answer = arguments.answer.read_text(encoding="utf-8")
    state: dict[str, Any] = {"mode": "answer", "calls": 0}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args: Any) -> None:
            pass

        def _json(self, status: int, body: object) -> None:
            payload = json.dumps(body).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def do_GET(self) -> None:  # noqa: N802 - the http.server name
            self._json(200, state)

        def do_POST(self) -> None:  # noqa: N802 - the http.server name
            body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
            if self.path == "/control":
                state["mode"] = json.loads(body)["mode"]
                self._json(200, state)
                return
            state["calls"] += 1
            if state["mode"] == "fail":
                key = self.headers.get("Authorization", "").removeprefix("Bearer ")
                self._json(500, {"error": {"code": 500, "message": f"Internal error for key {key}"}})
                return
            if not self.path.endswith("/chat/completions"):
                self._json(404, {"error": "expected /chat/completions"})
                return
            usage = {"prompt_tokens": len(body) // 4, "completion_tokens": len(answer) // 4}
            if not json.loads(body).get("stream"):
                self._json(200, {
                    "choices": [{"message": {"content": answer}, "finish_reason": "stop"}],
                    "usage": usage,
                })
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            for start in range(0, len(answer), PIECE):
                chunk = {"choices": [{"delta": {"content": answer[start : start + PIECE]}}]}
                self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode("utf-8"))
                self.wfile.flush()
            finished = {"choices": [{"delta": {}, "finish_reason": "stop"}]}
            self.wfile.write(f"data: {json.dumps(finished)}\n\n".encode("utf-8"))
            self.wfile.write(f"data: {json.dumps({'choices': [], 'usage': usage})}\n\n".encode("utf-8"))
            self.wfile.write(b"data: [DONE]\n\n")

    ThreadingHTTPServer(("0.0.0.0", arguments.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
