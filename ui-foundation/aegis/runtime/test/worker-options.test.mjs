import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';

// Execute the existing Worker and its real QuickJS lp shim, never a copied shim.
// This is a narrow wire-options test, not general program or browser acceptance.
test('Worker ignores extra lp option keys while preserving supported wire fields',()=>{
  const harness = `
    const messages=[];
    globalThis.self={postMessage:message=>messages.push(message)};
    await import(process.argv[1]);
    await self.onmessage({data:{
      type:'boot',id:1,
      identity:{bridge_version:1,instance_id:'test',session_id:'test',execution_epoch:1},
      state:{revision:0,inputs:{}},environment:{theme:'light',locale:'en',reducedMotion:false},
      sourceText:'lp.setOutput("selectedId",null,{expectedRevision:0,expectedRevison:99});lp.invoke("device.open",{},{invocationId:"open-1",invocationID:"ignored"});',
    }});
    console.log(JSON.stringify(messages));
  `;
  const run=spawnSync(process.execPath,['--input-type=module','-e',harness,new URL('../src/worker/worker.js',import.meta.url).href],{encoding:'utf8',timeout:10000});
  assert.equal(run.error,undefined,String(run.error));
  assert.equal(run.status,0,run.stdout+run.stderr);
  const messages=JSON.parse(run.stdout);
  assert.ok(!messages.some(item=>item.type==='failed'),JSON.stringify(messages));
  const envelopes=messages.filter(item=>item.type==='envelope').map(item=>item.envelope);
  assert.deepEqual(envelopes.map(item=>item.kind),['set_output','invoke']);
  assert.deepEqual(envelopes[0].payload,{name:'selectedId',value:null,expected_revision:0});
  assert.deepEqual(envelopes[1].payload,{name:'device.open',args:{},invocation_id:'open-1'});
  assert.ok(messages.some(item=>item.type==='ack'&&item.id===1));
});
