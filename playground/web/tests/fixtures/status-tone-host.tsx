import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { A2uiSurface } from "@littlepress/renderer-web/react";
import { readA2uiSurfaceStateFromMessages, type A2uiMessage } from "@littlepress/renderer-web";
import "@littlepress/renderer-web/styles.css";
import fixture from "../../../../ui-foundation/surface/contracts/fixtures/renderer/status-tone.json";

// The surface every Foundation renderer runs for a bound status colour, and the data update a
// partner sends through `data-updates` when the status changes.
const created = fixture.refresh.messages as unknown as A2uiMessage[];
const update = fixture.refresh.update as unknown as A2uiMessage;

function TestHost() {
  const [refreshed, setRefreshed] = useState(false);
  const state = readA2uiSurfaceStateFromMessages(refreshed ? [...created, update] : created)!;
  return <>
    <button onClick={() => setRefreshed(true)}>Send data update</button>
    <div style={{ width: 360, padding: 16 }}>
      <A2uiSurface state={state} pack="neutral" mode="light"/>
    </div>
  </>;
}

createRoot(document.getElementById("root")!).render(<TestHost/>);
