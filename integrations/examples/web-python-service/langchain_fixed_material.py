"""Run one optional LangChain Report node with fixed material and no second service."""

from __future__ import annotations

import asyncio
import json
import os

from littlepress_integrations import CloudReportClient
from littlepress_integrations.langchain import report_node


async def main() -> None:
    base_url = os.environ["LITTLEPRESS_API_BASE_URL"]
    token = os.environ["LITTLEPRESS_API_TOKEN"]
    client = CloudReportClient(base_url=base_url, api_token=token, engine="offline")
    node = report_node(
        client,
        question="How did the support queue change today?",
        locale="en",
        data={"opened": 12, "resolved": 15, "waiting": 7},
    )
    result = await node({}, {"configurable": {"thread_id": "fixed-material-example"}})
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    asyncio.run(main())
