import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {syncBuiltinESMExports} from 'node:module';
import {performance} from 'node:perf_hooks';
import test from 'node:test';
import {AegisChecker, AEGIS_TARGET} from '@littlepress/generation-aegis-check';

const request = source => ({source, target:AEGIS_TARGET});
const hash = source => createHash('sha256').update(source).digest('hex');
const successfulReply = source => ({
  status:'ok', sourceHash:createHash('sha256').update(source).digest('hex'), sourceBytes:Buffer.byteLength(source),
  target:AEGIS_TARGET, diagnostics:[], checked:[], unchecked:[],
  timings:{sourceMs:0,parseMs:0,astMs:0,rulesMs:0,engineLoadMs:0,compileMs:0,totalMs:0,runtimeMs:0,contextMs:0,evalMs:0,disposeMs:0},
});
const settle = async () => { for(let i=0;i<20;i++) await Promise.resolve(); };

// Control the child transport and monotonic clock, not the checker implementation.
// Real forks, native failure, QuickJS compilation and repair are covered in aegis-service.test.mjs.
function harness(t, {forkModes=[]}={}) {
  let now=1000;
  const workers=[];
  const modes=[...forkModes];
  t.mock.method(performance,'now',()=>now);
  t.mock.timers.enable({apis:['setTimeout']});
  t.mock.method(childProcess,'fork',()=>{
    const mode=modes.shift();
    if(mode==='throw')throw new Error('controlled fork failure');
    const worker=new EventEmitter();
    Object.assign(worker,{
      pid:mode==='no-pid'?undefined:10001+workers.length,
      exitCode:null, signalCode:null, terminated:false, messages:[], kills:[],
      send(message,callback){
        this.messages.push(message);
        if(mode==='send-throw')throw new Error('controlled send failure');
        if(mode==='send-error')callback(new Error('controlled send callback failure'));
      },
      kill(signal){this.kills.push(signal);return true;},
      exit(){this.signalCode='SIGKILL';this.emit('exit',null,'SIGKILL');},
      closeOnly(){this.emit('close',null,null);},
      ready(){this.emit('message',{ready:true,metrics:{pid:this.pid,stage:'ready'}});},
      reply(index=0,result=successfulReply(this.messages[index].request.source)){
        const message=this.messages[index];
        this.emit('message',{id:message.id,result,metrics:{pid:this.pid,stage:'result'}});
      },
    });
    worker.on('exit',()=>{worker.terminated=true;});
    worker.on('close',()=>{worker.terminated=true;});
    workers.push(worker);
    return worker;
  });
  syncBuiltinESMExports();
  const checker=new AegisChecker();
  const close=async()=>{
    const closing=checker.close();
    for(const worker of workers) if(worker.kills.length && !worker.terminated) worker.exit();
    await closing;
  };
  t.after(async()=>{
    try { await close(); }
    finally {t.mock.timers.reset();t.mock.restoreAll();syncBuiltinESMExports();}
  });
  return {checker,workers,close,live:()=>workers.filter(w=>w.pid!==undefined&&!w.terminated),
    advance(ms){now+=ms;},async tick(ms){now+=ms;t.mock.timers.tick(ms);await settle();}};
}

function watch(pending){
  const seen={count:0,result:undefined};
  seen.promise=pending.then(result=>{seen.count++;seen.result=result;return result;});
  return seen;
}
function identity(result,source){
  assert.equal(result.sourceHash,hash(source));
  assert.equal(result.sourceBytes,Buffer.byteLength(source));
}
function failed(seen,source,code){
  assert.equal(seen.count,1,'one observable completion per request');
  identity(seen.result,source);
  assert.equal(seen.result.status,'unchecked');
  assert.deepEqual(seen.result.unchecked.map(({code,line,column})=>({code,line,column})),[{code,line:1,column:1}]);
}
function replySource(h,source,result=successfulReply(source)){
  const worker=h.live().find(w=>w.messages.some(m=>m.request.source===source));
  assert.ok(worker,'request must have been dispatched to a live child');
  const index=worker.messages.findIndex(m=>m.request.source===source);
  worker.reply(index,result);
  return worker;
}

test('controlled IPC: two lazy slots reuse children, keep FIFO, close all and reject late replies',async t=>{
  const h=harness(t);
  const first=h.checker.check(request('const first=1;'));
  await settle();
  assert.equal(h.workers.length,1,'serial use only starts one process');
  const worker=h.workers[0];worker.ready();
  const second=h.checker.check(request('const second=2;'));
  const third=h.checker.check(request('const third=3;'));
  let thirdResolved=false;void third.then(()=>{thirdResolved=true;});
  const fourth=h.checker.check(request('const fourth=4;'));
  await settle();
  assert.equal(h.workers.length,2);
  const other=h.workers[1];other.ready();
  assert.equal(worker.messages.length,1);
  assert.equal(other.messages[0].request.source,'const second=2;');
  worker.reply();
  assert.equal((await first).status,'ok');
  await settle();
  assert.equal(h.workers.length,2);
  assert.equal(worker.messages[1].request.source,'const third=3;');
  worker.reply(0);await settle();
  assert.equal(thirdResolved,false,'an old job reply cannot complete a new job on the same child');
  const closed=[false,false];
  const closeA=h.checker.close().then(()=>{closed[0]=true;}),closeB=h.checker.close().then(()=>{closed[1]=true;});
  await settle();
  for(const pending of [second,third,fourth]) {
    const result=await pending;
    assert.equal(result.status,'unchecked');
    assert.equal(result.unchecked[0].code,'CHECKER_CLOSED');
  }
  const assertTransportCounts=()=>{
    assert.equal(h.workers.length,2,'no worker replacements or new workers after close');
    assert.deepEqual(h.workers.map(child=>child.messages.length),[2,1]);
    const messages=h.workers.flatMap(child=>child.messages);
    for(const [source,count] of [['const first=1;',1],['const second=2;',1],['const third=3;',1],['const fourth=4;',0]]){
      assert.equal(messages.filter(message=>message.request.source===source).length,count,source);
    }
    assert.equal(new Set(messages.map(message=>message.id)).size,3,'each dispatched job is sent once');
    for(const child of h.workers)assert.deepEqual(child.kills,['SIGKILL'],'each child is killed once');
  };
  assertTransportCounts();assert.deepEqual(closed,[false,false]);
  worker.reply(1);other.reply();await settle();
  assert.deepEqual(closed,[false,false],'late replies cannot complete either close');assertTransportCounts();
  worker.exit();await settle();
  assert.deepEqual(closed,[false,false],'both close calls must still wait for the second child');assertTransportCounts();
  worker.reply(1);other.reply();await settle();assert.deepEqual(closed,[false,false]);
  other.exit();await settle();assert.deepEqual(closed,[true,true]);
  await Promise.all([closeA,closeB]);assert.equal(h.live().length,0);assertTransportCounts();
  worker.reply(1);other.reply();await h.tick(1000);assertTransportCounts();
  await h.checker.close();assertTransportCounts();
  assert.equal((await h.checker.check(request('1;'))).unchecked[0].code,'CHECKER_CLOSED');
  await settle();assertTransportCounts();
});

test('controlled IPC: total capacity eight and queued expiry do not terminate either active process',async t=>{
  const h=harness(t);
  const first=h.checker.check(request('const first=1;'));
  const second=h.checker.check(request('const second=2;'));
  await settle();
  const [worker,other]=h.workers;worker.ready();other.ready();
  const expired=h.checker.check(request('const expired=1;'),{timeoutMs:5});
  const remaining=Array.from({length:5},(_,i)=>h.checker.check(request(`const queued${i}=1;`)));
  const full=await h.checker.check(request('const overflow=1;'));
  assert.equal(full.status,'unchecked');
  assert.equal(full.unchecked[0].code,'CHECK_QUEUE_FULL');
  assert.equal(h.workers.length,2);
  await h.tick(6);
  assert.equal((await expired).unchecked[0].code,'VALIDATION_TIMEOUT');
  for(const child of h.workers)assert.deepEqual(child.kills,[]);
  worker.reply();
  assert.equal((await first).status,'ok');
  await settle();
  assert.equal(worker.messages[1].request.source,'const queued0=1;');
  await h.close();
  assert.ok((await Promise.all([second,...remaining])).every(result=>result.status==='unchecked' && result.unchecked[0].code==='CHECKER_CLOSED'));
});

test('controlled IPC: active timeout waits for termination, ignores stale success and recovers',async t=>{
  const h=harness(t);
  let resolved=false;
  const pending=h.checker.check(request('const original=1;'),{timeoutMs:10}).then(result=>{resolved=true;return result;});
  await settle();
  const old=h.workers[0];old.ready();
  await h.tick(10);
  assert.deepEqual(old.kills,['SIGKILL']);
  assert.equal(resolved,false,'timeout must await actual child termination');
  old.reply();await settle();
  assert.equal(resolved,false,'a retiring child cannot return a late pass');
  old.exit();
  const result=await pending;
  assert.equal(result.status,'unchecked');
  assert.equal(result.unchecked[0].code,'VALIDATION_TIMEOUT');
  const next=h.checker.check(request('const recovered=1;'));
  await settle();
  assert.equal(h.workers.length,2);
  old.reply();
  const fresh=h.workers[1];fresh.ready();fresh.reply();
  assert.equal((await next).status,'ok');
  assert.equal(result.status,'unchecked');
});

test('controlled IPC: a success after the absolute deadline fails before any timer callback',async t=>{
  const h=harness(t);
  const pending=h.checker.check(request('const late=1;'),{timeoutMs:10});
  await settle();
  const worker=h.workers[0];worker.ready();
  h.advance(11); // Deliberately do not tick timers: the reply path must check the deadline itself.
  worker.reply();await settle();
  assert.deepEqual(worker.kills,['SIGKILL']);
  worker.exit();
  const result=await pending;
  assert.equal(result.status,'unchecked');
  assert.equal(result.unchecked[0].code,'VALIDATION_TIMEOUT');
});

test('controlled IPC: unexpected process exit fails the active request and replaces the child',async t=>{
  const h=harness(t);
  const pending=h.checker.check(request('const original=1;'));
  await settle();
  const old=h.workers[0];old.ready();
  old.signalCode='SIGABRT';old.emit('exit',null,'SIGABRT');
  const result=await pending;
  assert.equal(result.status,'unchecked');
  assert.equal(result.unchecked[0].code,'CHECK_PROCESS_FAILED');
  const next=h.checker.check(request('const recovered=1;'));
  await settle();
  assert.equal(h.workers.length,2);
  old.reply();
  const fresh=h.workers[1];fresh.ready();fresh.reply();
  assert.equal((await next).status,'ok');
});

for(const reason of ['timeout','crash'])test(`controlled IPC: ${reason} recovery is slot-local while the other child serves queued work`,async t=>{
  const h=harness(t);
  const doomed=h.checker.check(request('const doomed=1;'),{timeoutMs:10});
  const healthy=h.checker.check(request('const healthy=1;'));
  await settle();
  const [old,other]=h.workers;old.ready();other.ready();
  const queued=h.checker.check(request('const queued=1;'));
  if(reason==='timeout')await h.tick(10);
  else {old.signalCode='SIGABRT';old.emit('exit',null,'SIGABRT');await settle();}
  assert.deepEqual(other.kills,[]);
  other.reply();assert.equal((await healthy).status,'ok');
  await settle();
  const serving=h.workers.find(child=>child.messages.some(m=>m.request.source==='const queued=1;'));
  serving.ready();serving.reply(serving.messages.findIndex(m=>m.request.source==='const queued=1;'));
  assert.equal((await queued).status,'ok');
  if(reason==='timeout'){
    assert.equal(h.workers.length,2,'no replacement before retiring child actually exits');
    old.reply();await settle();old.exit();
  }
  const failed=await doomed;
  assert.equal(failed.status,'unchecked');
  assert.equal(failed.unchecked[0].code,reason==='timeout'?'VALIDATION_TIMEOUT':'CHECK_PROCESS_FAILED');
  const recovery=h.checker.check(request('const recovery=1;'));
  await settle();
  const replacement=h.workers.at(-1);
  assert.equal(h.workers.length,3);
  old.reply();replacement.ready();replacement.reply(replacement.messages.length-1);
  assert.equal((await recovery).status,'ok');
  assert.deepEqual(other.kills,[]);
});

const positionedSources=['document;\n  1;', '1;\n  document;'];
const positionedReply=(source,line,column)=>({...successfulReply(source),status:'invalid',
  diagnostics:[{phase:'policy',code:'GLOBAL_DENIED',line,column,message:'document is not an available global.'}]});

// These are transport fixtures, not a second parser. Real positions are separately checked
// through AegisChecker in aegis-admission.test.mjs and aegis-service.test.mjs.
test('controlled IPC: equal-byte diagnostic replies remain attached to their request across two children',async t=>{
  const h=harness(t),[a,b]=positionedSources;
  assert.equal(Buffer.byteLength(a),Buffer.byteLength(b));assert.notEqual(hash(a),hash(b));
  const first=watch(h.checker.check(request(a))),second=watch(h.checker.check(request(b)));
  await settle();const [left,right]=h.workers;left.ready();right.ready();
  assert.equal(left.messages[0].request.source,a);assert.equal(right.messages[0].request.source,b);
  right.reply(0,positionedReply(b,2,3));await settle();
  assert.equal(first.count,0);assert.equal(second.count,1);
  left.reply(0,positionedReply(a,1,1));await settle();
  for(const [seen,source,line,column,worker] of [[first,a,1,1,left],[second,b,2,3,right]]){
    assert.equal(seen.count,1);identity(seen.result,source);
    assert.equal(seen.result.status,'invalid');assert.equal(seen.result.transport.workerPid,worker.pid);
    assert.deepEqual(seen.result.diagnostics.map(({code,line,column})=>({code,line,column})),[{code:'GLOBAL_DENIED',line,column}]);
  }
  const good='const recovered=1;',next=watch(h.checker.check(request(good)));
  await settle();replySource(h,good);await settle();
  assert.equal(next.count,1);assert.equal(next.result.status,'ok');identity(next.result,good);
  for(const worker of h.workers)assert.deepEqual(worker.kills,[]);
  await h.close();assert.equal(h.live().length,0);
});

for(const reason of ['timeout','crash'])test(`controlled IPC: equal-byte retry after ${reason} rejects old PID replies without killing the other slot`,async t=>{
  const h=harness(t),[a,b]=positionedSources;
  const first=watch(h.checker.check(request(a),{timeoutMs:10})),second=watch(h.checker.check(request(b)));
  await settle();const [old,other]=h.workers;old.ready();other.ready();
  if(reason==='timeout'){
    await h.tick(10);assert.equal(first.count,0);assert.deepEqual(old.kills,['SIGKILL']);
    old.exit();
  }else old.exit();
  await settle();failed(first,a,reason==='timeout'?'VALIDATION_TIMEOUT':'CHECK_PROCESS_FAILED');
  // Same source length and byte length is deliberately not an identity or cache key.
  const retry=watch(h.checker.check(request(a)));
  await settle();assert.equal(h.workers.length,3);
  const fresh=h.workers[2];fresh.ready();assert.notEqual(fresh.pid,old.pid);
  old.reply(0,positionedReply(a,1,1));old.reply();await settle();
  assert.equal(retry.count,0);assert.equal(second.count,0);
  other.reply(0,positionedReply(b,2,3));fresh.reply(0,positionedReply(a,1,1));await settle();
  for(const [seen,source,line,column,worker] of [[retry,a,1,1,fresh],[second,b,2,3,other]]){
    assert.equal(seen.count,1);identity(seen.result,source);assert.equal(seen.result.status,'invalid');
    assert.equal(seen.result.transport.workerPid,worker.pid);
    assert.deepEqual(seen.result.diagnostics.map(({code,line,column})=>({code,line,column})),[{code:'GLOBAL_DENIED',line,column}]);
  }
  assert.deepEqual(other.kills,[]);assert.deepEqual(fresh.kills,[]);
  const good='const afterRetry=1;',next=watch(h.checker.check(request(good)));
  await settle();replySource(h,good);await settle();assert.equal(next.count,1);assert.equal(next.result.status,'ok');
  old.reply();await settle();failed(first,a,reason==='timeout'?'VALIDATION_TIMEOUT':'CHECK_PROCESS_FAILED');
  await h.close();assert.equal(h.live().length,0);
});

for(const reason of ['timeout','crash'])test(`controlled IPC: eight admissions settle once when both active children ${reason} and six remain queued`,async t=>{
  const h=harness(t),sources=Array.from({length:8},(_,i)=>`const admitted${i}=1;`);
  const seen=sources.map((source,i)=>watch(h.checker.check(request(source),{timeoutMs:i<2?10:1000})));
  await settle();const [left,right]=h.workers;left.ready();right.ready();
  assert.equal(h.workers.length,2);assert.equal(left.messages.length,1);assert.equal(right.messages.length,1);
  const rejected=await h.checker.check(request('const ninth=1;'));
  assert.equal(rejected.status,'unchecked');assert.equal(rejected.unchecked[0].code,'CHECK_QUEUE_FULL');
  if(reason==='timeout'){
    await h.tick(10);
    assert.deepEqual(left.kills,['SIGKILL']);assert.deepEqual(right.kills,['SIGKILL']);
    assert.equal(seen[0].count+seen[1].count,0,'wait for both actual terminations');
  }
  left.exit();right.exit();await settle();
  const code=reason==='timeout'?'VALIDATION_TIMEOUT':'CHECK_PROCESS_FAILED';
  failed(seen[0],sources[0],code);failed(seen[1],sources[1],code);
  assert.equal(h.workers.length,4);assert.equal(h.live().length,2);
  const [freshLeft,freshRight]=h.workers.slice(2);freshLeft.ready();freshRight.ready();
  left.reply();right.reply();await settle();
  assert.equal(seen.filter(x=>x.count).length,2,'stale successes cannot complete queued work');
  for(let i=2;i<8;i++){
    const worker=replySource(h,sources[i]);await settle();
    assert.equal(seen[i].count,1);assert.equal(seen[i].result.status,'ok');identity(seen[i].result,sources[i]);
    assert.equal(seen[i].result.transport.workerPid,worker.pid);
    assert.ok(h.live().length<=2);
  }
  const results=await Promise.all(seen.map(x=>x.promise));assert.equal(results.length,8);
  assert.deepEqual(seen.map(x=>x.count),Array(8).fill(1));
  left.reply();right.reply();freshLeft.reply(0);freshRight.reply(0);await settle();
  failed(seen[0],sources[0],code);failed(seen[1],sources[1],code);
  assert.deepEqual(seen.map(x=>x.count),Array(8).fill(1));
  const good='const afterBothFailures=1;',next=watch(h.checker.check(request(good)));
  await settle();replySource(h,good);await settle();assert.equal(next.count,1);assert.equal(next.result.status,'ok');
  await h.close();assert.equal(h.live().length,0);
  for(const child of [freshLeft,freshRight])assert.deepEqual(child.kills,['SIGKILL']);
  await h.close();assert.equal((await h.checker.check(request(good))).unchecked[0].code,'CHECKER_CLOSED');
});

test('controlled IPC: queue head exactly at its deadline is never sent when a slot frees before its timer callback',async t=>{
  const h=harness(t),a='const runningA=1;',b='const runningB=1;',expired='const expiredHead=1;',good='const validHead=1;';
  const deadline=performance.now()+10;
  let timerRuns=0;setTimeout(()=>{timerRuns++;},10);
  const active=[watch(h.checker.check(request(a))),watch(h.checker.check(request(b)))];
  const stale=watch(h.checker.check(request(expired),{timeoutMs:10}));
  const next=watch(h.checker.check(request(good),{timeoutMs:100}));
  await settle();const [left,right]=h.workers;left.ready();right.ready();
  h.advance(10); // Reach the absolute deadline without ticking the mock timers.
  assert.equal(performance.now(),deadline);
  assert.equal(timerRuns,0,'only the monotonic clock advanced, not the timer scheduler');
  assert.equal(stale.count,0,'the deadline timer has not run');
  left.reply();await settle();
  failed(stale,expired,'VALIDATION_TIMEOUT');assert.equal(active[0].count,1);
  assert.equal(timerRuns,0,'slot release rejected the expired head before any timer ran');
  assert.ok(h.workers.every(w=>w.messages.every(m=>m.request.source!==expired)));
  assert.equal(left.messages[1].request.source,good);
  left.reply(1);right.reply();await settle();
  assert.equal(next.count,1);assert.equal(next.result.status,'ok');identity(next.result,good);
  assert.equal(active[1].count,1);assert.equal(active[1].result.status,'ok');
  await h.tick(10);assert.equal(stale.count,1);assert.equal(next.count,1);
  assert.equal(timerRuns,1,'the timer sentinel runs only after the explicit later tick');
  const messages=h.workers.flatMap(child=>child.messages);
  for(const [source,count] of [[a,1],[b,1],[expired,0],[good,1]]){
    assert.equal(messages.filter(message=>message.request.source===source).length,count,source);
  }
  assert.equal(new Set(messages.map(message=>message.id)).size,3);
  assert.equal(h.workers.length,2,'deadline rejection must not replace either worker');
  for(const child of h.workers)assert.deepEqual(child.kills,[]);
});

for(const reason of ['timeout','crash','error'])test(`controlled IPC: close races with ${reason}, resolves every pending request once and cannot be revived`,async t=>{
  const h=harness(t),sources=Array.from({length:8},(_,i)=>`const closing${i}=1;`);
  const seen=sources.map((source,i)=>watch(h.checker.check(request(source),{timeoutMs:i<2?10:1000})));
  await settle();const [left,right]=h.workers;left.ready();right.ready();
  if(reason==='timeout')await h.tick(10);
  else if(reason==='error'){
    // Error starts retirement but is not termination of this real-PID child.
    left.emit('error',new Error('controlled live-child error'));right.emit('error',new Error('controlled live-child error'));
    await settle();
  }else{
    // close runs before the async crash handler can settle either active job.
    left.exit();right.exit();
  }
  const kills=reason==='crash'?[]:['SIGKILL'];
  assert.deepEqual(left.kills,kills);assert.deepEqual(right.kills,kills);
  let closes=0;
  const closeA=h.checker.close().then(()=>{closes++;}),closeB=h.checker.close().then(()=>{closes++;});
  await settle();
  for(let i=0;i<8;i++)failed(seen[i],sources[i],'CHECKER_CLOSED');
  assert.equal(closes,reason==='crash'?2:0,'only actual termination releases close');
  left.reply();right.reply();await settle();assert.equal(closes,reason==='crash'?2:0);
  left.closeOnly();right.exit();right.closeOnly();await settle();
  assert.equal(closes,2);await Promise.all([closeA,closeB]);assert.equal(h.live().length,0);
  await h.tick(1000);left.reply();right.reply();await settle();
  for(let i=0;i<8;i++)failed(seen[i],sources[i],'CHECKER_CLOSED');
  assert.equal(h.workers.length,2);await h.close();
  for(const child of h.workers)assert.deepEqual(child.kills,kills);
  const after=await h.checker.check(request(sources[0]));identity(after,sources[0]);
  assert.equal(after.status,'unchecked');assert.equal(after.unchecked[0].code,'CHECKER_CLOSED');
});

test('controlled IPC: synchronous fork throw fails once, does not hang close and can retry',async t=>{
  const h=harness(t,{forkModes:['throw']}),source='const forkRetry=1;';
  const first=watch(h.checker.check(request(source)));await settle();
  failed(first,source,'CHECK_PROCESS_FAILED');assert.equal(h.workers.length,0);
  const retry=watch(h.checker.check(request(source)));await settle();assert.equal(h.workers.length,1);
  const child=h.workers[0];child.ready();child.reply();await settle();
  assert.equal(retry.count,1);assert.equal(retry.result.status,'ok');identity(retry.result,source);
  await h.close();assert.equal(h.live().length,0);failed(first,source,'CHECK_PROCESS_FAILED');
});

for(const events of ['error-only-no-pid','close-only','error-close','error-exit-close','exit-close'])test(`controlled IPC: creation/termination sequence ${events} never waits forever for a missing exit`,async t=>{
  const h=harness(t,{forkModes:[events==='error-only-no-pid'?'no-pid':'normal']}),source='const childRetry=1;';
  const first=watch(h.checker.check(request(source)));await settle();
  const old=h.workers[0];old.ready();
  if(events.startsWith('error')){old.emit('error',new Error('controlled spawn or child failure'));await settle();}
  if(events==='error-only-no-pid'){
    assert.deepEqual(old.kills,[]);assert.equal(h.live().length,0);
  }else if(events.startsWith('error')){
    assert.equal(first.count,0,'error on a live PID alone must not release the slot');
    assert.deepEqual(old.kills,['SIGKILL']);
  }
  if(events.includes('exit'))old.exit();
  if(events.includes('close'))old.closeOnly();
  await settle();failed(first,source,'CHECK_PROCESS_FAILED');
  const retry=watch(h.checker.check(request(source)));await settle();
  assert.equal(h.workers.length,2);const fresh=h.workers[1];fresh.ready();
  old.reply();old.emit('error',new Error('late error'));old.closeOnly();await settle();
  assert.equal(retry.count,0);assert.deepEqual(fresh.kills,[]);
  fresh.reply();await settle();assert.equal(retry.count,1);assert.equal(retry.result.status,'ok');identity(retry.result,source);
  await h.close();assert.equal(h.live().length,0);failed(first,source,'CHECK_PROCESS_FAILED');
});

for(const mode of ['send-throw','send-error'])test(`controlled IPC: ${mode} retires only its child and close completes on close-only`,async t=>{
  const h=harness(t,{forkModes:[mode]}),source='const sendFailed=1;';
  const first=watch(h.checker.check(request(source)));await settle();
  const old=h.workers[0];assert.deepEqual(old.kills,['SIGKILL']);assert.equal(first.count,0);
  let closed=0;const closing=h.checker.close().then(()=>{closed++;});await settle();
  failed(first,source,'CHECKER_CLOSED');assert.equal(closed,0);
  old.reply();old.closeOnly();await settle();assert.equal(closed,1);await closing;
  assert.equal(h.live().length,0);assert.equal(h.workers.length,1);
  failed(first,source,'CHECKER_CLOSED');await h.close();assert.deepEqual(old.kills,['SIGKILL']);
});

for(const order of [
  ['error','close','exit'],['exit','error','close'],['exit','close','error'],
  ['close','error','exit'],['close','exit','error'],['error','exit','close'],
])test(`controlled IPC: duplicate ${order.join('-')} events settle one failure and cannot affect the replacement`,async t=>{
  const h=harness(t),source='const eventOrder=1;';
  const first=watch(h.checker.check(request(source)));await settle();
  const old=h.workers[0];old.ready();
  for(const event of [...order,...order]){
    if(event==='error')old.emit('error',new Error('controlled duplicate error'));
    else if(event==='exit')old.exit();
    else old.closeOnly();
  }
  await settle();failed(first,source,'CHECK_PROCESS_FAILED');
  assert.deepEqual(old.kills,order[0]==='error'?['SIGKILL']:[]);
  const retry=watch(h.checker.check(request(source)));await settle();
  assert.equal(h.workers.length,2);const fresh=h.workers[1];fresh.ready();
  for(const event of order){
    if(event==='error')old.emit('error',new Error('late error'));
    else if(event==='exit')old.exit();
    else old.closeOnly();
  }
  old.reply();await settle();assert.equal(retry.count,0);assert.deepEqual(fresh.kills,[]);
  fresh.reply();await settle();assert.equal(retry.count,1);assert.equal(retry.result.status,'ok');identity(retry.result,source);
  failed(first,source,'CHECK_PROCESS_FAILED');await h.close();assert.equal(h.live().length,0);
});

for(const order of [['error','close'],['close','error']])test(`controlled IPC: no-PID ${order.join('-')} with duplicate events fails without kill or timeout`,async t=>{
  const h=harness(t,{forkModes:['no-pid']}),source='const noPid=1;';
  const first=watch(h.checker.check(request(source),{timeoutMs:10}));await settle();
  const old=h.workers[0];
  for(const event of [...order,...order]){
    if(event==='error')old.emit('error',Object.assign(new Error('spawn failed'),{code:'ENOENT'}));
    else old.closeOnly();
  }
  await settle();failed(first,source,'CHECK_PROCESS_FAILED');assert.deepEqual(old.kills,[]);
  await h.tick(11);failed(first,source,'CHECK_PROCESS_FAILED');
  let closed=0;const closing=h.checker.close().then(()=>{closed++;});await settle();
  assert.equal(closed,1);await closing;assert.equal(h.live().length,0);
  assert.equal((await h.checker.check(request(source))).unchecked[0].code,'CHECKER_CLOSED');
});
