import {
  CONTRACT_VERSION,
  type GenerateRequest,
  type GenerationEvent,
  type Generator,
  type SurfaceArtifact,
} from "@littlepress/ui-foundation-contracts";

import { DshAdapter, HostBridge } from "../src/index.js";

const artifact: SurfaceArtifact = {
  contract_version: CONTRACT_VERSION,
  artifact_id: "artifact_sample_001",
  request_id: "req_sample_001",
  run_id: "run_sample_001",
  surface_id: "surface_sample_001",
  revision: 0,
  protocol: {
    version: "v1.0",
    schema: "agent_to_renderer",
    schema_commit: "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
    media_type: "application/a2ui+json",
  },
  catalog: { id: "https://littlepress.ai/catalogs/base", version: "0.1" },
  messages: [{
    version: "v1.0",
    createSurface: {
      surfaceId: "surface_sample_001",
      catalogId: "https://littlepress.ai/catalogs/base",
      sendDataModel: true,
      components: [{ id: "root", component: "lp.text", text: { path: "/data/title" } }],
      dataModel: { data: { title: "Dinner at 19:45" } },
    },
  }],
  source: { id: "sample.generator", version: "0.1" },
};

const generator: Generator = {
  generate(request: GenerateRequest): AsyncIterable<GenerationEvent> {
    return (async function* () {
      yield {
        contract_version: CONTRACT_VERSION,
        event: "completed",
        request_id: request.request_id,
        run_id: artifact.run_id,
        sequence: 0,
        stage: "complete",
        artifact,
      };
    })();
  },
};

const host = new HostBridge();
host.register("reservation.slot.select", (event) => ({
  accepted: true,
  itemId: event.payload.item_id,
}));

const adapter = new DshAdapter({
  generator,
  host,
  renderer: {
    async render(surface, wiring) {
      console.log("render", surface.surface_id, surface.messages);
      console.log("receipt", await wiring.onAction({
        invocationId: "invoke_sample_001",
        actionName: "reservation.slot.select",
        itemId: "slot_1945",
        payload: { item_id: "slot_1945" },
      }));
    },
  },
});

for await (const event of adapter.present({
  requestId: "req_sample_001",
  question: "Find a dinner slot for two.",
  instructions: "Show a dinner slot and let the user choose it.",
  data: { title: "Dinner at 19:45", items: [{ id: "slot_1945", title: "19:45" }] },
  actions: {
    allowed: [{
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
    }],
    required: ["reservation.slot.select"],
  },
  locale: "en-SG",
  footprint: "medium",
  state: "success",
  chrome: { frame: "card", section_dividers: "subtle", item_dividers: "inset" },
  renderTarget: {
    protocol: "a2ui",
    protocol_version: "1.0",
    catalog: artifact.catalog,
    capabilities: [],
  },
})) {
  console.log("event", event.event);
}
