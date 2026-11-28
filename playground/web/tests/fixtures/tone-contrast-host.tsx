import React from "react";
import { createRoot } from "react-dom/client";

// Both samples use the installed complete renderer. The basic sample omits the table.
import { A2uiSurface } from "@littlepress/renderer-web/react";
import { readA2uiSurfaceStateFromMessages } from "@littlepress/renderer-web";
import "@littlepress/renderer-web/styles.css";
const complete = new URLSearchParams(location.search).get("styles") !== "foundation";

const tones = [["info", "info", "Scheduled", "Submitted"], ["positive", "circle-check", "On time", "Received"],
  ["warning", "triangle-alert", "Delayed", "Expiring"], ["danger", "circle-x", "Payment failed", "Missing"]] as const;
const icons = (row: string) => [
  { id: row, component: "LPStack_Default", axis: "horizontal", gap: "sm", align: "center", justify: "start", wrap: true, children: tones.map(([tone]) => `${row}_${tone}`) },
  ...tones.map(([tone, name]) => ({ id: `${row}_${tone}`, component: "LPIcon_Default", name, size: "md", tone, decorative: true })),
];
const table = complete ? [{
  id: "table", component: "ComparisonTable_Default", columns: [{ label: "Status" }],
  items: tones.map(([tone, , , cell]) => ({ label: tone, cells: [{ value: cell, tone }] })),
}] : [];

const messages = [{
  version: "v1.0",
  createSurface: {
    surfaceId: "surface.tone-contrast",
    catalogId: "https://littlepress.ai/catalogs/base",
    components: [
      { id: "root", component: "LPStack_Default", axis: "vertical", gap: "md", align: "stretch", justify: "start", wrap: false,
        children: ["page_icons", "tonal", "email", "button", "chips", ...table.map(item => item.id)] },
      ...icons("page_icons"),
      { id: "tonal", component: "LPCard_Default", tone: "tonal", children: ["card_icons"] },
      ...icons("card_icons"),
      { id: "email", component: "LPInputField_Default", label: "Email", valuePath: "/data/email", required: true, error: "This email is already registered" },
      { id: "button", component: "LPButton_Default", label: "Cancel order", intent: "danger", tapAction: { event: { name: "order.cancel", context: {} } } },
      { id: "chips", component: "LPStack_Default", axis: "horizontal", gap: "sm", align: "center", justify: "start", wrap: true, children: tones.map(([tone]) => `chip_${tone}`) },
      ...tones.map(([tone, , label]) => ({ id: `chip_${tone}`, component: "LPChip_Default", label, tone })),
      ...table,
    ],
    dataModel: { data: { email: "ana@example.com" } },
  },
}];
const state = readA2uiSurfaceStateFromMessages(messages as never);

createRoot(document.getElementById("root")!).render(<div style={{ display: "flex", flexWrap: "wrap", gap: 16, alignItems: "flex-start" }}>
  {(["light", "dark", "system"] as const).map(mode => (
    <div key={mode} data-host-mode={mode} style={{ width: 360, maxWidth: "100%" }}>
      <A2uiSurface state={state} pack="neutral" mode={mode}/>
    </div>
  ))}
</div>);
