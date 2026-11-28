import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { A2uiSurface } from "@littlepress/renderer-web/react";
import { readA2uiSurfaceStateFromMessages, type A2uiMessage } from "@littlepress/renderer-web";
import "@littlepress/renderer-web/styles.css";
import fixture from "../../../../ui-foundation/surface/contracts/fixtures/renderer/carousel.json";

// The answer every Foundation renderer draws for LP-MDX carousels and tappable images.
// `?streaming` shows it while the answer is still being written; `?width=` sets the column.
const params = new URLSearchParams(location.search);
const messages = structuredClone(fixture.messages) as unknown as A2uiMessage[];
// `?visible=3`: the hotel carousel asks for three cards side by side, which a wide column fits.
// `?unnamed`: the photo with a Host event has no alt text and no caption.
const components = (messages[0] as { createSurface: { components: Record<string, unknown>[] } }).createSurface.components;
if (params.get("visible")) components.find(c => c.id === "b2")!.visibleItems = Number(params.get("visible"));
if (params.has("unnamed")) components.find(c => c.id === "b6")!.alt = "";
if (params.has("streaming")) {
  (messages[0] as { createSurface: { dataModel: { runtimeState: { answerState: string } } } })
    .createSurface.dataModel.runtimeState.answerState = "streaming";
}

function TestHost() {
  const [events, setEvents] = useState<string[]>([]);
  const state = readA2uiSurfaceStateFromMessages(messages)!;
  return <>
    <output aria-label="Host events">{events.join("\n")}</output>
    <div style={{ width: Number(params.get("width") ?? 720), padding: 16 }}>
      <A2uiSurface state={state} pack="neutral" mode="light" actionHandler={{ canHandle: () => true, execute({ action }) {
        setEvents(current => [...current, `${action.name} ${JSON.stringify(action.payload)}`]);
        return { status: "succeeded" };
      } }}/>
    </div>
  </>;
}

createRoot(document.getElementById("root")!).render(<TestHost/>);
