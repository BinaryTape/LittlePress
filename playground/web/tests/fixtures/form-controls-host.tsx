import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { A2uiSurface } from "@littlepress/renderer-web/react";
import { readA2uiSurfaceState } from "@littlepress/renderer-web";
import "@littlepress/renderer-web/styles.css";
import artifact from "../../../../ui-foundation/surface/contracts/fixtures/renderer/form-controls.json";

function TestHost() {
  const [calls, setCalls] = useState(0);
  const [dark, setDark] = useState(false);
  const [pack, setPack] = useState("neutral");
  const [payload, setPayload] = useState("");
  const [details, setDetails] = useState(false);
  const [inputChanges, setInputChanges] = useState<{ fieldId: string; value: unknown }[]>([]);
  const state = readA2uiSurfaceState(artifact)!;
  if (new URLSearchParams(location.search).has("single-line")) {
    const note = Object.values(state.components).find(component => component.fieldId === "note")!;
    state.components = { ...state.components, [note.id]: { ...note, inputType: "text",
      ...(new URLSearchParams(location.search).has("integer") ? { validation: "integer" } : {}) } };
  }
  if (details && state.rootComponentId) {
    const root = state.components[state.rootComponentId];
    state.components = { ...state.components,
      [root.id]: { ...root, children: [...(root.children as string[]), "stream-details"] },
      "stream-details": { id: "stream-details", component: "lp.stack", children: ["stream-title", "stream-note"] },
      "stream-title": { id: "stream-title", component: "lp.text", role: "title", text: "Additional details" },
      "stream-note": { id: "stream-note", component: "lp.text", text: "The form stays usable while another section arrives." },
    };
  }
  return <>
    <button onClick={() => window.setTimeout(() => setDetails(true), 150)}>Stream details</button>
    <button onClick={() => setDark(value => !value)}>Toggle preview mode</button>
    <label>Style pack <select value={pack} onChange={event => setPack(event.target.value)}>{["neutral", "editorial", "minimal", "system", "m3"].map(id => <option key={id}>{id}</option>)}</select></label>
    <output aria-label="Host calls">{calls}</output>
    <output aria-label="Host payload">{payload}</output>
    <output aria-label="Input changes">{JSON.stringify(inputChanges)}</output>
    <A2uiSurface state={state} pack={pack} mode={dark ? "dark" : "light"} onInputChange={change => {
      setInputChanges(current => [...current, { fieldId: change.fieldId, value: change.value }]);
    }} actionHandler={{ canHandle: () => true, async execute({ action }) {
      setCalls(value => value + 1);
      setPayload(JSON.stringify(action.payload));
      await new Promise(resolve => setTimeout(resolve, 150));
      if (calls === 0) return { status: "failed", code: "temporary", message: "Submission failed. Try again.", retryable: true };
      return { status: "succeeded", message: "Saved" };
    } }}/>
  </>;
}

createRoot(document.getElementById("root")!).render(<TestHost/>);
