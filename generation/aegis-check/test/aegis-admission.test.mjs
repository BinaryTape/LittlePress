import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {AegisChecker,AEGIS_TARGET} from '@littlepress/generation-aegis-check';
import {manualDeadlines} from './fixtures/manual-deadlines.mjs';
// Verdicts here must not depend on machine speed: no check in this file can reach its deadline.
manualDeadlines();
const hash=source=>createHash('sha256').update(source).digest('hex');

test('public admission preserves Unicode, byte-budget and nesting precedence with exact original positions',async()=>{
  const checker=new AegisChecker();
  try{
    for(const [source,code,line,column] of [
      ['//😀\r\n\ud800','SOURCE_UTF8',2,1],
      ['//你好😀\r\n\udc00','SOURCE_UTF8',2,1],
      ['//中\r//😀\u2028//x\u2029\ud800','SOURCE_UTF8',4,1],
      ['('.repeat(129)+'\ud800','SOURCE_UTF8',1,130],
      ['界'.repeat(349526)+'\ud800','SOURCE_UTF8',1,349527],
      ['('.repeat(129)+'界'.repeat(349526),'SOURCE_BUDGET',1,1],
      ['x'.repeat(1048576)+'\ud800','SOURCE_BUDGET',1,1],
      ['//😀\u2028//中\u2029'+ '('.repeat(129),'SOURCE_NESTING_BUDGET',3,129],
    ]){
      const result=await checker.check({source,target:AEGIS_TARGET},{timeoutMs:5000});
      assert.equal(result.status,'invalid',JSON.stringify(result));
      assert.deepEqual(result.diagnostics.map(({code,line,column})=>({code,line,column})),[{code,line,column}]);
      if(code!=='SOURCE_NESTING_BUDGET'){assert.equal(result.sourceHash,null);assert.equal(result.sourceBytes,null);}
      else assert.equal(result.sourceHash,hash(source));
    }
    for(const source of ['\ufeffconst value="你好😀";\r\nvalue;','//😀\r\nconst value=1;','/*'+ '界'.repeat(349523)+'*/']){
      const result=await checker.check({source,target:AEGIS_TARGET},{timeoutMs:5000});
      assert.equal(result.status,'ok',JSON.stringify(result));
      assert.equal(result.sourceHash,hash(source));
      assert.equal(result.sourceBytes,Buffer.byteLength(source,'utf8'));
    }
    const source='\ufeff//😀\r\n  document;';
    const located=await checker.check({source,target:AEGIS_TARGET});
    assert.deepEqual(located.diagnostics.map(({line,column})=>({line,column})),[{line:2,column:3}]);
  }finally{await checker.close();}
});

test('public admission combines BOM, Chinese, emoji, CRLF and surrogate/budget precedence, then recovers',async()=>{
  const checker=new AegisChecker();
  const prefix='\ufeff// 中文😀\r\n';
  try{
    const fixtures=[
      {source:prefix+"const 中文 = '😀'; \ud800",code:'SOURCE_UTF8',line:2,column:18},
      {source:prefix+'('.repeat(129)+'\udc00',code:'SOURCE_UTF8',line:2,column:130},
      {source:prefix+'('.repeat(129)+'界'.repeat(349526)+'\ud800',code:'SOURCE_UTF8',line:2,column:349656},
      {source:prefix+'('.repeat(129)+'界'.repeat(349526),code:'SOURCE_BUDGET',line:1,column:1},
      {source:prefix+'x'.repeat(1048576)+'\ud800',code:'SOURCE_BUDGET',line:1,column:1},
      {source:prefix+'('.repeat(129),code:'SOURCE_NESTING_BUDGET',line:2,column:129},
    ];
    for(const {source,code,line,column} of fixtures){
      const result=await checker.check({source,target:AEGIS_TARGET},{timeoutMs:5000});
      assert.equal(result.status,'invalid',JSON.stringify(result));
      assert.deepEqual(result.diagnostics.map(({code,line,column})=>({code,line,column})),[{code,line,column}]);
      assert.deepEqual(result.unchecked,[]);
      const admitted=code==='SOURCE_NESTING_BUDGET';
      assert.equal(result.sourceHash,admitted?hash(source):null);
      assert.equal(result.sourceBytes,admitted?Buffer.byteLength(source):null);
      assert.equal(result.timings.parseMs,null);assert.equal(result.timings.compileMs,null);
      const good=prefix+"const 中文 = '😀'; 中文;";
      const recovered=await checker.check({source:good,target:AEGIS_TARGET},{timeoutMs:5000});
      assert.equal(recovered.status,'ok',JSON.stringify(recovered));
      assert.equal(recovered.sourceHash,hash(good));assert.equal(recovered.sourceBytes,Buffer.byteLength(good));
      assert.ok(recovered.checked.some(d=>d.code==='QUICKJS_COMPILED'));
    }
  }finally{await checker.close();}
});

test('public Unicode coordinates use UTF-16 columns after emoji and CRLF, including an initial BOM',async()=>{
  const checker=new AegisChecker();
  try{
    const sample="// 😀\r\nconst 中文 = '😀'; document;";
    assert.equal(sample.split('\r\n')[1].indexOf('document')+1,18);
    for(const source of [sample,'\ufeff'+sample]){
      const result=await checker.check({source,target:AEGIS_TARGET},{timeoutMs:5000});
      assert.equal(result.status,'invalid',JSON.stringify(result));
      assert.equal(result.sourceHash,hash(source));assert.equal(result.sourceBytes,Buffer.byteLength(source));
      assert.deepEqual(result.diagnostics.map(({code,line,column})=>({code,line,column})),[{code:'GLOBAL_DENIED',line:2,column:18}]);
      assert.deepEqual(result.unchecked,[]);
    }
    const good="\ufeff// 😀中文\r\nconst 中文 = '😀'; 中文;";
    const result=await checker.check({source:good,target:AEGIS_TARGET},{timeoutMs:5000});
    assert.equal(result.status,'ok',JSON.stringify(result));assert.equal(result.sourceHash,hash(good));
    assert.equal(result.sourceBytes,Buffer.byteLength(good));
  }finally{await checker.close();}
});
