"""Emit a non-sensitive Report request using the version installed in the delivery image."""
from littlepress_generation import ReportGenerationRequest
from littlepress_foundation.contracts import CONTRACT_VERSION

request = ReportGenerationRequest.model_validate({
    "contract_version": CONTRACT_VERSION,
    "request_id": "installation.report",
    "question": "How did the channels perform yesterday?",
    "locale": "en",
    "data": [{"tool": "get_channel_metrics", "arguments": {"date": "2026-10-11"},
              "result": [{"channel": "Search", "leads": 340}, {"channel": "Social", "leads": 210}]}],
})
print(request.model_dump_json(exclude_none=True))
