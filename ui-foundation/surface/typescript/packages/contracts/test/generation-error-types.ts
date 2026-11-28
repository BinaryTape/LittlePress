import type { GenerationError, GenerationErrorDetail, GenerationEvent } from "../src/index.js";

const detail: GenerationErrorDetail = {
  code: "invalid_prop",
  path: "/components/0/value",
  message: "The value must be a finite number.",
};

const error: GenerationError = {
  code: "validation",
  message: "The generated surface failed validation.",
  retryable: false,
  details: [detail],
};

const failedEvent: GenerationEvent = {
  contract_version: "1.0",
  event: "failed",
  request_id: "req_validation_001",
  run_id: "run_validation_001",
  sequence: 2,
  stage: "validation",
  error,
};

void failedEvent;
