"""Keep tests from selecting a real model or touching this machine's token.

Tests that need live generation inject settings for a local fake endpoint.

An app built without an explicit token generates one and keeps it in the data directory, so
every test process gets a data directory of its own and no inherited `LITTLEPRESS_TOKEN`.
"""

import os
import tempfile

for name in (
    "LITTLEPRESS_MODEL_BASE_URL", "LITTLEPRESS_MODEL", "LITTLEPRESS_MODEL_API_KEY",
    "LITTLEPRESS_MODEL_REASONING_EFFORT", "LITTLEPRESS_REPORT_MODEL", "LITTLEPRESS_REPORT_REASONING_EFFORT",
):
    os.environ.pop(name, None)
os.environ["LITTLEPRESS_ENV_FILE"] = "/dev/null"
os.environ.pop("LITTLEPRESS_SECRETS_DIR", None)
os.environ.pop("LITTLEPRESS_HOST", None)
os.environ.pop("LITTLEPRESS_TOKEN", None)
os.environ["LITTLEPRESS_DATA_DIR"] = tempfile.mkdtemp(prefix="littlepress-api-tests-")
