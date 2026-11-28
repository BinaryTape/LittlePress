import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import {parseAegisFrame, parseAegisInput} from '@littlepress/ui-foundation-contracts/aegis-runtime';

// Execute delivered sources and validate their actual wire output, including long gameplay.
for (const id of ['neon-breaker', 'snake']) test(`${id}: delivery frames, movement, pause and localized inputs share the runtime contract`, async () => {
  const source=fs.readFileSync(new URL(`../examples/${id}.js`,import.meta.url),'utf8');
  const state=JSON.parse(fs.readFileSync(new URL(`../examples/${id}-state.json`,import.meta.url),'utf8'));
  let input,onState,frame,maxBytes=0;
  await vm.runInNewContext(source,{lp:{ready:async()=>({state,environment:{locale:'en'}}),onState:f=>{onState=f;},onInput:f=>{input=f;},present:value=>{const raw=JSON.stringify(value);maxBytes=Math.max(maxBytes,Buffer.byteLength(raw));frame=parseAegisFrame(JSON.parse(raw));}}});
  const send=(type,values={})=>input(parseAegisInput({type,target_id:null,x:0,y:0,dx:0,dy:0,width:320,height:360,revision:state.revision,...values}));
  send('resize');assert.equal(frame.animate,false);assert.ok(frame.targets.some(t=>t.id==='control'));
  send('activate',{target_id:'control'});assert.equal(frame.animate,true);
  const before=JSON.stringify(frame.primitives);
  send('tick',{elapsed_ms:250});assert.notEqual(JSON.stringify(frame.primitives),before);
  if(frame.animate){send('activate',{target_id:'control'});assert.equal(frame.animate,false);const paused=JSON.stringify(frame.primitives);send('tick',{elapsed_ms:250});assert.equal(JSON.stringify(frame.primitives),paused);}
  send('activate',{target_id:'restart'});send('activate',{target_id:'control'});
  for(let i=0;i<1000;i++) {send('tick',{elapsed_ms:16.67});if(!frame.animate){send('activate',{target_id:'control'});}}
  state.revision=1;onState({revision:1,inputs:{...state.inputs,locale:'zh-CN',titleZh:'远端标题'}});assert.ok(frame.summary.startsWith('远端标题'));assert.equal(frame.state_revision,1);
  assert.ok(maxBytes<=32768,`${maxBytes} UTF-8 bytes`);assert.ok(frame.primitives.length<=500);
});

test('animation values reject wrong types, nonfinite and unbounded elapsed time',()=>{
 const input={type:'tick',target_id:null,x:0,y:0,dx:0,dy:0,width:320,height:360,revision:0,elapsed_ms:16.7};
 for(const elapsed_ms of [-1,251,NaN,Infinity,'16'])assert.throws(()=>parseAegisInput({...input,elapsed_ms}));
 assert.throws(()=>parseAegisFrame({state_revision:0,summary:'Game',primitives:[],targets:[],animate:'true'}));
});
