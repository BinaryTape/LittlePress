import React from "react";
import { createRoot } from "react-dom/client";
import { readA2uiSurfaceStateFromMessages } from "@littlepress/renderer-web";
import { A2uiSurface } from "@littlepress/renderer-web/react";
import "@littlepress/renderer-web/styles.css";
import fixture from "../../../../ui-foundation/surface/contracts/fixtures/renderer/follow-up.json";

const mode = new URLSearchParams(location.search).get("mode");
const messages = structuredClone(fixture.surface.messages);
const surface = messages[0].createSurface;
if (mode === "streaming") surface.dataModel.runtimeState.answerState = "streaming";
if (mode === "body-only") {
  surface.components.pop();
  surface.components[0].children!.pop();
}
const state = readA2uiSurfaceStateFromMessages(messages as Parameters<typeof readA2uiSurfaceStateFromMessages>[0])!;

createRoot(document.getElementById("root")!).render(
  <main style={{ maxWidth: 440, padding: 16 }}>
    <A2uiSurface state={state} pack="neutral" mode="light" actionHandler={mode === "no-host" ? undefined : {
      canHandle: action => mode !== "decline" && action.name === fixture.event.name,
      execute({ action }) {
        document.body.dataset.event = JSON.stringify({ name: action.name, payload: action.payload });
        return { status: "succeeded", message: "Question selected" };
      },
    }}/>
  </main>,
);
