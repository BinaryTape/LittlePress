#!/usr/bin/env python3
"""Launch the Atlas Lab backend, preserving the existing local startup command.

Usage: uv run --directory atlas/retrieval python ../catalog/serve.py [port]
"""

import os
from pathlib import Path
import shutil
import sys


if __name__ == "__main__":
    node = shutil.which("node")
    if node is None:
        sys.exit("Atlas Lab requires Node.js, the same runtime used by Atlas export tools.")
    server = Path(__file__).resolve().parent / "server" / "server.mjs"
    # Replace the launcher so existing process supervision still stops one process.
    os.execv(node, [node, str(server), *sys.argv[1:]])
