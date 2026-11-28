import assert from "node:assert/strict";
import test from "node:test";
import { readA2uiSurfaceStateFromMessages } from "../src/index.ts";
import { readFile } from "node:fs/promises";
import { formSubmitIsEnabled } from "../src/controls/controlState.ts";
import { actionHandler, actionIsBlocked } from "../src/core/context.ts";
import { createInputDraft, discardStaleDrafts, formKeyOf, reconcileInputDrafts, renderedFieldKey, toggleAvailableChoice, validateControlValue } from "../src/controls/inputDrafts.ts";

function state(data, options = {}) {
  return readA2uiSurfaceStateFromMessages([{version:"v1.0",createSurface:{surfaceId:"draft.form",catalogId:"https://littlepress.ai/catalogs/base",components:[
    {id:"root",component:"lp.form",disabled: options.disabled ?? false,children: options.removed ? [] : ["email","note"],submitAction:{event:{name:"profile.save",context:{email:{path:"/data/"+(options.emailPath??"v0")}}}}},
    {id:"email",component:"lp.input-field",fieldId:"email",valuePath:"/data/"+(options.emailPath??"v0"),label:"Email",inputType:"email"},
    {id:"note",component:"lp.input-field",fieldId:"note",valuePath:"/data/v1",label:"Note",inputType:"text"},
  ],dataModel:{data}}}]);
}
const change = {surfaceId:"draft.form",componentId:"email",component:"lp.input-field",fieldId:"email",path:"/data/v0",value:"edited@example.com",valid:true,errorCode:null};
function saved(initial) {
  const draft = createInputDraft(initial,change);
  assert.ok(draft);
  return {[draft.key]:draft};
}

test("dirty fields keep their edit while untouched fields accept refresh values", () => {
  const drafts = saved(state({v0:"initial@example.com",v1:"Initial note"}));
  const reconciled = reconcileInputDrafts(state({v0:"updated@example.com",v1:"Updated note"}),drafts);
  assert.deepEqual(reconciled.dataModel,{data:{v0:"edited@example.com",v1:"Updated note"}});
  assert.deepEqual(reconciled.conflicts,[]);
});

test("field identity retains a draft when its runtime pointer is remapped", () => {
  const drafts = saved(state({v0:"initial@example.com",v1:"Initial note"}));
  const reconciled = reconcileInputDrafts(state({v2:"updated@example.com",v1:"Updated note"},{emailPath:"v2"}),drafts);
  assert.deepEqual(reconciled.dataModel,{data:{v2:"edited@example.com",v1:"Updated note"}});
  assert.deepEqual(reconciled.conflicts,[]);
});

test("removed or disabled edited fields retain a Host-readable draft and do not overwrite new data", () => {
  const drafts = saved(state({v0:"initial@example.com",v1:"Initial note"}));
  for (const options of [{removed:true},{disabled:true}]) {
    const reconciled = reconcileInputDrafts(state({v0:"updated@example.com",v1:"Updated note"},options),drafts);
    assert.deepEqual(reconciled.dataModel,{data:{v0:"updated@example.com",v1:"Updated note"}});
    assert.equal(reconciled.conflicts.length,1);
    assert.equal(reconciled.conflicts[0].change.value,"edited@example.com");
    assert.equal(reconciled.conflicts[0].change.fieldId,"email");
  }
  assert.deepEqual(reconcileInputDrafts(state({v0:"returned@example.com",v1:"Latest note"}),drafts).dataModel,{data:{v0:"edited@example.com",v1:"Latest note"}});
});

test("a mounted field stays editable without an initial value", () => {
  const drafts = saved(state({v0:"initial@example.com",v1:"Initial note"}));
  assert.equal(reconcileInputDrafts(state({v1:"Latest note"}),drafts).conflicts.length,0);
  assert.ok(createInputDraft(state({v1:"Latest note"}),change));
  assert.equal(createInputDraft(state({v0:"x",v1:"y"},{disabled:true}),change),null);
  assert.equal(createInputDraft(state({v0:"x",v1:"y"}),{...change,fieldId:"unknown"}),null);
});


test("duplicate field identities are refused instead of assigning an edit to either field", () => {
  const initial = state({v0:"initial@example.com",v1:"Note"});
  const drafts = saved(initial);
  const ambiguous = {...initial,components:{...initial.components,note:{...initial.components.note,fieldId:"email"}}};
  assert.equal(createInputDraft(ambiguous,change),null);
  assert.equal(reconcileInputDrafts(ambiguous,drafts).conflicts.length,1);
});


function selectionState(options, multiple = false) {
  return readA2uiSurfaceStateFromMessages([{version:"v1.0",createSurface:{surfaceId:"draft.form",catalogId:"base",components:[
    {id:"root",component:"lp.form",children:["slot"],submitAction:{event:{name:"book",context:{slot:{path:"/data/v0"}}}}},
    {id:"slot",component:multiple?"lp.choice-group":"lp.select",fieldId:"slot",valuePath:"/data/v0",label:"Time",multiple,options:{path:"/data/options"}},
  ],dataModel:{data:{v0:multiple?[]:"",options}}}}]);
}
const options = [{value:"s1945",label:"19:45"},{value:"s2015",label:"20:15"}];
const selected = {...change,componentId:"slot",component:"lp.select",fieldId:"slot",value:"s1945"};

test("removed and disabled edited options retain their displayed value and recover on selection", () => {
  const draft = createInputDraft(selectionState(options),selected);
  assert.ok(draft);
  for (const refreshed of [options.slice(1),options.map(option=>({...option,disabled:option.value==="s1945"}))]) {
    const current = selectionState(refreshed);
    const result = reconcileInputDrafts(current,{[draft.key]:draft});
    assert.equal(result.conflicts.length,1);
    assert.equal(result.conflicts[0].change.value,"s1945");
    assert.equal(result.dataModel.data.v0,"s1945");
    const replacement = createInputDraft(current,{...selected,value:"s2015"});
    assert.ok(replacement);
    assert.equal(reconcileInputDrafts(current,{[replacement.key]:replacement}).conflicts.length,0);
    assert.equal(reconcileInputDrafts(current,{[replacement.key]:replacement}).dataModel.data.v0,"s2015");
  }
  assert.equal(reconcileInputDrafts(selectionState(options),{[draft.key]:draft}).dataModel.data.v0,"s1945");
});

test("multi-choice keeps every edited selection while unavailable drafts pause submission", () => {
  const draft = createInputDraft(selectionState(options,true),{...selected,component:"lp.choice-group",value:["s1945","s2015"]});
  assert.ok(draft);
  const result = reconcileInputDrafts(selectionState(options.slice(1),true),{[draft.key]:draft});
  assert.equal(result.conflicts.length,1);
  assert.deepEqual(result.dataModel.data.v0,["s1945","s2015"]);
  assert.deepEqual(result.conflicts[0].change.value,["s1945","s2015"]);
});

test("a removed static field blocks actions reading its retained path but permits unrelated Cancel", () => {
  const initial = state({v0:"initial@example.com",v1:"Note"});
  const result = reconcileInputDrafts(state({v0:"server-old@example.com",v1:"Note"},{removed:true}),saved(initial));
  const ctx = {state:initial,binding:{dataModel:result.dataModel,itemPointer:null},blockedInputPaths:result.blockedInputPaths,blockedFormKeys:result.blockedFormKeys,onAction(){},depth:0,ancestors:[],layout:"flow"};
  const button = {id:"host",component:"lp.button"};
  assert.equal(actionHandler({event:{name:"send",context:{email:{path:"/data/v0"}}}},button,ctx),undefined);
  assert.equal(actionHandler({event:{name:"send.parent",context:{form:{path:"/data"}}}},button,ctx),undefined);
  assert.equal(typeof actionHandler({event:{name:"cancel",context:{}}},button,ctx),"function");
  assert.equal(typeof actionHandler({event:{name:"other",context:{note:{path:"/data/v1"}}}},button,ctx),"function");
  assert.equal(actionIsBlocked(initial.components.root.submitAction,initial.components.root,ctx),true);
});

test("item action checks current row pointers without blocking a reordered sibling", () => {
  const stateValue = state({v0:"x",v1:"y"});
  const ctx = {state:stateValue,binding:{dataModel:{data:{rows:[{value:"B"},{value:"A"}]}},itemPointer:"/data/rows/0"},itemId:"b",blockedInputPaths:new Set(["/data/rows/1/value"]),blockedFormKeys:new Set(),onAction(){},depth:0,ancestors:[],layout:"flow"};
  const button = {id:"row",component:"lp.button"};
  const action = {event:{name:"row.save",context:{value:{path:"value"}}}};
  assert.equal(typeof actionHandler(action,button,ctx),"function");
  assert.equal(actionHandler(action,button,{...ctx,itemId:"a",binding:{...ctx.binding,itemPointer:"/data/rows/1"}}),undefined);
});


test("a disabled choice stays selectable only while the Host's current value holds it", () => {
  const disabled = [{value:"core",label:"Core",disabled:true},{value:"tech",label:"Tech"},{value:"travel",label:"Travel",disabled:true}];
  const initial = selectionState(disabled,true);
  initial.dataModel.data.v0 = ["core"];
  const change = {...selected,component:"lp.choice-group",value:["core","tech"]};
  const draft = createInputDraft(initial,change);
  assert.ok(draft);
  const saved = {[draft.key]:draft};
  const current = reconcileInputDrafts(initial,saved);
  assert.equal(current.conflicts.length,0);
  assert.deepEqual(current.dataModel.data.v0,["core","tech"]);
  let submitted;
  const ctx = {state:initial,binding:{dataModel:current.dataModel,itemPointer:null},blockedInputPaths:current.blockedInputPaths,blockedFormKeys:current.blockedFormKeys,onAction:a=>{submitted=a.payload;},depth:0,ancestors:[],layout:"flow"};
  actionHandler(initial.components.root.submitAction,initial.components.root,ctx)();
  assert.deepEqual(submitted,{slot:["core","tech"]});
  // A disabled choice the Host does not hold is a conflict, even from a custom renderer.
  const added = createInputDraft(initial,{...change,value:["core","travel"]});
  assert.equal(reconcileInputDrafts(initial,{[added.key]:added}).conflicts.length,1);
  for (const baseline of [[],["tech"]]) {
    const refreshed = selectionState(disabled,true);
    refreshed.dataModel.data.v0 = baseline;
    assert.equal(reconcileInputDrafts(refreshed,saved).conflicts.length,1);
  }
  // A choice picked while enabled stays valid when the Host disables it but keeps it in its value.
  const enabled = selectionState(disabled.map(option=>({...option,disabled:false})),true);
  const edited = createInputDraft(enabled,{...change,value:["core"]});
  assert.ok(edited);
  assert.equal(reconcileInputDrafts(initial,{[edited.key]:edited}).conflicts.length,0);
});

test("editing shared nested value paths updates ancestor and descendant submit payloads", () => {
  for (const [data,valuePath,parameterPath,edit,expected] of [[{v0:{name:"Ada",age:30}},"/data/v0/name","/data/v0","Grace",{name:"Grace",age:30}],[{v0:["core"]},"/data/v0","/data/v0/0",["tech"],"tech"]]) {
    const initial=readA2uiSurfaceStateFromMessages([{version:"v1.0",createSurface:{surfaceId:"shared.form",catalogId:"base",components:[{id:"form",component:"lp.form",children:["field"],submitAction:{event:{name:"save",context:{value:{path:parameterPath}}}}},{id:"field",component:"lp.input-field",fieldId:"name",valuePath}],dataModel:{data}}}]);
    const draft=createInputDraft(initial,{...change,surfaceId:"shared.form",componentId:"field",fieldId:"name",path:valuePath,value:edit});
    assert.ok(draft);
    const result=reconcileInputDrafts(initial,{[draft.key]:draft});
    let payload;
    const ctx={state:initial,binding:{dataModel:result.dataModel,itemPointer:null},blockedInputPaths:result.blockedInputPaths,blockedFormKeys:result.blockedFormKeys,onAction:a=>{payload=a.payload;},depth:0,ancestors:[],layout:"flow"};
    actionHandler(initial.components.form.submitAction,initial.components.form,ctx)();
    assert.deepEqual(payload,{value:expected});
  }
});


test("optional choices can explicitly clear unavailable drafts without losing the original edit", () => {
  for (const mode of ["select","radio","multiple"]) {
    const multiple = mode === "multiple";
    const initial = selectionState([{value:"a",label:"A"}],multiple);
    if (mode === "radio") initial.components.slot.component = "lp.choice-group";
    const edit = {...selected,component:initial.components.slot.component,value:multiple?["a"]:"a"};
    const draft = createInputDraft(initial,edit);
    assert.ok(draft);
    const refreshed = selectionState([{value:"a",label:"A",disabled:true}],multiple);
    if (mode === "radio") refreshed.components.slot.component = "lp.choice-group";
    const invalid = reconcileInputDrafts(refreshed,{[draft.key]:draft});
    assert.deepEqual(invalid.dataModel.data.v0,edit.value);
    assert.ok(invalid.blockedInputPaths.has("/data/v0"));
    const empty = multiple?[]:"";
    const clear = createInputDraft(refreshed,{...edit,value:empty});
    assert.ok(clear);
    const cleared = reconcileInputDrafts(refreshed,{[clear.key]:clear});
    assert.equal(cleared.conflicts.length,0);
    assert.equal(cleared.blockedInputPaths.size,0);
    assert.deepEqual(cleared.dataModel.data.v0,empty);
  }
});

function budgetState(max) {
  return readA2uiSurfaceStateFromMessages([{version:"v1.0",createSurface:{surfaceId:"budget",catalogId:"base",components:[
    {id:"form",component:"lp.form",children:["budget"],submitAction:{event:{name:"save",context:{budget:{path:"/data/budget"}}}}},
    {id:"budget",component:"lp.slider",fieldId:"budget",valuePath:"/data/budget",label:"Budget",min:0,max,step:1},
  ],dataModel:{data:{budget:2}}}}]);
}

test("a refreshed slider range keeps the invalid draft but blocks related actions until corrected", () => {
  const initial=budgetState(10), refreshed=budgetState(5);
  const edit={...change,surfaceId:"budget",componentId:"budget",component:"lp.slider",fieldId:"budget",path:"/data/budget",value:8};
  const draft=createInputDraft(initial,edit);
  assert.ok(draft);
  const invalid=reconcileInputDrafts(refreshed,{[draft.key]:draft});
  assert.equal(invalid.dataModel.data.budget,8);
  assert.ok(invalid.blockedInputPaths.has("/data/budget"));
  const ctx={state:refreshed,binding:{dataModel:invalid.dataModel,itemPointer:null},blockedInputPaths:invalid.blockedInputPaths,blockedFormKeys:invalid.blockedFormKeys,onAction(){},depth:0,ancestors:[],layout:"flow"};
  assert.equal(actionHandler(refreshed.components.form.submitAction,refreshed.components.form,ctx),undefined);
  assert.equal(actionHandler({event:{name:"outside",context:{budget:{path:"/data/budget"}}}},{id:"outside",component:"lp.button"},ctx),undefined);
  assert.equal(typeof actionHandler({event:{name:"cancel",context:{}}},{id:"cancel",component:"lp.button"},ctx),"function");
  const correction=createInputDraft(refreshed,{...edit,value:4});
  assert.ok(correction);
  const valid=reconcileInputDrafts(refreshed,{[correction.key]:correction});
  assert.equal(valid.blockedInputPaths.size,0);
  assert.equal(valid.dataModel.data.budget,4);
});

function context(current, reconciled, onAction = () => {}) {
  return {state:current,binding:{dataModel:reconciled.dataModel,itemPointer:null},blockedInputPaths:reconciled.blockedInputPaths,blockedFormKeys:reconciled.blockedFormKeys,onAction,depth:0,ancestors:[],layout:"flow"};
}

// W-E: validity never disables a form's submit. Pressing it runs checkValidity, which stops on
// the custom validity each field sets from validateControlValue and focuses the first invalid
// field, switching tabs if needed. Compose and SwiftUI follow the same rule.
test("required fields left empty, even in another tab, leave the form submit pressable", async () => {
  const artifact = JSON.parse(await readFile(new URL("../../../../contracts/fixtures/renderer/form-controls.json", import.meta.url), "utf8"));
  const current = readA2uiSurfaceStateFromMessages(artifact.messages);
  const form = current.components.form_02;
  // "Accept terms" sits in the Preferences tab, which is not the initial one.
  const fields = [current.components.textarea_05,current.components.checkbox_14];
  assert.deepEqual(fields.map(field => [field.label,field.required]),[["Your note",true],["Accept terms",true]]);
  const untouched = reconcileInputDrafts(current,{});
  assert.equal(untouched.conflicts.length,0);
  const paused = actionIsBlocked(form.submitAction,form,context(current,untouched));
  assert.equal(paused,false);
  assert.equal(formSubmitIsEnabled({hasSubmitAction:true,disabled:false,pending:false,paused}),true);
  for (const field of fields) {
    const value = untouched.dataModel.data[field.valuePath.slice("/data/".length)];
    assert.equal(validateControlValue(field,{dataModel:untouched.dataModel,itemPointer:null},value,undefined,current.dataModel)?.errorCode,"required",field.label);
  }
  // An edit that is invalid, rather than stale, does not pause the form either.
  const note = current.components.textarea_05;
  const cleared = createInputDraft(current,{...change,surfaceId:current.surfaceId,componentId:note.id,component:note.component,fieldId:note.fieldId,path:note.valuePath,value:"   "});
  assert.ok(cleared);
  const edited = reconcileInputDrafts(current,{[cleared.key]:cleared});
  assert.equal(actionIsBlocked(form.submitAction,form,context(current,edited)),false);
  assert.equal(validateControlValue(note,{dataModel:edited.dataModel,itemPointer:null},"   ")?.errorCode,"required");
});

// W-I: a field the renderer does not draw has no control and no custom validity, so nothing about it can pause the form.
test("a required field the renderer does not draw leaves its form submit pressable", () => {
  const current = readA2uiSurfaceStateFromMessages([{version:"v1.0",createSurface:{surfaceId:"unlabelled",catalogId:"base",components:[
    {id:"form",component:"lp.form",children:["field"],submitLabel:"Send",submitAction:{event:{name:"send",context:{value:{path:"/data/value"}}}}},
    {id:"field",component:"lp.input-field",fieldId:"value",valuePath:"/data/value",value:{path:"/data/value"},required:true},
  ],dataModel:{data:{value:""}}}}]);
  const reconciled = reconcileInputDrafts(current,{});
  assert.equal(reconciled.blockedFormKeys.size,0);
  assert.equal(actionIsBlocked(current.components.form.submitAction,current.components.form,context(current,reconciled)),false);
});

// W-H: only a form's submit enforces field validity; the Host validates every action payload.
test("ordinary validation never pauses an action outside the form submit", () => {
  const current=readA2uiSurfaceStateFromMessages([{version:"v1.0",createSurface:{surfaceId:"dates",catalogId:"base",components:[
    {id:"form",component:"lp.form",children:["name","date","note"],submitAction:{event:{name:"save",context:{name:{path:"/data/name"},date:{path:"/data/date"}}}}},
    {id:"name",component:"lp.input-field",fieldId:"name",valuePath:"/data/name",label:"Name",required:true},
    {id:"date",component:"lp.input-field",fieldId:"date",valuePath:"/data/date",label:"Date",inputType:"date",min:"2026-11-01"},
    {id:"note",component:"lp.input-field",fieldId:"note",valuePath:"/data/note",label:"Note"},
  ],dataModel:{data:{name:"",date:"2026-12-01",note:"Fine"}}}}]);
  const typed=createInputDraft(current,{...change,surfaceId:"dates",componentId:"date",fieldId:"date",path:"/data/date",value:"2026-10-15"});
  assert.ok(typed);
  const result=reconcileInputDrafts(current,{[typed.key]:typed});
  assert.equal(result.conflicts.length,0);
  assert.equal(result.blockedInputPaths.size,0);
  assert.equal(validateControlValue(current.components.date,{dataModel:result.dataModel,itemPointer:null},"2026-10-15")?.errorCode,"below_min");
  const button={id:"outside",component:"lp.button"};
  const sent=[];
  const ctx=context(current,result,action=>sent.push(action.payload));
  for (const key of ["name","date"]) actionHandler({event:{name:"send",context:{value:{path:"/data/"+key}}}},button,ctx)();
  actionHandler({event:{name:"send.parent",context:{value:{path:"/data"}}}},button,ctx)();
  actionHandler({event:{name:"draft",context:{value:{path:"/data/date"}}}},button,{...ctx,blockedInputPaths:undefined,blockedFormKeys:undefined})();
  assert.deepEqual(sent,[{value:""},{value:"2026-10-15"},{value:{name:"",date:"2026-10-15",note:"Fine"}},{value:"2026-10-15"}]);
  assert.equal(actionIsBlocked(current.components.form.submitAction,current.components.form,ctx),false);
});

test("a cleared required choice shows its error without pausing anything", () => {
  for (const multiple of [false,true]) {
    const current=selectionState(options,multiple);
    current.components.slot.required=true;
    const empty=multiple?[]:"";
    const draft=createInputDraft(current,{...selected,component:current.components.slot.component,value:empty,valid:false,errorCode:"required"});
    assert.ok(draft);
    const cleared=reconcileInputDrafts(current,{[draft.key]:draft});
    assert.equal(cleared.blockedInputPaths.size,0);
    assert.equal(cleared.blockedFormKeys.size,0);
    assert.deepEqual(cleared.dataModel.data.v0,empty);
    assert.equal(validateControlValue(current.components.slot,{dataModel:cleared.dataModel,itemPointer:null},empty)?.errorCode,"required");
    current.components.slot.disabled=true;
    assert.equal(validateControlValue(current.components.slot,{dataModel:cleared.dataModel,itemPointer:null},empty),null);
  }
});

test("wire aliases and bound slider limits use the same validation, and a draft outside a refreshed range is stale", () => {
  const current=budgetState(10);
  current.components.budget.component="LPSlider_Default";
  current.components.budget.max={path:"/data/maximum"};
  current.dataModel.data.maximum=10;
  const binding={dataModel:current.dataModel,itemPointer:null};
  assert.equal(validateControlValue(current.components.budget,binding,8),null);
  const draft=createInputDraft(current,{...change,surfaceId:"budget",componentId:"budget",component:"LPSlider_Default",fieldId:"budget",path:"/data/budget",value:8});
  assert.ok(draft);
  assert.equal(reconcileInputDrafts(current,{[draft.key]:draft}).conflicts.length,0);
  const narrowed={...current,dataModel:{data:{...current.dataModel.data,maximum:5}}};
  assert.equal(validateControlValue(current.components.budget,{dataModel:narrowed.dataModel,itemPointer:null},8)?.errorCode,"invalid_slider_value");
  // The Host's own out-of-range value is invalid on submit but is not a draft, so nothing pauses.
  assert.equal(reconcileInputDrafts({...narrowed,dataModel:{data:{...narrowed.dataModel.data,budget:8}}},{}).blockedInputPaths.size,0);
  assert.ok(reconcileInputDrafts(narrowed,{[draft.key]:draft}).blockedInputPaths.has("/data/budget"));
});

// W-G: Foundation accepts a disabled option as a Host value (catalog/controls.py), for single
// and multiple choices alike.
test("a single choice keeps a disabled option the Host's value holds", () => {
  const plans = [{value:"pro",label:"Pro (current)",disabled:true},{value:"team",label:"Team"}];
  for (const component of ["lp.select","lp.choice-group"]) {
    const current = selectionState(plans);
    current.components.slot.component = component;
    current.components.slot.required = true;
    current.dataModel.data.v0 = "pro";
    const untouched = reconcileInputDrafts(current,{});
    const ctx = context(current,untouched);
    assert.equal(validateControlValue(current.components.slot,ctx.binding,"pro",undefined,current.dataModel),null,component);
    assert.equal(untouched.conflicts.length,0);
    assert.equal(actionIsBlocked(current.components.root.submitAction,current.components.root,ctx),false);
    assert.equal(typeof actionHandler({event:{name:"read",context:{plan:{path:"/data/v0"}}}},{id:"read",component:"lp.button"},ctx),"function");
    // Picked while enabled, then disabled: valid while the Host's value still holds it.
    const enabled = selectionState(plans.map(plan=>({...plan,disabled:false})));
    enabled.components.slot.component = component;
    const picked = createInputDraft(enabled,{...selected,component,value:"pro"});
    assert.ok(picked);
    assert.equal(reconcileInputDrafts(current,{[picked.key]:picked}).conflicts.length,0);
    current.dataModel.data.v0 = "team";
    assert.equal(reconcileInputDrafts(current,{[picked.key]:picked}).conflicts.length,1);
  }
});

// W-F: the user's explicit toggle replaces a stale selection, so a required group recovers without Cancel.
test("ticking another choice replaces one a refresh removed or disabled", () => {
  const abc = [{value:"a",label:"A"},{value:"b",label:"B"},{value:"c",label:"C"}];
  for (const required of [true,false]) {
    for (const refreshedOptions of [abc.slice(1),abc.map(option=>({...option,disabled:option.value==="a"}))]) {
      const initial = selectionState(abc,true);
      initial.components.slot.required = required;
      const edit = {...selected,component:"lp.choice-group",value:["a"]};
      const picked = createInputDraft(initial,edit);
      const refreshed = selectionState(refreshedOptions,true);
      refreshed.components.slot.required = required;
      const stale = reconcileInputDrafts(refreshed,{[picked.key]:picked});
      assert.equal(stale.conflicts.length,1);
      const shown = stale.dataModel.data.v0;
      assert.deepEqual(shown,["a"]);
      const next = toggleAvailableChoice(refreshed.components.slot,{dataModel:stale.dataModel,itemPointer:null},shown,"b",true,undefined,refreshed.dataModel);
      assert.deepEqual(next,["b"]);
      const ticked = createInputDraft(refreshed,{...edit,value:next});
      const resolved = reconcileInputDrafts(refreshed,{[ticked.key]:ticked});
      assert.equal(resolved.conflicts.length,0);
      assert.equal(actionIsBlocked(refreshed.components.root.submitAction,refreshed.components.root,context(refreshed,resolved)),false);
    }
  }
  // A disabled choice the Host keeps survives the toggle.
  const kept = selectionState([{value:"core",label:"Core",disabled:true},{value:"tech",label:"Tech"}],true);
  kept.dataModel.data.v0 = ["core"];
  assert.deepEqual(toggleAvailableChoice(kept.components.slot,{dataModel:kept.dataModel,itemPointer:null},["core"],"tech",true),["core","tech"]);
});

// W-J: when no available choice is left, discarding the stale edit is the way back to the Host's value.
test("discarding stale edits restores the Host's values and releases the form", () => {
  const ab = [{value:"a",label:"A"},{value:"b",label:"B"}];
  for (const component of ["lp.select","lp.choice-group"]) {
    const initial = selectionState(ab);
    initial.components.slot.component = component;
    initial.components.slot.required = true;
    initial.dataModel.data.v0 = "a";
    const picked = createInputDraft(initial,{...selected,component,value:"b"});
    const refreshed = selectionState([{value:"a",label:"A",disabled:true}]);
    refreshed.components.slot.component = component;
    refreshed.components.slot.required = true;
    refreshed.dataModel.data.v0 = "a";
    // A note the user typed in the same form is not stale and survives the discard.
    refreshed.components.root.children = ["slot","note"];
    refreshed.components.note = {id:"note",component:"lp.input-field",fieldId:"note",valuePath:"/data/note",label:"Note"};
    const note = createInputDraft(refreshed,{...change,componentId:"note",fieldId:"note",path:"/data/note",value:"Keep me"});
    const drafts = {[picked.key]:picked,[note.key]:note};
    const stale = reconcileInputDrafts(refreshed,drafts);
    assert.equal(stale.conflicts.length,1,component);
    assert.equal(actionIsBlocked(refreshed.components.root.submitAction,refreshed.components.root,context(refreshed,stale)),true);
    const kept = discardStaleDrafts(drafts,stale.conflicts);
    assert.deepEqual(Object.keys(kept),[note.key]);
    const restored = reconcileInputDrafts(refreshed,kept);
    assert.equal(restored.conflicts.length,0);
    assert.deepEqual(restored.dataModel.data,{...refreshed.dataModel.data,note:"Keep me"});
    let sent;
    actionHandler(refreshed.components.root.submitAction,refreshed.components.root,context(refreshed,restored,action=>{sent=action.payload;}))();
    assert.deepEqual(sent,{slot:"a"});
  }
  // A removed field has the same way out.
  const initial = state({v0:"initial@example.com",v1:"Note"});
  const removed = state({v0:"server@example.com",v1:"Note"},{removed:true});
  const drafts = saved(initial);
  const paused = reconcileInputDrafts(removed,drafts);
  assert.equal(paused.blockedFormKeys.size,1);
  const restored = reconcileInputDrafts(removed,discardStaleDrafts(drafts,paused.conflicts));
  assert.equal(restored.blockedFormKeys.size,0);
  assert.equal(restored.blockedInputPaths.size,0);
});

// W-L: after a discard, A2uiSurface finds the field and its form by these identities (the
// renderer writes them as data-a2ui-field and data-a2ui-form). A fieldId is unique only within its form.
test("a conflict names its field and form by the identities the renderer marks", () => {
  const plans = (options) => readA2uiSurfaceStateFromMessages([{version:"v1.0",createSurface:{surfaceId:"shared",catalogId:"base",components:[
    {id:"root",component:"lp.stack",children:["fa","fb"]},
    {id:"fa",component:"lp.form",children:["a"],submitAction:{event:{name:"a",context:{v:{path:"/data/a"}}}}},
    {id:"a",component:"lp.choice-group",fieldId:"value",valuePath:"/data/a",label:"Plan A",required:true,options:{path:"/data/aopts"}},
    {id:"fb",component:"lp.form",children:["b"],submitAction:{event:{name:"b",context:{v:{path:"/data/b"}}}}},
    {id:"b",component:"lp.choice-group",fieldId:"value",valuePath:"/data/b",label:"Plan B",required:true,options:{path:"/data/bopts"}},
  ],dataModel:{data:{a:"a1",aopts:options,b:"x",bopts:[{value:"x",label:"X"}]}}}}]);
  const initial = plans([{value:"a1",label:"Basic"},{value:"a2",label:"Plus"}]);
  const picked = createInputDraft(initial,{...change,surfaceId:"shared",componentId:"a",component:"lp.choice-group",fieldId:"value",path:"/data/a",value:"a2"});
  const refreshed = plans([{value:"a1",label:"Basic",disabled:true}]);
  const [conflict] = reconcileInputDrafts(refreshed,{[picked.key]:picked}).conflicts;
  const fieldA = renderedFieldKey(refreshed,["root","fa"],refreshed.components.a);
  const fieldB = renderedFieldKey(refreshed,["root","fb"],refreshed.components.b);
  assert.equal(conflict.key,fieldA);
  assert.notEqual(fieldA,fieldB);
  assert.equal(conflict.formKey,formKeyOf("fa"));
  // A removed field has no element left, but its conflict still names its form.
  const removed = reconcileInputDrafts(state({v0:"server@example.com",v1:"Note"},{removed:true}),saved(state({v0:"x",v1:"y"})));
  assert.equal(removed.conflicts[0].formKey,formKeyOf("root"));
});
