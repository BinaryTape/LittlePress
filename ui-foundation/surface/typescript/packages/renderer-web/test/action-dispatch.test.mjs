import assert from "node:assert/strict";
import test from "node:test";
import { actionRevisionOf, actionScope, createActionSession, readActionOutcome } from "../src/controls/actionDispatch.ts";
import { actionHandler } from "../src/core/context.ts";

const action = {kind:"event",name:"ticket.escalate",payload:{ticket_id:"T-1"},metadata:{loadingBehavior:"component"},surfaceId:"one",componentId:"button",component:"lp.button"};
const context = {state:{components:{button:{id:"button",component:"lp.button"},card:{id:"card",component:"lp.card"}}},binding:{dataModel:{},itemPointer:null},ancestors:["card"],onAction(){throw Error("legacy must not run");}};
const tick = () => new Promise(resolve => setImmediate(resolve));
function host(execute, query) { return { canHandle: () => true, execute, canQuery: () => Boolean(query), query }; }
function deferred() { let resolve, reject; const promise = new Promise((yes,no) => {resolve=yes;reject=no;}); return {promise,resolve,reject}; }

test("only explicit valid outcomes confirm completion", () => {
  for (const value of [undefined,null,true,{accepted:true},{status:"succeeded",value:1},{status:"failed",code:"x",message:"No"},{status:"cancelled",retryable:true}]) assert.deepEqual(readActionOutcome(value),{status:"unknown"});
  for (const value of [{status:"succeeded",message:"Completed."},{status:"cancelled"},{status:"unknown"},{status:"failed",code:"denied",message:"Not allowed.",retryable:false}]) assert.deepEqual(readActionOutcome(value),value);
  assert.deepEqual(readActionOutcome({get status(){throw Error("bad getter");}}),{status:"unknown"});
});

test("sync takeover reserves operation before Host code and leaves other actions independent", async () => {
  const work=deferred(); let calls=0; let session;
  session=createActionSession(() => host(({action: received}) => {calls++;session.dispatch(received,context);return work.promise;}),()=>{});
  session.dispatch(action,context);session.dispatch(action,context);
  assert.equal(calls,1); assert.equal(session.blocked(action),true);
  assert.equal(session.blocked({...action,componentId:"other"}),false);
  assert.deepEqual(session.records.values().next().value.action.payload,{ticket_id:"T-1"});
  work.resolve({status:"failed",code:"busy",message:"Try later.",retryable:true}); await tick();
  assert.equal(session.blocked(action),false);
});

test("decline and no handler are unavailable; malformed routing and exceptions never execute", async () => {
  for (const handler of [undefined,{canHandle:()=>false,execute(){assert.fail("declined execution");}}]) {
    const session=createActionSession(()=>handler,()=>{});session.dispatch(action,context);await tick();
    assert.equal([...session.records.values()][0].outcome.status,"failed");
  }
  for (const canHandle of [()=>undefined,()=>null,()=>{throw Error("routing error");},async()=>true,()=>Promise.reject(Error("routing rejected"))]) {
    const session=createActionSession(()=>({canHandle,execute(){assert.fail("invalid routing executed");}}),()=>{});
    session.dispatch(action,context);await tick();assert.deepEqual([...session.records.values()][0].outcome,{status:"unknown"});
  }
  for (const execute of [()=>{throw Error("after side effect");},()=>Promise.reject(Error("lost response")),()=>({accepted:false})]) {
    const session=createActionSession(()=>host(execute),()=>{});session.dispatch(action,context);await tick();
    assert.deepEqual([...session.records.values()][0].outcome,{status:"unknown"});assert.equal(session.blocked(action),true);
  }
});

test("unknown queries original receipt once without dispatch, and query rejection stays unknown", async () => {
  let calls=0,queries=0; const query=deferred();
  const session=createActionSession(()=>host(()=>{calls++;return {status:"unknown"};},()=>{queries++;return queries===1?query.promise:{status:"succeeded",message:"Completed."};}),()=>{});
  session.dispatch(action,context);await tick();const [record]=session.records.values();
  session.dispatch(action,context);session.recover(record.key);session.recover(record.key);
  assert.equal(calls,1);assert.equal(queries,1);assert.equal(record.querying,true);
  query.reject(Error("offline"));await tick();assert.deepEqual(record.outcome,{status:"unknown"});assert.equal(record.querying,false);
  session.recover(record.key);await tick();assert.equal(record.outcome.status,"succeeded");assert.equal(calls,1);
});

test("late execution and recovery results cannot update a disposed revision", async () => {
  for (const recovery of [false,true]) {
    const work=deferred();let updates=0;
    const session=createActionSession(()=>host(()=>recovery?{status:"unknown"}:work.promise,()=>work.promise),()=>updates++);
    session.dispatch(action,context);await tick();const [record]=session.records.values();
    if (recovery) session.recover(record.key);
    session.dispose();const previous=updates;work.resolve({status:"succeeded",message:"Completed."});await tick();assert.equal(updates,previous);assert.notEqual(record.outcome?.status,"succeeded");
  }
});

test("button and row handlers share dispatch while stale drafts keep pausing actions", async () => {
  let calls=0;const session=createActionSession(()=>host(()=>{calls++;return {status:"unknown"};}),()=>{});
  const ctx={...context,actionSession:session};const component={id:"button",component:"lp.button"};const wire={event:{name:"ticket.escalate",context:{}}};
  actionHandler(wire,component,ctx)();await tick();assert.equal(calls,1);assert.equal(actionHandler(wire,component,ctx).disabled,true);
  assert.equal(actionHandler({event:{name:"save",context:{id:{path:"/data/id"}}}},component,{...ctx,blockedInputPaths:new Set(["/data/id"])}),undefined);
});

test("container scope uses ancestor location rather than nested row pointer", () => {
  const session=createActionSession(()=>host(()=>({status:"succeeded",message:"Completed."})),()=>{});
  session.dispatch({...action,metadata:{loadingBehavior:"container"}}, {...context,binding:{...context.binding,itemPointer:"/data/items/2"},actionScopes:{card:actionScope("card",null)}});
  assert.equal([...session.records.values()][0].scope,actionScope("card",null));
});

test("input echoes retain execution feedback while replacement objects invalidate it", () => {
  const state={surfaceId:"one",deleted:false,components:{input:{valuePath:"/data/email"}},rendererHints:{},releaseManifest:null,dataModel:{data:{ticket_id:"T-1",email:"a"}}};
  assert.equal(actionRevisionOf({...state,sourceRevision:"artifact:0"}),actionRevisionOf({...state,sourceRevision:"artifact:0",dataModel:{data:{ticket_id:"T-1",email:"b"}}}));
  assert.notEqual(actionRevisionOf({...state,sourceRevision:"artifact:0"}),actionRevisionOf({...state,sourceRevision:"artifact:1"}));
  assert.notEqual(actionRevisionOf(state),actionRevisionOf({...state,dataModel:{data:{ticket_id:"T-2",email:"a"}}}));
});

test("artifact identity and non-input updates isolate late receipts while explicit input echoes do not", async () => {
  const {readA2uiSurfaceState, applyMessages}=await import("../src/index.ts");
  const messages=[{version:"v1.0",createSurface:{surfaceId:"one",catalogId:"base",components:[{id:"input",component:"lp.input-field",valuePath:"/data/id"}],dataModel:{data:{id:"T-1",version:1}}}}];
  const artifact={artifact_id:"a",revision:0,messages};
  const before=readA2uiSurfaceState(artifact);
  assert.notEqual(actionRevisionOf(before),actionRevisionOf(readA2uiSurfaceState({...artifact,revision:1})));
  assert.notEqual(actionRevisionOf(before),actionRevisionOf(readA2uiSurfaceState({...artifact,artifact_id:"b"})));
  const echo={version:"v1.0",updateDataModel:{surfaceId:"one",path:"/data/id",value:"T-2"}};
  assert.equal(actionRevisionOf(before),actionRevisionOf(readA2uiSurfaceState(artifact,[echo])));
  assert.notEqual(actionRevisionOf(before),actionRevisionOf(readA2uiSurfaceState({...artifact,messages:[{...messages[0],createSurface:{...messages[0].createSurface,dataModel:{data:{id:"T-2",version:1}}}}]})));
  assert.notEqual(actionRevisionOf(before),actionRevisionOf(readA2uiSurfaceState(artifact,[{version:"v1.0",updateDataModel:{surfaceId:"one",path:"/data/version",value:2}}])));
  assert.notEqual(actionRevisionOf(before),actionRevisionOf(applyMessages(before,[echo])));
});

test("busy rows and share buttons keep their original control and label", async () => {
  const {rendererRegistry}=await import("../dist/internal/dsh.js");
  const session=createActionSession(()=>host(()=>({status:"unknown"})),()=>{});
  const ctx={...context,actionSession:session,binding:{dataModel:{},itemPointer:null},layout:"flow"};
  const event={event:{name:"ticket.escalate",context:{}}};
  const row={id:"button",component:"lp.list-row",title:"Escalate ticket",tapAction:event};
  rendererRegistry[row.component](row,ctx).props.onClick();await tick();
  const pending=rendererRegistry[row.component](row,ctx);
  assert.equal(pending.type,"button");assert.equal(pending.props["aria-disabled"],true);
  const share=rendererRegistry.CtaBlock_ShareCta({id:"button",component:"CtaBlock_ShareCta",title:"Share",shareAction:event},ctx);
  assert.ok(share.props.children.at(-1),"Share button must remain mounted");
});

test("query preserves the invocation, input snapshot and original Host across handler changes", async () => {
  const clicked=structuredClone(action);let original, queried;let calls=0;
  let current=host(invocation=>{calls++;original=invocation;return {status:"unknown"};},invocation=>{queried=invocation;return {status:"succeeded",message:"Saved original"};});
  const session=createActionSession(()=>current,()=>{});session.dispatch(clicked,context);await tick();
  clicked.payload.ticket_id="T-2";
  current=host(()=>assert.fail("replacement executed"),()=>assert.fail("replacement queried"));
  const [record]=session.records.values();session.recover(record.key);await tick();
  assert.equal(queried,original);assert.ok(original.id);assert.deepEqual(queried.action.payload,{ticket_id:"T-1"});assert.equal(calls,1);
});

test("retry creates a new invocation while queries require explicit capability", async () => {
  const ids=[];const session=createActionSession(()=>host(invocation=>{ids.push(invocation.id);return {status:"failed",code:"busy",message:"Retry",retryable:true};}),()=>{});
  session.dispatch(action,context);await tick();session.dispatch(action,context);await tick();
  assert.equal(ids.length,2);assert.notEqual(ids[0],ids[1]);
  let queries=0;const noQuery=createActionSession(()=>({canHandle:()=>true,execute:()=>({status:"unknown"}),query(){queries++;}}),()=>{});
  noQuery.dispatch(action,context);await tick();const [record]=noQuery.records.values();noQuery.recover(record.key);
  assert.equal(record.queryable,false);assert.equal(queries,0);
});

test("invocation IDs work without secure-context randomUUID and invalid query capability never executes", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  const crypto = globalThis.crypto;
  try {
    Object.defineProperty(globalThis, "crypto", { configurable: true, value: { getRandomValues: crypto.getRandomValues.bind(crypto) } });
    let id;
    const session=createActionSession(()=>host(invocation=>{id=invocation.id;return {status:"cancelled"};}),()=>{});
    session.dispatch(action,context);await tick();
    assert.match(id,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  } finally { Object.defineProperty(globalThis, "crypto", descriptor); }
  for (const canQuery of [()=>true,()=>Promise.reject(Error("invalid asynchronous capability"))]) {
    const session=createActionSession(()=>({canHandle:()=>true,canQuery,execute(){assert.fail("invalid query capability executed business");}}),()=>{});
    session.dispatch(action,context);await tick();assert.deepEqual([...session.records.values()][0].outcome,{status:"unknown"});
  }
});
