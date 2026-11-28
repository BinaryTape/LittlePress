import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {rawTransferSupported} from 'oxc-parser';
const hash=s=>createHash('sha256').update(s).digest('hex');
const normalize=({timings,transport,...r})=>r;
let evidenceSerial=0;
function run(sources,mode='record',engine='installed'){
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'aegis-raw-')),input=path.join(folder,'sources.json'),log=path.join(folder,'events.jsonl');fs.writeFileSync(input,JSON.stringify(sources));
 const script=`import fs from 'node:fs';import {AegisChecker,AEGIS_TARGET} from '@littlepress/generation-aegis-check';const checker=new AegisChecker();
 const results=[];try{for(const source of JSON.parse(fs.readFileSync(${JSON.stringify(input)},'utf8')))results.push(await checker.check({source,target:AEGIS_TARGET},{timeoutMs:5000}));}
 finally{await checker.close();}console.log(JSON.stringify(results));`;
 try{
  const result=spawnSync(process.execPath,['--input-type=module','--eval',script],{cwd:new URL('..',import.meta.url),encoding:'utf8',timeout:45000,maxBuffer:4*1024*1024,
   env:{...process.env,AEGIS_RAW_TEST_ENGINE_FAILURE:engine==='untrusted-engine'?'1':'0',AEGIS_RAW_TEST_MODE:mode,AEGIS_RAW_TEST_LOG:log,
    NODE_OPTIONS:(process.env.NODE_OPTIONS??'')+' --import '+fileURLToPath(new URL('fixtures/raw-parser-hook.mjs',import.meta.url))
     // Raw and JSON results are compared exactly, so neither run may time out on a slow machine.
     +' --import '+fileURLToPath(new URL('fixtures/no-deadlines.mjs',import.meta.url))}});
  assert.equal(result.status,0,result.stdout+result.stderr);assert.equal(result.signal,null);
  const data={results:JSON.parse(result.stdout),events:fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse):[]};
  if(process.env.AEGIS_RAW_API_EVIDENCE_DIR){const output=process.env.AEGIS_RAW_API_EVIDENCE_DIR;fs.mkdirSync(output,{recursive:true});fs.writeFileSync(path.join(output,`${process.pid}-${evidenceSerial++}-${mode}.json`),JSON.stringify({mode,engine,sources:sources.map(s=>({sourceHash:hash(s),sourceBytes:Buffer.byteLength(s)})),...data},null,2)+'\n');}
  return data;
 }finally{fs.rmSync(folder,{recursive:true,force:true});}
}

test('public raw stack fallback matches JSON for four 5000-layer expressions and recovers after 20000 unary',()=>{
 assert.equal(rawTransferSupported(),true,'pinned Node24 test environment must exercise raw');
 const sources=['1'+'+1'.repeat(5000)+';','!'.repeat(5000)+'0;','(()=>0)'+'()'.repeat(5000)+';','globalThis'+'.value'.repeat(5000)+';', '!'.repeat(20000)+'0;', 'const recovered=1;'];
 const json=run(sources,'unsupported'),raw=run(sources);
 for(let i=0;i<sources.length;i++){
  assert.deepEqual(normalize(raw.results[i]),normalize(json.results[i]),'deep source '+i);
  assert.equal(raw.results[i].sourceHash,hash(sources[i]));
 }
 const profiles=raw.events.filter(e=>e.event==='profile');
 for(const source of sources.slice(0,4)){const p=profiles.find(e=>e.profile.sourceHash===hash(source));assert.equal(p?.profile.parserMode,'json-fallback');assert.equal(p.profile.fallbackReason,'RAW_RANGE_ERROR');assert.equal(p.profile.rawAttempts,1);}
 assert.equal(raw.results.at(-1).status,'ok');
});

test('public raw and JSON preserve literals, coordinates, API aliases, scope and full AST budget ordering',()=>{
 const sources=[
  '// 😀\r\nconst 中文 = "😀"; document;', 'const x={document};', 'const x={document:1};', 'const {document}={document:1}; document;',
  'const data=[1n,/x/u];','lp.invoke("x",1n,{invocationId:"x"});','lp.present({state_revision:0,summary:/x/,primitives:[],targets:[]});',
  'switch(document){case 0:let document;break;}','function f(a=document){var document;return a} f();','function f(){var document;return document} f();',
  '(()=>arguments)();','function f(){return arguments} f();','if(true){function document(){}} document;',
  'const api=globalThis.lp;api.draw({});','function F(){return new.target}new F();','import.meta;',
  'lp.invoke("x",1e999,{invocationID:"x"});', 'document;'.repeat(100)+'{using x=null;}',
  ';'.repeat(99999),';'.repeat(100000),'('.repeat(20000)+';', 'const recovery=1;',
 ];
 const json=run(sources,'unsupported'),raw=run(sources);
 for(let i=0;i<sources.length;i++)assert.deepEqual(normalize(raw.results[i]),normalize(json.results[i]),'source '+i);
 assert.deepEqual(raw.results[0].diagnostics.map(({code,line,column})=>({code,line,column})),[{code:'GLOBAL_DENIED',line:2,column:18}]);
 assert.equal(raw.results[18].status,'ok');assert.equal(raw.results[19].diagnostics[0].code,'AST_BUDGET');
 assert.equal(raw.results.at(-1).status,'ok');
});

for(const mode of ['throw-parse','throw-program','throw-scope','throw-rules'])test(`public raw ${mode} rollback repeats no diagnostics and recovers`,()=>{
 const sources=['document;window;','const recovered=1;'],json=run(sources,'unsupported'),raw=run(sources,mode);
 assert.deepEqual(raw.results.map(normalize),json.results.map(normalize));
 assert.equal(raw.results[0].diagnostics.length,2,'partial raw diagnostics must be discarded');
 for(const source of sources){const events=raw.events.filter(e=>e.sourceHash===hash(source));assert.deepEqual(events.filter(e=>e.event==='parse').map(e=>e.raw),[true,false]);
 }
});

test('public eager parse errors, AST budget and engine failure preserve cache return and recovery',()=>{
 const sources=['const = ;',';'.repeat(100000),'document;','const local=1;'];
 for(const engine of ['installed','untrusted-engine']){
  const raw=run(sources,'record',engine);
  assert.deepEqual(raw.results.slice(0,2).map(r=>r.diagnostics[0].code),['PARSE_ERROR','AST_BUDGET']);
  if(engine==='untrusted-engine')assert.ok(raw.results.at(-1).unchecked.some(d=>d.code==='ENGINE_UNAVAILABLE'));
  else assert.equal(raw.results.at(-1).status,'ok');
  for(const source of sources){const events=raw.events.filter(e=>e.sourceHash===hash(source));assert.equal(events.filter(e=>e.event==='buffer-checkout').length,1);assert.equal(events.filter(e=>e.event==='buffer-return').length,1);}
  const checkouts=raw.events.filter(e=>e.event==='buffer-checkout');assert.equal(new Set(checkouts.map(e=>e.bufferId)).size,1,'successful eager parses return the same buffer to cache even on rejected requests');
 }
});

test('public eager cache reuses buffers and recovers after a real deserialization stack error',()=>{
 const sources=['const before=1;','const beforeAgain=2;','!'.repeat(5000)+'0;','const after=3;','const afterAgain=4;'];
 const raw=run(sources),json=run(sources,'unsupported');assert.deepEqual(raw.results.map(normalize),json.results.map(normalize));
 const checkouts=raw.events.filter(e=>e.event==='buffer-checkout'),returns=raw.events.filter(e=>e.event==='buffer-return');
 assert.equal(checkouts.length,5);assert.equal(returns.length,4,'real eager decoding throws before it can return its buffer');
 assert.equal(new Set(checkouts.map(e=>e.pid)).size,1);assert.equal(checkouts[0].reused,false);assert.equal(checkouts[1].reused,true);
 assert.equal(checkouts[0].bufferId,checkouts[2].bufferId);assert.equal(checkouts[2].bufferId,checkouts[1].bufferId);
 assert.notEqual(checkouts[3].bufferId,checkouts[2].bufferId,'no public handle exists to return the failed buffer');
 assert.equal(checkouts[3].reused,false);assert.equal(checkouts[4].reused,true);assert.equal(checkouts[3].bufferId,checkouts[4].bufferId);
 for(const e of checkouts)assert.equal(e.bytes,6*1024**3-16,'pinned upstream backing allocation; not physical RSS');
 assert.ok(raw.events.some(e=>e.event==='parse-throw'&&e.name==='RangeError'&&e.sourceHash===hash(sources[2])));
 assert.equal(raw.results.at(-1).status,'ok');
});

test('public unsupported capability, Node floor, pointer width and endian select the default parser without raw buffers',()=>{
 const sources=['// 😀\r\nconst 中文="😀";document;','const recovered=1;'],raw=run(sources);
 for(const mode of ['unsupported','unsupported-node','unsupported-platform','unsupported-endian']){
  const json=run(sources,mode);assert.deepEqual(json.results.map(normalize),raw.results.map(normalize));assert.equal(json.results.at(-1).status,'ok');
  assert.ok(json.events.filter(e=>e.event==='parse').every(e=>e.raw===false));assert.equal(json.events.filter(e=>e.event==='parse').length,sources.length);
  assert.equal(json.events.filter(e=>e.event==='buffer-checkout'||e.event==='buffer-return').length,0);
  for(const e of json.events.filter(e=>e.event==='profile')){assert.equal(e.profile.parserMode,'json');assert.equal(e.profile.rawAttempts,0);assert.equal(e.profile.fallbackReason,null);}
 }
 const floor=run(sources,'node-floor');assert.deepEqual(floor.results.map(normalize),raw.results.map(normalize));assert.ok(floor.events.filter(e=>e.event==='parse').every(e=>e.raw));
});

test('public eager decoder failure retries JSON once and preserves original syntax errors',()=>{
 const sources=['const valid=1;','const = ;','// 😀\r\nconst 中文="😀";document;'],raw=run(sources,'throw-deserialize'),json=run(sources,'unsupported');
 assert.deepEqual(raw.results.map(normalize),json.results.map(normalize));assert.equal(raw.results[1].diagnostics[0].code,'PARSE_ERROR');
 for(const source of sources){const events=raw.events.filter(e=>e.sourceHash===hash(source));assert.deepEqual(events.filter(e=>e.event==='parse').map(e=>e.raw),[true,false]);}
 for(const e of raw.events.filter(e=>e.event==='profile')){assert.equal(e.profile.parserMode,'json-fallback');assert.equal(e.profile.fallbackReason,'RAW_PARSE_ERROR');assert.equal(e.profile.rawAttempts,1);}
});
