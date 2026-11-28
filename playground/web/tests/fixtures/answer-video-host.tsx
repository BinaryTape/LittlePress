import React from "react";
import { createRoot } from "react-dom/client";
import { readA2uiSurfaceStateFromMessages, type A2uiMessage } from "@littlepress/renderer-web";
import { A2uiSurface } from "@littlepress/renderer-web/react";
import "@littlepress/renderer-web/styles.css";
import fixture from "../../../../ui-foundation/surface/contracts/fixtures/renderer/answer-video.json";

const mode = new URLSearchParams(location.search).get("mode");
const messages = structuredClone(fixture.surface.messages);
const create = messages[0].createSurface;
if (mode === "streaming") create.dataModel.runtimeState.answerState = "streaming";
if (mode === "invalid-urls") {
  create.dataModel.data.clip.url = "http://media.example.test/room-tour";
  create.dataModel.data.clip.poster = "http://media.example.test/room-poster.webp";
}
const state = readA2uiSurfaceStateFromMessages(messages as unknown as A2uiMessage[])!;

createRoot(document.getElementById("root")!).render(
  <main style={{ maxWidth: 440, padding: 16 }}>
    <A2uiSurface state={state} pack="neutral" mode="light" actionHandler={{
      canHandle: ({ name }) => name === "openUrl" || (name === "playVideo" && mode !== "decline" && mode !== "invalid-urls"),
      execute({ action }) {
        document.body.dataset.event = JSON.stringify({ name: action.name, payload: action.payload });
        return { status: "succeeded" };
      },
    }}/>
  </main>,
);
