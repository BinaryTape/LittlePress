import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import test, {after} from 'node:test';
import {AegisChecker,AEGIS_TARGET} from '@littlepress/generation-aegis-check';
import {parseAegisEnvelope} from '@littlepress/ui-foundation-contracts/aegis-runtime';
import {manualDeadlines} from './fixtures/manual-deadlines.mjs';
// Verdicts here must not depend on machine speed: no check in this file can reach its deadline.
manualDeadlines();

const artifact={inputs:{},outputs:{data:{type:'json',nullable:true}},required_actions:['device.open'],client_effects:[]};
const context={target:AEGIS_TARGET,artifact};
const records=[];
after(()=>{
  if(process.env.AEGIS_FIX_EVIDENCE){
    const output=path.resolve(process.env.AEGIS_FIX_EVIDENCE);
    fs.mkdirSync(output,{recursive:true});
    fs.writeFileSync(path.join(output,'public-regressions.json'),JSON.stringify({node:process.version,records},null,2)+'\n');
  }
});
async function inspect(checker,source){
  const result=await checker.check({...context,source},{timeoutMs:5000});
  records.push({source,result});
  return result;
}
function bounded(result){
  for(const key of ['diagnostics','checked','unchecked']){
    assert.ok(result[key].length<=100,`${key}: ${result[key].length}`);
    for(const item of result[key]){
      assert.ok(item.message.length<=512);
      assert.ok(item.hint===undefined || item.hint.length<=256);
      assert.ok(item.path===undefined || item.path.length<=256);
    }
  }
}
function envelope(method,value){
  return {bridge_version:1,instance_id:'check',session_id:'check',execution_epoch:1,request_id:'check',
    kind:method==='invoke'?'invoke':'set_output',
    payload:method==='invoke'?{name:'device.open',args:value,invocation_id:'x'}:{name:'data',value,expected_revision:0}};
}

for(const method of ['invoke','setOutput'])test(`public ${method} validates actual literal payloads through the owner envelope`,async()=>{
  const checker=new AegisChecker();
  const call=expression=>method==='invoke'?`lp.invoke("device.open",${expression},{invocationId:"x"});`:`lp.setOutput("data",${expression},{expectedRevision:0});`;
  try{
    for(const [expression,value] of [
      ['1e999',Infinity],
      [JSON.stringify('x'.repeat(33000)),'x'.repeat(33000)],
      [JSON.stringify('界'.repeat(11000)),'界'.repeat(11000)],
    ]){
      assert.throws(()=>parseAegisEnvelope(envelope(method,value)));
      const result=await inspect(checker,call(expression));
      assert.equal(result.status,'invalid',JSON.stringify(result));
      assert.ok(result.diagnostics.some(d=>d.code==='PAYLOAD_INVALID' && d.phase==='contract'));
      bounded(result);
    }
    for(const value of [null,42,{finite:true},'x'.repeat(32000)]){
      assert.doesNotThrow(()=>parseAegisEnvelope(envelope(method,value)));
      const result=await inspect(checker,call(JSON.stringify(value)));
      assert.equal(result.status,'ok',JSON.stringify(result));
      assert.deepEqual(result.unchecked,[]);
    }
    const dynamic=await inspect(checker,`function f(payload){${call('payload')}}`);
    assert.equal(dynamic.status,'unchecked');
    assert.ok(dynamic.unchecked.some(d=>d.code==='DYNAMIC_PAYLOAD'));
  }finally{await checker.close();}
});

test('public diagnostics, checked and unchecked lists stay bounded including engine errors',async()=>{
  const checker=new AegisChecker();
  try{
    for(const source of [
      'document;'.repeat(100)+'{ using x=null; }',
      'eval;'.repeat(150),
      'lp.present({state_revision:0,summary:"A",primitives:[],targets:[]});'.repeat(150),
      'absent'+'x'.repeat(1000)+';',
      'lp.invoke("device.open",{}, {'+'x'.repeat(1000)+':0,invocationId:"x"});',
    ])bounded(await inspect(checker,source));
    const limited=await inspect(checker,'document;'.repeat(100)+'{ using x=null; }');
    assert.equal(limited.status,'invalid');
    assert.equal(limited.diagnostics.length,100);
  }finally{await checker.close();}
});

test('public engine diagnostics preserve original Unicode line and column at the limit',async()=>{
  const checker=new AegisChecker();
  try{
    const source='document;\n'.repeat(99)+'const label="你好😀"; { using value = null; }';
    const result=await inspect(checker,source);
    bounded(result);
    assert.equal(result.diagnostics.length,100);
    const diagnostic=result.diagnostics.find(d=>d.code==='ENGINE_SYNTAX');
    assert.ok(diagnostic,JSON.stringify(result));
    assert.equal(diagnostic.line,100);
    // QuickJS reads "using" as an identifier and reports the following binding token.
    assert.equal(diagnostic.column,source.split('\n')[99].indexOf('value')+1);
  }finally{await checker.close();}
});

test('public new.target is legal and agrees with the fixed QuickJS engine',async()=>{
  const checker=new AegisChecker();
  try{
    const result=await inspect(checker,'function F(){return new.target}; new F();');
    assert.equal(result.status,'ok',JSON.stringify(result));
    assert.ok(result.checked.some(d=>d.code==='QUICKJS_COMPILED'));
    const {newQuickJSWASMModuleFromVariant}=await import('quickjs-emscripten');
    const {default:variant}=await import('@jitl/quickjs-singlefile-browser-release-sync');
    const engine=await newQuickJSWASMModuleFromVariant(variant),vm=engine.newContext();
    try{
      const executed=vm.evalCode('function F(){return new.target}; new F()===F;','fixed-fixture.js',{type:'global'});
      try{assert.equal(executed.error,undefined);assert.equal(vm.dump(executed.value),true);}finally{executed.dispose();}
    }finally{vm.dispose();}
  }finally{await checker.close();}
});

test('public import.meta and dynamic import remain rejected',async()=>{
  const checker=new AegisChecker();
  try{
    for(const source of ['import.meta;','import("module");']){
      const result=await inspect(checker,source);
      assert.equal(result.status,'invalid');
      assert.ok(result.diagnostics.some(d=>['PARSE_ERROR','MODULE_DENIED'].includes(d.code)));
    }
  }finally{await checker.close();}
});
