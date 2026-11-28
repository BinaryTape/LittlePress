"""Generate reports from a running LittlePress service with the Python Report client.

`scripts/ci/check-m3-integration.sh` starts the Cloud service and runs this with its base URL.
Nothing here is faked: the request crosses HTTP, the offline engine writes and checks the
report, and the events come back over SSE. It covers what a partner's first integration
does: one report, the same report streamed section by section, and a request Cloud refuses.
"""

from __future__ import annotations

import asyncio
import sys
from uuid import uuid4

from littlepress_integrations import (
    CloudHttpError,
    CloudReportClient,
    ReportReady,
)

TOKEN = "m3-integration-token-0001"


def request(request_id: str, **overrides: object) -> dict[str, object]:
    body: dict[str, object] = {
        "request_id": request_id,
        "question": "How did each marketing channel do yesterday?",
        "locale": "en",
        "data": [
            {
                "tool": "get_channel_metrics",
                "arguments": {"date": "2026-10-11"},
                "result": {
                    "channels": [
                        {"channel": "Search", "spend": 12000, "leads": 340},
                        {"channel": "Social", "spend": 8000, "leads": 210},
                        {"channel": "Email", "spend": 1500, "leads": 95},
                    ]
                },
            },
            {
                "tool": "get_campaigns",
                "arguments": {"date": "2026-10-11"},
                "result": [{"id": "c-autumn", "name": "Autumn launch", "conversions": 120}],
            },
        ],
    }
    body.update(overrides)
    return body


async def main(base_url: str) -> None:
    reports = CloudReportClient(base_url=base_url, api_token=TOKEN, engine="offline")
    suffix = uuid4().hex[:8]

    outcome = await reports.generate(request(f"m3-report-{suffix}"))
    assert isinstance(outcome, ReportReady), outcome
    assert outcome.report["sections"], "the report has a table of contents"
    assert outcome.report["body"]["messages"], "the report has a compiled body"
    assert outcome.answer

    stages = [
        event.stage
        async for event in reports.stream(request(f"m3-report-stream-{suffix}"), partial_ui=True)
    ]
    assert stages[0] == "accepted" and stages[-1] == "completed", stages
    assert "streaming" in stages, "partial_ui=true shows sections while they are written"

    try:
        await reports.generate(request(f"m3-report-empty-{suffix}", data=None))
    except CloudHttpError as refused:
        assert refused.status == 422
        assert refused.error is not None
        assert [detail.code for detail in refused.error.details] == ["missing_material"]
    else:
        raise AssertionError("a request without material must be refused")


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1]))
    print("[check-m3-integration] Python Report client -> Cloud Report endpoints passed.")
