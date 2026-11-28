import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {createHash} from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import test from 'node:test';
import {AegisChecker,AEGIS_TARGET} from '@littlepress/generation-aegis-check';
import {manualDeadlines} from './fixtures/manual-deadlines.mjs';
// The asserted CHECK_PROCESS_FAILED must not race a deadline on a slow machine.
manualDeadlines();

// Exercise a real ChildProcess spawn failure through the public API. The watchdog
// bounds the regression itself; no wall-clock sleep is used to trigger the race.
test('public real ENOENT error-close without exit fails as CHECK_PROCESS_FAILED and close completes',async t=>{
  const nativeFork=childProcess.fork,children=[],events=[],kills=[];
  const source='const spawnFailure=1;',request={source,target:AEGIS_TARGET};
  const missingExecutable=new URL('../test/__missing_aegis_node_executable__',import.meta.url).pathname;
  t.mock.method(childProcess,'fork',(modulePath,args,options)=>{
    const child=nativeFork(modulePath,args,{...options,execPath:missingExecutable});
    const childEvents=[];events.push(childEvents);children.push(child);
    const kill=child.kill.bind(child);
    child.kill=signal=>{kills.push({pid:child.pid,signal});return kill(signal);};
    child.on('error',error=>childEvents.push({event:'error',code:error.code,pid:child.pid??null}));
    child.on('close',()=>childEvents.push({event:'close'}));
    child.on('exit',()=>childEvents.push({event:'exit'}));
    return child;
  });
  syncBuiltinESMExports();
  const checker=new AegisChecker();
  const within=pending=>new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('spawn-failure request or close did not finish')),2000);
    Promise.resolve(pending).then(value=>{clearTimeout(timer);resolve(value);},error=>{clearTimeout(timer);reject(error);});
  });
  try{
    let completions=0;
    const result=await within(checker.check(request,{timeoutMs:1000}).then(result=>{completions++;return result;}));
    assert.equal(result.status,'unchecked');assert.equal(result.unchecked[0].code,'CHECK_PROCESS_FAILED');
    assert.equal(result.sourceHash,createHash('sha256').update(source).digest('hex'));
    assert.equal(result.sourceBytes,Buffer.byteLength(source));
    assert.equal(completions,1);
    // The request may settle on error before the OS close event arrives.
    await within(Promise.all(children.map((child,i)=>events[i].some(e=>e.event==='close')?undefined:
      new Promise(resolve=>child.once('close',resolve)))));
    assert.equal(children.length,1);assert.equal(children[0].pid,undefined);
    assert.deepEqual(events[0],[{event:'error',code:'ENOENT',pid:null},{event:'close'}]);
    assert.deepEqual(kills,[],'a process that was never spawned must not be killed');
    await within(Promise.all([checker.close(),checker.close()]));
    assert.equal(completions,1);
    const closed=await checker.check(request);assert.equal(closed.status,'unchecked');
    assert.equal(closed.unchecked[0].code,'CHECKER_CLOSED');
  }finally{
    // Restore the module seam even when a watchdog rejects on the buggy implementation.
    t.mock.restoreAll();syncBuiltinESMExports();
    void checker.close();
  }
});
