import assert from 'node:assert/strict';
import test from 'node:test';
import {AegisChecker,AEGIS_TARGET} from '@littlepress/generation-aegis-check';
import {manualDeadlines} from './fixtures/manual-deadlines.mjs';
// Verdicts here must not depend on machine speed: no check in this file can reach its deadline.
manualDeadlines();

test('public QuickJS timings include setup, compile-only eval and every disposal within compileMs',async()=>{
  const checker=new AegisChecker();
  try{
    for(const source of ['const value=1;','throw new Error("must not execute");','for(;;){}','{using value=null;}']){
      const result=await checker.check({source,target:AEGIS_TARGET},{timeoutMs:5000});
      const t=result.timings;
      for(const key of ['runtimeMs','contextMs','evalMs','disposeMs'])assert.ok(t[key]>=0,key);
      assert.ok(t.compileMs+1e-6>=t.runtimeMs+t.contextMs+t.evalMs+t.disposeMs);
      assert.ok(t.disposeMs>0,'disposal is measured rather than excluded');
      assert.ok(result.transport.totalMs>=t.compileMs);
      assert.ok(result.transport.workerPid>0 && result.transport.workerPid!==process.pid);
      assert.ok(result.transport.workerRssBytes>0);
      assert.ok(result.transport.workerPeakRssBytes>0);
      assert.equal(result.transport.workerMetricStage,'result');
      if(source.includes('using'))assert.ok(result.diagnostics.some(d=>d.code==='ENGINE_SYNTAX'));
      else assert.equal(result.status,'ok',JSON.stringify(result));
    }
    const rejected=await checker.check({source:'const = ;',target:AEGIS_TARGET});
    for(const key of ['runtimeMs','contextMs','evalMs','disposeMs'])assert.equal(rejected.timings[key],null);
  }finally{await checker.close();}
});

test('public concurrent checks use at most two reusable processes and fresh compilation for repeated source',async()=>{
  const checker=new AegisChecker();
  const source='const value=1;';
  try{
    const results=await Promise.all(Array.from({length:8},()=>checker.check({source,target:AEGIS_TARGET},{timeoutMs:5000})));
    const pids=new Set(results.map(r=>r.transport.workerPid));
    assert.equal(pids.size,2);
    for(const result of results){
      assert.equal(result.status,'ok',JSON.stringify(result));
      assert.ok(result.timings.runtimeMs>0 && result.timings.contextMs>0 && result.timings.evalMs>0 && result.timings.disposeMs>0);
      assert.equal(result.transport.processes,2);
    }
    const again=await checker.check({source,target:AEGIS_TARGET},{timeoutMs:5000});
    assert.ok(pids.has(again.transport.workerPid));
    assert.equal(again.transport.processStartupMs,0);
    assert.ok(again.timings.runtimeMs>0 && again.timings.contextMs>0 && again.timings.evalMs>0);
  }finally{await checker.close();}
});
