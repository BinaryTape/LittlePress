import type {
  GenerateRequest,
  GenerationEvent,
  SurfaceArtifact,
} from "@littlepress/ui-foundation-contracts";

export function request(): GenerateRequest {
  return {
    contract_version: "1.0",
    request_id: "req_dsh_001",
    question: "Find a table for two.",
    instructions: "Show available times and let the user choose one.",
    data: { title: "Available", items: [{ id: "slot_1945", title: "19:45" }] },
    actions: {
      allowed: [
        {
          name: "reservation.slot.select",
          label: "Choose time",
          risk: "low",
          loading_behavior: "component",
          invokes_model: false,
          payload_schema: {
            type: "object",
            properties: { item_id: { type: "string" } },
            required: ["item_id"],
            additionalProperties: false,
          },
          payload_bindings: { item_id: { source: "item", path: "/id" } },
        },
      ],
      required: ["reservation.slot.select"],
    },
    locale: "en-SG",
    footprint: "medium",
    state: "success",
    chrome: { frame: "card", section_dividers: "subtle", item_dividers: "inset" },
    render_target: {
      protocol: "a2ui",
      protocol_version: "1.0",
      catalog: { id: "https://littlepress.ai/catalogs/base", version: "0.1" },
      capabilities: [],
    },
  };
}

export function artifact(): SurfaceArtifact {
  return {
    contract_version: "1.0",
    artifact_id: "artifact_dsh_001",
    request_id: "req_dsh_001",
    run_id: "run_dsh_001",
    surface_id: "surface_dsh_001",
    revision: 0,
    protocol: {
      version: "v1.0",
      schema: "agent_to_renderer",
      schema_commit: "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
      media_type: "application/a2ui+json",
    },
    catalog: { id: "https://littlepress.ai/catalogs/base", version: "0.1" },
    messages: [
      {
        version: "v1.0",
        createSurface: {
          surfaceId: "surface_dsh_001",
          catalogId: "https://littlepress.ai/catalogs/base",
          sendDataModel: true,
          components: [
            { id: "root", component: "lp.stack", children: ["title"] },
            { id: "title", component: "lp.text", text: { path: "/data/title" } },
          ],
          dataModel: { data: { title: "Available" } },
        },
      },
    ],
    source: { id: "littlepress.foundation", version: "0.0.1" },
  };
}

export function started(sequence = 0): GenerationEvent {
  return {
    contract_version: "1.0",
    event: "started",
    request_id: "req_dsh_001",
    run_id: "run_dsh_001",
    sequence,
    stage: "start",
  };
}

export function completed(sequence = 1): GenerationEvent {
  return {
    contract_version: "1.0",
    event: "completed",
    request_id: "req_dsh_001",
    run_id: "run_dsh_001",
    sequence,
    stage: "complete",
    artifact: artifact(),
  };
}

export async function collect<T>(values: AsyncIterable<T>): Promise<T[]> {
  const result: T[] = [];
  for await (const value of values) result.push(value);
  return result;
}
