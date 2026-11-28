import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {inspectAegisProgram as check} from '../dist/aegis/inspect.js';
import {AegisChecker,AEGIS_TARGET} from '@littlepress/generation-aegis-check';
import {manualDeadlines} from './fixtures/manual-deadlines.mjs';
// Verdicts here must not depend on machine speed: no check in this file can reach its deadline.
manualDeadlines();

const hash=source=>createHash('sha256').update(source).digest('hex');
function budget(result,line,column){
  assert.equal(result.status,'invalid',JSON.stringify(result));
  assert.deepEqual(result.unchecked,[]);
  assert.deepEqual(result.diagnostics.map(({phase,code,line,column})=>({phase,code,line,column})),[
    {phase:'source',code:'SOURCE_NESTING_BUDGET',line,column},
  ]);
  assert.ok(result.diagnostics[0].message.length<=512);
  assert.ok(result.diagnostics[0].hint.length<=256);
  for(const stage of ['parseMs','astMs','rulesMs','engineLoadMs','compileMs'])assert.equal(result.timings[stage],null,stage);
}

test('exact 20000-opening-parenthesis reproducer returns bounded preflight diagnostic in a real Node process',()=>{
  const url=new URL('../dist/aegis/inspect.js',import.meta.url).href;
  const script=`import {inspectAegisProgram} from ${JSON.stringify(url)};
    const stages=[];
    const result=await inspectAegisProgram('('.repeat(20000)+';',{onProgress:progress=>stages.push(progress.stage)});
    console.log(JSON.stringify({result,stages}));`;
  const run=spawnSync(process.execPath,['--input-type=module','--eval',script],{encoding:'utf8',timeout:10000,maxBuffer:8192});
  assert.equal(run.error,undefined,String(run.error));
  assert.equal(run.signal,null,run.stderr);
  assert.equal(run.status,0,run.stdout+run.stderr);
  assert.ok(Buffer.byteLength(run.stdout)<4096);
  const {result,stages}=JSON.parse(run.stdout);
  budget(result,1,129);
  assert.equal(result.sourceHash,hash('('.repeat(20000)+';'));
  assert.deepEqual(stages,[],'the reproducer must not enter Oxc, AST or QuickJS');
});

test('public process checker rejects the exact depth sample and stays usable',async()=>{
  const checker=new AegisChecker();
  try{
    budget(await checker.check({source:'('.repeat(20000)+';',target:AEGIS_TARGET}),1,129);
    const next=await checker.check({source:'const local=1;',target:AEGIS_TARGET});
    assert.equal(next.status,'ok',JSON.stringify(next));
    assert.equal(next.transport.processStartupMs,0,'preflight rejection must not crash or replace the child');
  }finally{await checker.close();}
});

test('128 raw delimiter layers are admitted and the 129th is rejected',async()=>{
  const admitted=await check('('.repeat(128)+'0'+')'.repeat(128)+';');
  assert.equal(admitted.status,'ok',JSON.stringify(admitted));
  for(const opening of ['(','[','{'])budget(await check(opening.repeat(20000)+';'),1,129);
  budget(await check('([{'.repeat(43)),1,129);
});

test('depth diagnostic preserves CRLF and UTF-16 source coordinates',async()=>{
  const source='// 你好😀\r\n'+ '('.repeat(20000)+';';
  const result=await check(source);
  budget(result,2,129);
  assert.equal(result.sourceHash,hash(source));
  const inline='/*😀*/'+ '('.repeat(129)+';';
  budget(await check(inline),1,135);
});

test('raw delimiter admission is conservative inside strings, comments and regexps',async()=>{
  for(const source of [
    `const value="${'('.repeat(129)}";`,
    `// ${'('.repeat(129)}\n0;`,
    `const value=/${'['.repeat(129)}/;`,
  ]){
    const result=await check(source);
    assert.equal(result.diagnostics[0].code,'SOURCE_NESTING_BUDGET');
    assert.equal(result.timings.parseMs,null);
  }
  assert.equal((await check('const value="([{}])"; /* ([{}]) */')).status,'ok');
  assert.equal((await check('void(0);'.repeat(1000))).status,'ok','depth is not a cumulative delimiter count');
});
