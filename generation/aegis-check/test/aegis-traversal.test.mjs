import assert from 'node:assert/strict';
import test from 'node:test';
import {channel} from 'node:diagnostics_channel';
import {createHash} from 'node:crypto';
import {AegisChecker,AEGIS_TARGET} from '@littlepress/generation-aegis-check';
import {inspectAegisProgram} from '../dist/aegis/inspect.js';
import {manualDeadlines} from './fixtures/manual-deadlines.mjs';
// Verdicts here must not depend on machine speed: no check in this file can reach its deadline.
manualDeadlines();
const hash=source=>createHash('sha256').update(source).digest('hex');
const position=(source,name)=>{const offset=source.indexOf(name),prefix=source.slice(0,offset).split('\n');return {line:prefix.length,column:prefix.at(-1).length+1};};

test('public traversal preserves visitor order, shorthand reads and switch discriminant parent scope',async()=>{
  const checker=new AegisChecker();
  const source="// 😀\r\nconst x = {document, fetch: 1, [window.name]: localStorage};\r\nswitch (navigator) { case 0: let navigator; break; }\r\n(()=>arguments)();";
  try{
    const result=await checker.check({source,target:AEGIS_TARGET},{timeoutMs:5000});
    assert.equal(result.status,'invalid');assert.equal(result.sourceHash,hash(source));assert.equal(result.sourceBytes,Buffer.byteLength(source));
    assert.deepEqual(result.diagnostics.map(({code,line,column})=>({code,line,column})),
      ['document','window','localStorage','navigator','arguments'].map(name=>({code:'GLOBAL_DENIED',...position(source,name)})));
    const aliases=await checker.check({source:"const api=globalThis.lp; const realm=globalThis.globalThis; api.draw({}); realm.fetch('x');",target:AEGIS_TARGET},{timeoutMs:5000});
    assert.equal(aliases.status,'unchecked');assert.deepEqual(aliases.diagnostics,[]);
    assert.deepEqual(aliases.unchecked.map(d=>d.code),['API_ALIAS','API_ALIAS']);
  }finally{await checker.close();}
});

test('public AST budget counts all 100000 visits including nodes without policy rules',async()=>{
  const checker=new AegisChecker();
  try{
    const source=';'.repeat(99999);
    const exact=await checker.check({source,target:AEGIS_TARGET},{timeoutMs:5000});
    assert.equal(exact.status,'ok',JSON.stringify(exact));assert.equal(exact.sourceHash,hash(source));
    assert.ok(exact.checked.some(d=>d.code==='QUICKJS_COMPILED'));
    const overflowSource=source+';';
    const overflow=await checker.check({source:overflowSource,target:AEGIS_TARGET},{timeoutMs:5000});
    assert.equal(overflow.status,'invalid');assert.equal(overflow.sourceHash,hash(overflowSource));assert.equal(overflow.sourceBytes,100000);
    assert.deepEqual(overflow.diagnostics.map(({code,line,column})=>({code,line,column})),[{code:'AST_BUDGET',line:1,column:100000}]);
    assert.ok(!overflow.checked.some(d=>d.code==='QUICKJS_COMPILED'));
    const recovered=await checker.check({source:'const value=1;',target:AEGIS_TARGET},{timeoutMs:5000});assert.equal(recovered.status,'ok');
  }finally{await checker.close();}
});

test('internal AST observations separate first materialization from scope without adding public fields',async()=>{
  const observations=[],profile=channel('littlepress.aegis.ast-profile'),listener=record=>observations.push(record);
  profile.subscribe(listener);
  try{
    const source='const values=[1n,/x/];';
    const result=await inspectAegisProgram(source);
    assert.equal(result.status,'ok');assert.equal(observations.length,1);
    const observation=observations[0];assert.equal(observation.sourceHash,hash(source));
    for(const name of ['parseSyncMs','parseErrorsMs','programMs','scopeMs','rulesMs'])assert.ok(observation[name]>=0,name);
    assert.ok(result.timings.astMs+1e-6>=observation.programMs+observation.scopeMs);
    assert.equal(observation.nodeCount,observation.ruleEntries,'all entries remain after rejecting the filtered-entry candidate');
    assert.ok(!('programMs' in result.timings));assert.ok(!('profile' in result));
    await inspectAegisProgram('const = ;');assert.equal(observations[1].programMs,null);
    await inspectAegisProgram(';'.repeat(100000));assert.equal(observations[2].nodeCount,100000);assert.equal(observations[2].ruleEntries,100000);
  }finally{profile.unsubscribe(listener);}
});
