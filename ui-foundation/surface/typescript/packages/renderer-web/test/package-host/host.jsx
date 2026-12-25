import React from "react";
import { createRoot } from "react-dom/client";
import {
  readA2uiSurfaceStateFromMessages,
  rendererCatalogId,
  rendererCatalogVersion,
} from "@littlepress/web";
import { A2uiSurface, LittlePressAppearance, LittlePressReportPage } from "@littlepress/web/react";
import "@littlepress/web/styles.css";

window.hostActions = [];

const messages = (surfaceId, components, data = {}) => [{
  version: "v1.0",
  createSurface: {
    surfaceId,
    catalogId: rendererCatalogId,
    catalogVersion: rendererCatalogVersion,
    components,
    dataModel: { data },
  },
}];
const create = (...surface) => readA2uiSurfaceStateFromMessages(messages(...surface));

const widget = create("surface.package-widget", [
  { id: "widget", component: "LPStack_Default", axis: "vertical", gap: "md", align: "stretch", justify: "start", wrap: false, children: ["metrics", "chart", "action"] },
  { id: "metrics", component: "MetricStrip_MetricRow", heading: "Weekly health", items: [
    { label: "Revenue", value: 12840, emphasis: "primary" },
    { label: "Orders", value: 418 },
  ] },
  { id: "chart", component: "InsightChart_BarChart", title: "Orders by day", items: [
    { day: "Mon", orders: 178 },
    { day: "Tue", orders: 240 },
  ], labelField: "day", seriesFields: ["orders"], seriesLabels: ["Orders"] },
  { id: "action", component: "LPButton_Default", itemId: "widget-7", label: "Open details", intent: "accent", tapAction: { event: {
    name: "report.open",
    context: {
      document_id: "report-42",
      _littlepress: { handler: "host", risk: "low", loadingBehavior: "component", invokesModel: false },
    },
  } } },
]);

const report = create("surface.package-report", [
  { id: "report", component: "LPStack_Default", axis: "vertical", gap: "md", align: "stretch", justify: "start", wrap: false, children: ["comparison", "steps"] },
  { id: "comparison", component: "ComparisonTable_Default", label: "Channel comparison", columns: [
    { label: "Current", unit: "SGD" },
    { label: "Previous", unit: "SGD" },
  ], items: [
    { label: "Direct", cells: [{ value: 8420 }, { value: 7790 }] },
    { label: "Partners", cells: [{ value: 4420 }, { value: 4680 }] },
  ] },
  { id: "steps", component: "BenefitList_StepFlow", headline: "Review path", items: [
    { label: "Collect", detail: "Inputs received", state: "done" },
    { label: "Verify", detail: "Check source totals", state: "current" },
    { label: "Publish", detail: "Share the approved report", state: "pending" },
  ] },
]);


// A calculation surface: the fixture the React 18 replay loop broke on. Ten units at CNY 29.00
// shows 290.00; typing 42 must keep the card and show 1218.00 instead of unmounting it.
const quote = create("surface.package-quote", [
  { id: "root", component: "LPStack_Default", axis: "vertical", gap: "md", align: "stretch",
    justify: "start", wrap: false, children: ["quantity", "total"] },
  { id: "quantity", component: "LPInputField_Default", fieldId: "quantity",
    valuePath: "/data/quantity", value: { path: "/data/quantity" }, label: "Quantity",
    inputType: "text", validation: "integer", required: true, min: "1", max: "9999" },
  { id: "total", component: "LPStat_Default", label: "Total", value: {
    call: "formatMoney", args: {
      minor: { call: "multiply", args: {
        left: { path: "/data/unit" },
        right: { call: "parseInteger", args: { value: { path: "/data/quantity" } } },
      } },
      currency: { path: "/data/currency" },
    },
  } },
], { quantity: "10", unit: 2900, currency: "CNY" });

// A table wider than a 390px phone column, with IDs above 2^53 kept as strings: the cells must
// wrap rather than clip a digit, and the scroller must draw a bar that takes up space.
const wide = create("surface.package-wide-table", [
  { id: "orders", component: "ComparisonTable_Default", label: "Stock alerts", columns: [
    { label: "SKU" }, { label: "Stock" }, { label: "Days of cover" }, { label: "Inbound" },
  ], items: [
    { label: "Phone 12GB+256GB", cells: [{ value: "9007199254741100" }, { value: 1840 }, { value: 1.3 }, { value: "2026-11-19" }] },
    { label: "Wireless earbuds", cells: [{ value: "9007199254741149" }, { value: 2310 }, { value: 4.2 }, { value: "Not provided" }] },
  ] },
]);

// What scrolls, hides or is dark on screen, for the print check: a second tab and a wide table.
const paper = create("surface.package-print", [
  { id: "report", component: "LPStack_Default", axis: "vertical", gap: "md", align: "stretch", justify: "start", wrap: false, children: ["title", "tabs"] },
  { id: "title", component: "LPText_Default", role: "title", text: "Plans" },
  { id: "tabs", component: "LPTabs_Default", labels: ["Monthly", "Yearly"], initialIndex: 0, children: ["monthly", "yearly"] },
  { id: "monthly", component: "LPText_Default", role: "body", text: "The monthly plan costs $20." },
  { id: "yearly", component: "ComparisonTable_Default", label: "Yearly plans", columns: [
    { label: "Seats" }, { label: "Storage" }, { label: "Projects" }, { label: "Support" }, { label: "Price" },
  ], items: [
    { label: "Team", cells: [{ value: 10 }, { value: "500 GB" }, { value: 40 }, { value: "Weekdays" }, { value: "$200" }] },
    { label: "Company", cells: [{ value: 100 }, { value: "10 TB" }, { value: 900 }, { value: "Every day" }, { value: "$1,900" }] },
  ] },
]);

// What the Report API returns, as far as the page reads it.
const wholeReport = {
  title: "Sales are up, profit is down",
  question: "How did the shops do this week?",
  issues: [{ kind: "missing_evidence", message: "Profit is not split by shop." }],
  sections: [
    { id: "sales", title: "Sales", target: { surface_id: "surface.package-document", component_id: "sales-title" } },
    { id: "profit", title: "Profit", target: { surface_id: "surface.package-document", component_id: "profit-title" } },
  ],
  sources: [{ id: "tills", label: "Shop tills", mock: true }],
  body: { messages: messages("surface.package-document", [
    { id: "root", component: "LPStack_Default", axis: "vertical", gap: "md", align: "stretch", justify: "start", wrap: false, children: ["sales-title", "sales", "profit-title", "profit"] },
    { id: "sales-title", component: "LPText_Default", role: "title", text: "Sales" },
    { id: "sales", component: "LPText_Default", role: "body", text: "The three shops sold $132,600." },
    { id: "profit-title", component: "LPText_Default", role: "title", text: "Profit" },
    { id: "profit", component: "LPText_Default", role: "body", text: "Gross profit was $41,800." },
  ]) },
};

function Host() {
  const actionHandler = {
    canHandle() { return true; },
    execute(invocation) {
      window.hostActions.push(invocation.action);
      return { status: "succeeded", message: "The test Host received the action." };
    },
  };
  return <>
    <section data-host-surface="widget"><A2uiSurface state={widget} mode="light" layout="flow" actionHandler={actionHandler} /></section>
    <section data-host-surface="quote"><A2uiSurface state={quote} mode="light" layout="flow" actionHandler={actionHandler} /></section>
    <section data-host-surface="report"><A2uiSurface state={report} mode="light" layout="flow" actionHandler={actionHandler} /></section>
    <section data-host-surface="print" style={{ width: 390 }}><A2uiSurface state={paper} mode="dark" layout="flow" actionHandler={actionHandler} /></section>
    <section data-host-surface="report-page"><LittlePressAppearance colorMode="dark"><LittlePressReportPage report={wholeReport} actionHandler={actionHandler} /></LittlePressAppearance></section>
    <section data-host-surface="wide" style={{ width: 390 }}><A2uiSurface state={wide} mode="light" layout="flow" actionHandler={actionHandler} /></section>
  </>;
}

createRoot(document.getElementById("root")).render(<Host />);
window.packageHostReady = true;
