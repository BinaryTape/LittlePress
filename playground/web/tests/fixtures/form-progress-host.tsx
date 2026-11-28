import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { A2uiSurface } from "@littlepress/renderer-web/react";
import { readA2uiSurfaceStateFromMessages } from "@littlepress/renderer-web";
import "@littlepress/renderer-web/styles.css";
import fixture from "../../../../ui-foundation/surface/contracts/fixtures/renderer/form-progress.json";

// The shared LP-MDX form with `progress`, drawn by the public renderer with no backend or model.
// `?streaming` keeps the answer streaming; `?zh` draws it with a Chinese surface locale.
const search = new URLSearchParams(location.search);
const messages = structuredClone(fixture.messages) as Parameters<typeof readA2uiSurfaceStateFromMessages>[0];
const create = (messages[0] as { createSurface: { dataModel: { runtimeState: { answerState: string } }; metadata?: unknown } }).createSurface;
if (search.has("streaming")) create.dataModel.runtimeState.answerState = "streaming";
if (search.has("zh")) create.metadata = { extensions: { littlepress: { locale: "zh-CN" } } };
const state = readA2uiSurfaceStateFromMessages(messages)!;

function TestHost() {
  const [calls, setCalls] = useState(0);
  const [payload, setPayload] = useState("");
  return <main style={{ maxWidth: 560, padding: 16 }}>
    <output aria-label="Host calls">{calls}</output>
    <output aria-label="Host payload">{payload}</output>
    <A2uiSurface state={state} actionHandler={{ canHandle: () => true, async execute({ action }) {
      setCalls(value => value + 1);
      setPayload(JSON.stringify(action.payload));
      return { status: "succeeded", message: "Registered" };
    } }}/>
  </main>;
}

createRoot(document.getElementById("root")!).render(<TestHost/>);
