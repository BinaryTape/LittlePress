import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type {
  GenerateRequest,
  GenerationEvent,
  Generator,
  SurfaceArtifact,
} from "@littlepress/contracts";

import { createDshGenerateRequest, DshAdapter, type DshPresentationInput, type DshRendererWiring } from "../src/dsh.js";
import { HostBridge } from "../src/host.js";
import { artifact, collect, completed, request } from "./helpers.js";

class RecordingGenerator implements Generator {
  request: GenerateRequest | undefined;

  generate(input: GenerateRequest): AsyncIterable<GenerationEvent> {
    this.request = input;
    return (async function* () {
      yield completed();
    })();
  }
}

function dshInput(): DshPresentationInput {
  const base = request();
  return {
    requestId: base.request_id,
    question: base.question,
    answer: base.answer,
    data: base.data,
    instructions: base.instructions,
    actions: base.actions,
    locale: base.locale,
    footprint: base.footprint,
    state: base.state,
    chrome: base.chrome,
    renderTarget: base.render_target,
  };
}

test("DSH adapter uses the injected generator and wires actions", async () => {
    const selected = new RecordingGenerator();
    const handled: string[] = [];
    const rendered: SurfaceArtifact[] = [];
    const host = new HostBridge();
    host.register("reservation.slot.select", (event) => {
      handled.push(String(event.payload.item_id));
      return { accepted: true };
    });
    const renderer = {
      async render(value: SurfaceArtifact, wiring: DshRendererWiring) {
        rendered.push(value);
        await wiring.onAction({
          invocationId: "invoke_001",
          actionName: "reservation.slot.select",
          itemId: "slot_1945",
          payload: { item_id: "slot_1945" },
        });
      },
    };
    const adapter = new DshAdapter({
      generator: selected,
      host,
      renderer,
    });

    const events = await collect(adapter.present(dshInput()));

    assert.deepEqual(events.map((event) => event.event), ["completed"]);
    assert.deepEqual(selected.request?.data, request().data);
    assert.deepEqual(rendered, [artifact()]);
    assert.deepEqual(handled, ["slot_1945"]);
});

test("DSH adapter rejects missing material before generation", async () => {
  const input = dshInput();
  input.data = null;
  input.answer = " ";
  const adapter = new DshAdapter({
    generator: new RecordingGenerator(),
    host: new HostBridge(),
    renderer: { render() {} },
  });
  await assert.rejects(
    adapter.present(input)[Symbol.asyncIterator]().next(),
    /cannot form GenerateRequest/u,
  );
});

test("DSH request carries the Host component declarations it is given", () => {
  const fixture = JSON.parse(
    readFileSync(
      new URL("../../../ui-foundation/surface/contracts/fixtures/valid/generate-request-host-component.json", import.meta.url),
      "utf8",
    ),
  ) as GenerateRequest;

  const sent = createDshGenerateRequest({ ...dshInput(), data: fixture.data, actions: fixture.actions, renderTarget: fixture.render_target });

  assert.deepEqual(sent.render_target, fixture.render_target);
  assert.equal(sent.render_target.host_components?.[0]?.name, "host:acme.sku-group-buy");
});
