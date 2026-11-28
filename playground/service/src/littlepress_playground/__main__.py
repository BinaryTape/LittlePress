"""`python -m littlepress_playground [--host H] [--port P]`: start the service.

Listens on `--host`, else `LITTLEPRESS_HOST` (the variable the generation service reads too), else
127.0.0.1, and refuses any other address unless
`LITTLEPRESS_TOKEN` is set: the service holds the model keys, so serving it to other devices is
a deliberate choice that needs a token everyone can be given. (Started with `uvicorn` directly
instead, the service still refuses requests that arrive on another address without that token.)
"""

from __future__ import annotations

import argparse
import os
import sys

import uvicorn

from littlepress_playground.studio_token import TOKEN_ENV, is_loopback


HOST_ENV = "LITTLEPRESS_HOST"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m littlepress_playground")
    parser.add_argument("--host", default=os.environ.get(HOST_ENV, "").strip() or "127.0.0.1")
    parser.add_argument("--port", type=int, default=8200)
    args = parser.parse_args(argv)
    if not is_loopback(args.host) and not os.environ.get(TOKEN_ENV, "").strip():
        print(f"Set {TOKEN_ENV} to listen on {args.host}; without it Playground serves 127.0.0.1 only.", file=sys.stderr)
        return 2
    # A Report stream can stay open for minutes: give open streams time to end on shutdown.
    uvicorn.run(
        "littlepress_playground.main:app",
        host=args.host,
        port=args.port,
        timeout_graceful_shutdown=30,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
