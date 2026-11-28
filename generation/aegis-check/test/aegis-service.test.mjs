import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { AegisChecker, AEGIS_TARGET } from '@littlepress/generation-aegis-check';
import {sizedSource} from '../scripts/samples.mjs';
import {manualDeadlines} from './fixtures/manual-deadlines.mjs';
const artifact = { inputs:{}, outputs:{selectedId:{type:'string',nullable:true}}, required_actions:['device.open'], client_effects:[] };
const request = source => ({source,target:AEGIS_TARGET,artifact});
const good = 'lp.present({state_revision:0,summary:"Ready",primitives:[],targets:[]});';
const hash = s => createHash('sha256').update(s).digest('hex');
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
// Every test runs on the manual deadline clock: verdicts never depend on machine speed, and a
// test that asserts VALIDATION_TIMEOUT moves the clock past the deadline itself.

test('service preserves target/hash, isolated timings and immutable request context', async t => {
  manualDeadlines(t);
  const checker = new AegisChecker();
  try {
    const input=request(good), pending=checker.check(input);
    input.source='lp.draw()'; input.artifact.outputs.other={type:'number',nullable:false};
    const result=await pending;
    assert.equal(result.status,'ok',JSON.stringify(result));
    assert.equal(result.sourceHash,hash(good));
    assert.equal(result.sourceBytes,Buffer.byteLength(good));
    assert.deepEqual(result.target,AEGIS_TARGET);
    assert.ok(result.timings.astMs>=0 && result.timings.compileMs>=0);
    assert.ok(result.transport.processStartupMs>0);
    const warm=await checker.check(request(good));
    assert.equal(warm.status,'ok'); assert.equal(warm.transport.processStartupMs,0);
  } finally { await checker.close(); }
});

test('public checker keeps parameter defaults separate from function-body var bindings', async t => {
  manualDeadlines(t);
  const checker = new AegisChecker();
  try {
    const source = 'function f(a = document) { var document; return a }\nf();';
    const result = await checker.check(request(source));
    assert.equal(result.status, 'invalid', JSON.stringify(result));
    assert.equal(result.sourceHash, hash(source));
    assert.deepEqual(result.unchecked, []);
    assert.deepEqual(result.diagnostics.map(({code,line,column}) => ({code,line,column})), [
      {code:'GLOBAL_DENIED', line:1, column:16},
    ]);
    const local = await checker.check(request('function f() { var document = 1; return document }\nf();'));
    assert.equal(local.status, 'ok', JSON.stringify(local));
    assert.deepEqual(local.diagnostics, []);
    assert.deepEqual(local.unchecked, []);
  } finally { await checker.close(); }
});

test('public checker distinguishes shorthand reads, plain keys and destructuring bindings', async t => {
  manualDeadlines(t);
  const checker = new AegisChecker();
  try {
    for (const [source, expected] of [
      ['const x={document};', 'invalid'],
      ['const x={document: 1};', 'ok'],
      ['const {document}={document: 1}; document;', 'ok'],
    ]) {
      const result = await checker.check(request(source));
      assert.equal(result.status, expected, JSON.stringify({source, result}));
      assert.equal(result.sourceHash, hash(source));
      assert.deepEqual(result.unchecked, []);
      assert.deepEqual(result.diagnostics.map(({code,line,column}) => ({code,line,column})),
        expected === 'invalid' ? [{code:'GLOBAL_DENIED', line:1, column:10}] : []);
    }
  } finally { await checker.close(); }
});

test('HTML and other execution protocols are explicitly unsupported, not QuickJS-certified', async t => {
  manualDeadlines(t);
  const checker=new AegisChecker();
  try {
    const result=await checker.check({...request('<html><script>document.body;</script></html>'), target:{...AEGIS_TARGET,runtimeId:'browser-html'}});
    assert.equal(result.status,'unchecked');
    assert.equal(result.unchecked[0].code,'TARGET_UNSUPPORTED');
    assert.equal(result.timings.compileMs,null);
  } finally {await checker.close();}
});

test('real outer deadline terminates a checker and the next request recovers', async t => {
  const deadlines=manualDeadlines(t);
  const checker=new AegisChecker();
  try {
    const pending=checker.check(request('const x=1;\n'.repeat(30_000)),{timeoutMs:1});
    await settle(); // The request is now with a real child.
    deadlines.tick(1);
    const result=await pending;
    assert.equal(result.status,'unchecked');
    assert.equal(result.unchecked[0].code,'VALIDATION_TIMEOUT');
    assert.equal(result.checked.length,0);
    const recovered=await checker.check(request(good));
    assert.equal(recovered.status,'ok',JSON.stringify(recovered));
    assert.ok(recovered.transport.processStartupMs>0);
    const delayed=checker.check(request(good),{timeoutMs:10});
    deadlines.advance(30); // Simulate a delayed parent event loop: the deadline passes before its timer can run.
    assert.equal((await delayed).unchecked[0].code,'VALIDATION_TIMEOUT');
  } finally {await checker.close();}
});

for(const kib of [10,100,900]) test(`${kib} KiB real-process valid and malformed sources preserve size/hash and completion status`,async t=>{
  manualDeadlines(t);
  const checker=new AegisChecker();
  try {
    const source=sizedSource(kib*1024);
    assert.equal(Buffer.byteLength(source),kib*1024);
    const result=await checker.check(request(source));
    assert.equal(result.sourceBytes,kib*1024);
    assert.equal(result.sourceHash,hash(source));
    assert.equal(result.status,'ok',JSON.stringify(result));
    assert.ok(result.checked.some(d=>d.code==='QUICKJS_COMPILED'));
    const malformed=sizedSource(kib*1024,{malformed:true});
    assert.equal(Buffer.byteLength(malformed),kib*1024);
    const rejected=await checker.check(request(malformed));
    assert.equal(rejected.status,'invalid',JSON.stringify(rejected));
    assert.equal(rejected.sourceHash,hash(malformed));
    assert.ok(rejected.diagnostics.some(d=>d.code==='PARSE_ERROR'));
    assert.equal(rejected.timings.compileMs,null);
  } finally {await checker.close();}
});

test('non-delimiter recursion remains incomplete and later checks survive',async t=>{
  manualDeadlines(t);
  const checker=new AegisChecker();
  try{
    // Unary recursion has no delimiter nesting; the preflight is not a complete parser-depth proof.
    const result=await checker.check(request('!'.repeat(20_000)+'0;'));
    assert.equal(result.status,'unchecked');
    assert.equal(result.unchecked[0].code,'ENGINE_UNAVAILABLE',JSON.stringify(result));
    assert.ok(!result.checked.some(d=>d.code==='QUICKJS_COMPILED'));
    assert.equal((await checker.check(request(good))).status,'ok');
  }finally{await checker.close();}
});

test('a reply after the absolute deadline fails even if the deadline timer has not fired',async t=>{
  const deadlines=manualDeadlines(t);
  const checker=new AegisChecker();
  try{
    await checker.check(request(good));
    const pending=checker.check(request(good),{timeoutMs:50});
    await settle(); // The request is now with the warm child.
    // The deadline passes but its timer never runs, while real child IPC and compilation continue.
    deadlines.advance(50);
    const result=await pending;
    assert.equal(result.status,'unchecked');
    assert.equal(result.unchecked[0].code,'VALIDATION_TIMEOUT');
    assert.equal(result.interruptedStage,'compile');
  }finally{await checker.close();}
});

test('queue is bounded, queued deadline includes waiting, close resolves pending requests', async t => {
  const deadlines=manualDeadlines(t);
  const checker=new AegisChecker();
  try {
    const active=checker.check(request(good));
    const queued=checker.check(request(good),{timeoutMs:1});
    const more=Array.from({length:6},()=>checker.check(request(good)));
    const full=await checker.check(request(good));
    assert.equal(full.unchecked[0].code,'CHECK_QUEUE_FULL');
    deadlines.tick(1);
    assert.equal((await queued).unchecked[0].code,'VALIDATION_TIMEOUT');
    assert.equal((await active).status,'ok');
    await Promise.all(more);
    const pending=checker.check(request(good)); await checker.close();
    assert.equal((await pending).unchecked[0].code,'CHECKER_CLOSED');
    assert.equal((await checker.check(request(good))).unchecked[0].code,'CHECKER_CLOSED');
  } finally {await checker.close();}
});

test('diagnostic payloads are bounded before reaching a repair model',async t=>{
  manualDeadlines(t);
  const checker=new AegisChecker();
  try{
    const result=await checker.check(request(Array.from({length:300},(_,i)=>'absent'+i+'x'.repeat(1000)+';').join('\n')));
    assert.equal(result.status,'invalid'); assert.ok(result.diagnostics.length<=100);
    assert.ok(result.diagnostics.every(d=>d.message.length<=512&&(!d.hint||d.hint.length<=256)));
  }finally{await checker.close();}
});

test('public two-child equal-byte errors preserve original positions and recover before idempotent close',async t=>{
  manualDeadlines(t);
  const checker=new AegisChecker();
  const sources=['document;\n  1;','1;\n  document;'];
  assert.equal(Buffer.byteLength(sources[0]),Buffer.byteLength(sources[1]));
  assert.notEqual(hash(sources[0]),hash(sources[1]));
  try{
    const results=await Promise.all(sources.map(source=>checker.check(request(source),{timeoutMs:5000})));
    assert.equal(new Set(results.map(r=>r.transport.workerPid)).size,2);
    for(let i=0;i<2;i++){
      const result=results[i];assert.equal(result.status,'invalid',JSON.stringify(result));
      assert.equal(result.sourceHash,hash(sources[i]));assert.equal(result.sourceBytes,Buffer.byteLength(sources[i]));
      assert.deepEqual(result.diagnostics.map(({code,line,column})=>({code,line,column})),
        [{code:'GLOBAL_DENIED',line:i+1,column:i===0?1:3}]);
      assert.deepEqual(result.unchecked,[]);
    }
    const goodSources=['const afterErrorA=1;','const afterErrorB=1;'];
    const recovered=await Promise.all(goodSources.map(source=>checker.check(request(source),{timeoutMs:5000})));
    for(let i=0;i<2;i++){
      assert.equal(recovered[i].status,'ok',JSON.stringify(recovered[i]));
      assert.equal(recovered[i].sourceHash,hash(goodSources[i]));
      assert.equal(recovered[i].sourceBytes,Buffer.byteLength(goodSources[i]));
      assert.ok(recovered[i].checked.some(d=>d.code==='QUICKJS_COMPILED'));
    }
    const counts=Array(8).fill(0);
    const pending=Array.from({length:8},(_,i)=>checker.check(request(`const closePending${i}=1;`),{timeoutMs:5000})
      .then(result=>{counts[i]++;return result;}));
    await Promise.all([checker.close(),checker.close()]);
    for(const result of await Promise.all(pending)){
      assert.equal(result.status,'unchecked');assert.equal(result.unchecked[0].code,'CHECKER_CLOSED');
    }
    assert.deepEqual(counts,Array(8).fill(1));await checker.close();
    const closed=await checker.check(request(good));assert.equal(closed.status,'unchecked');
    assert.equal(closed.unchecked[0].code,'CHECKER_CLOSED');
  }finally{await checker.close();}
});
