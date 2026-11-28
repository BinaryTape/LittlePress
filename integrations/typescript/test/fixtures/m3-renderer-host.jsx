import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { readA2uiSurfaceState } from "@littlepress/renderer-web";
import { A2uiSurface } from "@littlepress/renderer-web/react";
import "@littlepress/renderer-web/styles.css";

const root = createRoot(document.getElementById("root"));
window.m3Actions = [];
window.m3Render = (artifact) => {
  window.m3Actions = [];
  root.render(createElement(A2uiSurface, {
    state: readA2uiSurfaceState(artifact), layout: "flow", frame: "card",
    actionHandler: {
      canHandle() { return true; },
      execute(invocation) {
        window.m3Actions.push(invocation.action);
        return { status: "succeeded", message: "The test Host received the action." };
      },
    },
  }));
};
window.m3Ready = true;
