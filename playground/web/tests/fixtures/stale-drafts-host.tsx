import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { A2uiSurface, type A2uiActionHandler } from "@littlepress/renderer-web/react";
import { readA2uiSurfaceStateFromMessages } from "@littlepress/renderer-web";
import "@littlepress/renderer-web/styles.css";

type Option = { value: string; label: string; disabled?: boolean };

// One Host-written form per surface: a required choice group and its submit.
function surface(id: string, label: string, submitLabel: string, multiple: boolean, options: Option[], value: string | string[]) {
  return readA2uiSurfaceStateFromMessages([{ version: "v1.0", createSurface: {
    surfaceId: id,
    catalogId: "https://littlepress.ai/catalogs/base",
    components: [
      { id: "form", component: "lp.form", children: ["field"], submitLabel,
        submitAction: { event: { name: `${id}.confirm`, context: { value: { path: "/data/value" } } } } },
      { id: "field", component: "lp.choice-group", fieldId: "value", valuePath: "/data/value", label, required: true, multiple,
        options: { path: "/data/options" } },
    ],
    dataModel: { data: { value, options } },
  } }]);
}

const plan = surface("plan", "Plan", "Confirm plan", false, [{ value: "a", label: "Starter" }, { value: "b", label: "Team" }], "a");
// The Host withdraws Team and disables Starter, while its own value still holds Starter.
const planRefreshed = surface("plan", "Plan", "Confirm plan", false, [{ value: "a", label: "Starter", disabled: true }], "a");

function raw(id: string, components: Record<string, unknown>[], data: Record<string, unknown>) {
  return readA2uiSurfaceStateFromMessages([{ version: "v1.0", createSurface: {
    surfaceId: id, catalogId: "https://littlepress.ai/catalogs/base", components, dataModel: { data },
  } }]);
}
// Two forms whose fields share the fieldId "value"; the refresh withdraws Plus and disables Basic in form A.
const shared = (aOptions: Option[]) => raw("shared", [
  { id: "root", component: "lp.stack", children: ["fa", "fb"] },
  { id: "fa", component: "lp.form", children: ["a"], submitLabel: "Confirm A", submitAction: { event: { name: "a", context: { v: { path: "/data/a" } } } } },
  { id: "a", component: "lp.choice-group", fieldId: "value", valuePath: "/data/a", label: "Plan A", required: true, options: { path: "/data/aopts" } },
  { id: "fb", component: "lp.form", children: ["b"], submitLabel: "Confirm B", submitAction: { event: { name: "b", context: { v: { path: "/data/b" } } } } },
  { id: "b", component: "lp.choice-group", fieldId: "value", valuePath: "/data/b", label: "Plan B", required: true, options: { path: "/data/bopts" } },
], { a: "a1", aopts: aOptions, b: "x", bopts: [{ value: "x", label: "X" }, { value: "y", label: "Y" }] });
// The refresh removes the edited Name field, inside a form and outside any form.
const contact = (withName: boolean) => raw("contact", [
  { id: "f", component: "lp.form", children: withName ? ["n", "note"] : ["note"], submitLabel: "Send", submitAction: { event: { name: "send", context: { n: { path: "/data/n" } } } } },
  { id: "n", component: "lp.input-field", fieldId: "n", valuePath: "/data/n", value: { path: "/data/n" }, label: "Name" },
  { id: "note", component: "lp.input-field", fieldId: "note", valuePath: "/data/note", value: { path: "/data/note" }, label: "Note" },
], { n: "Host name", note: "" });
const loose = (withField: boolean) => raw("loose", [
  { id: "root", component: "lp.stack", children: withField ? ["nick", "save"] : ["save"] },
  { id: "nick", component: "lp.input-field", fieldId: "nick", valuePath: "/data/nick", value: { path: "/data/nick" }, label: "Nickname" },
  { id: "save", component: "lp.button", label: "Save nickname", action: { event: { name: "save", context: { nick: { path: "/data/nick" } } } } },
], { nick: "Host nick" });
function TestHost() {
  const [refreshed, setRefreshed] = useState(false);
  const [calls, setCalls] = useState(0);
  const [payload, setPayload] = useState("");
  const actionHandler: A2uiActionHandler = {
    canHandle: () => true,
    execute({ action }) {
      setCalls(value => value + 1);
      setPayload(JSON.stringify(action.payload));
      return { status: "succeeded", message: "Saved" };
    },
  };
  return <>
    <button onClick={() => setRefreshed(true)}>Host refresh</button>
    <output aria-label="Host calls">{calls}</output>
    <output aria-label="Host payload">{payload}</output>
    <A2uiSurface state={refreshed ? planRefreshed : plan} actionHandler={actionHandler}/>
    <A2uiSurface state={shared(refreshed ? [{ value: "a1", label: "Basic", disabled: true }] : [{ value: "a1", label: "Basic" }, { value: "a2", label: "Plus" }])} actionHandler={actionHandler}/>
    <A2uiSurface state={contact(!refreshed)} actionHandler={actionHandler}/>
    <A2uiSurface state={loose(!refreshed)} actionHandler={actionHandler}/>
  </>;
}

createRoot(document.getElementById("root")!).render(<TestHost/>);
