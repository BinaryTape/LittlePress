import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { RelationshipGraph, type RelationshipGraphProgram } from "@littlepress/renderer-web/internal/relationship-graph";
import { exampleGraphProgram } from "../../src/playground/flow/widget/relationshipGraph/program";
import type { AegisArtifact } from "@littlepress/ui-foundation-contracts/aegis";

const query = new URLSearchParams(window.location.search);
const dense = query.has("dense");
const longLabel = "Gateway serving the equipment on the north side of the meeting room";
const render = `const points = state.graph.nodes.map((node,index)=>({id:node.id,x:120+index*240,y:120}));lp.graph.render(points,state.state_revision);`;
const sources: Record<string, string> = {
  loop: `lp.onState(state=>{if(state.selectedDeviceId==='A')while(true){};${render}});lp.onSelect(e=>lp.setOutput('selectedDeviceId',e.id,e.state_revision));`,
  scene: `lp.onState(state=>lp.graph.render([{id:'unknown',x:100,y:100}],state.state_revision));`,
  silent: `lp.onState(()=>{});`,
  escaped: '/*' + '\n'.repeat(600000) + '*/lp.onState(state=>{' + render + '});',
  isolated: `const escaped=globalThis.constructor.constructor('return this')();for(const name of ['fetch','document','window','XMLHttpRequest','WebSocket','RTCPeerConnection','navigator','WebAssembly'])if(typeof escaped[name]!=='undefined')throw Error('unexpected capability');lp.onState(state=>{${render}});`,
  flood: `lp.onState(state=>{for(let i=0;i<40;i++){${render}}});`,
  rejected: `lp.onState(async state=>{${render}await Promise.resolve();throw Error('callback failed');});`,
  readyUnavailable: `lp.ready().then(state=>{${render}throw Error('unhandled fault');});`,
  recovered: `lp.onState(async state=>{try{await Promise.reject(Error('handled fault'));}catch{}${render}});`,
};
function GraphCase({ name }: { name: string }) {
  const [long, setLong] = useState(false);
  const [selected, setSelected] = useState<string | null>(dense ? "1" : "A");
  const [note, setNote] = useState("");
  const [reads, setReads] = useState(0);
  const [program, setProgram] = useState<RelationshipGraphProgram | null>(null);
  useEffect(() => {
    let active = true;
    void (async () => {
      const base = exampleGraphProgram();
      const scenario = query.get('scenario') ?? '';
      const artifact = structuredClone(base.artifact) as AegisArtifact;
      const sourceText = sources[scenario];
      const bytes = sourceText ? new TextEncoder().encode(sourceText) : null;
      let next: AegisArtifact = artifact;
      if (bytes) {
        const digest = await crypto.subtle.digest('SHA-256', bytes);
        const sha256 = [...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
        next = { ...artifact, source: { ...artifact.source, size_bytes: bytes.length, sha256 } };
      }
      if (scenario === 'version') next = { ...artifact, runtime: { ...artifact.runtime, version: 'unsupported' } };
      if (scenario === 'permission') next = { ...artifact, required_actions: ['device.open'] };
      if (scenario === 'hash') next = { ...artifact, source: { ...artifact.source, sha256: '0'.repeat(64) } };
      if (!active) return;
      setProgram({ ...base, artifact: next, policy: { ...base.policy, enabled: scenario !== 'disabled' },
        async readSource(key, options) { setReads(count=>count+1); return bytes ?? base.readSource(key, options); },
      });
    })();
    return () => { active = false; };
  }, []);
  const data = useMemo(() => dense ? { nodes: Array.from({ length: 24 }, (_, index) => ({ id: String(index + 1), label: `Device ${index + 1}` })), edges: Array.from({ length: 23 }, (_, index) => ({ from: "1", to: String(index + 2) })) } : ({ nodes: [{ id: "A", label: long ? longLabel : "Gateway A" }, { id: "B", label: "Sensor B" }, { id: "C", label: "Sensor C" }], edges: [{ from: "A", to: "B" }, { from: "A", to: "C" }] }), [long]);
  return <section aria-label={name}>
    <button style={{ minHeight: 44 }} onClick={() => setLong(value => !value)}>Change graph labels</button>
    <label>Selected device<select value={selected ?? ''} onChange={event => setSelected(event.target.value || null)}><option value="">No device</option>{data.nodes.map(node => <option key={node.id} value={node.id}>{node.label}</option>)}</select></label>
    <label>Notes<input value={note} onChange={event=>setNote(event.target.value)} /></label>
    <p role="status">Selected: {selected ?? 'none'}</p>
    <span data-source-reads>{reads}</span>
    {program ? <RelationshipGraph data={data} selectedId={selected} onSelect={setSelected} program={program} /> : null}
  </section>;
}
function GraphHost() {
  return <main style={{ maxWidth: 700, margin: "auto", font: "16px/1.5 system-ui", overflowWrap: "anywhere" }}>
    <h1>Relationship graph Host checks</h1>
    <GraphCase name="First graph" />
    {query.has('two') ? <GraphCase name="Second graph" /> : null}
  </main>;
}
createRoot(document.getElementById("root")!).render(<GraphHost />);
