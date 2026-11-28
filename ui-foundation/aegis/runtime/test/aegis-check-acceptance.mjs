import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import test, {after} from 'node:test';

// Explicit integration acceptance: the caller supplies the service-owned CLI.
// This file is intentionally outside test/*.test.mjs; the SDK has no Core dependency.
const checker = process.env.AEGIS_CHECK_CLI;
assert.ok(checker && path.isAbsolute(checker), 'Set AEGIS_CHECK_CLI to the absolute path of the built service checker CLI.');
const output = process.env.AEGIS_CHECK_EVIDENCE ? path.resolve(process.env.AEGIS_CHECK_EVIDENCE) : undefined;
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-check-acceptance-'));
const artifact = {inputs:{},outputs:{selectedId:{type:'string',nullable:true}},required_actions:['device.open'],client_effects:[]};
const artifactPath = path.join(directory, 'artifact.json');
fs.writeFileSync(artifactPath, JSON.stringify(artifact));
const records = [];
after(() => {
  if (output) {
    fs.mkdirSync(output, {recursive:true});
    fs.writeFileSync(path.join(output, 'acceptance.json'), JSON.stringify({checker,node:process.version,scope:'static-only; no entry, frame, interaction, WebView or runtime exception validation',records},null,2)+'\n');
  }
  fs.rmSync(directory, {recursive:true,force:true});
});
function check(source, {overBudget=false}={}) {
  const file = path.join(directory, 'source.js');
  fs.writeFileSync(file, source);
  const run = spawnSync(process.execPath, [checker,file,'--artifact',artifactPath,'--timeout-ms','5000'], {encoding:'utf8',timeout:10000});
  assert.equal(run.error, undefined, String(run.error));
  assert.equal(run.signal, null, run.stderr);
  assert.ok([0,1,2].includes(run.status), run.stdout+run.stderr);
  const result = JSON.parse(run.stdout);
  assert.equal(run.status, result.status==='ok'?0:result.status==='invalid'?1:2);
  assert.equal(result.sourceHash, overBudget ? null : createHash('sha256').update(source).digest('hex'));
  records.push({source,exit:run.status,result});
  return result;
}
function incomplete(source, code) {
  const result = check(source);
  assert.equal(result.status, 'unchecked', JSON.stringify(result));
  assert.deepEqual(result.diagnostics, []);
  assert.ok(result.unchecked.some(item=>item.code===code), JSON.stringify(result));
}

for (const source of [
  'const api = globalThis.lp; api.draw({});',
  'const realm = globalThis.globalThis; realm.fetch("https://example.com");',
]) test(`globalThis API-root alias remains unchecked: ${source}`,()=>incomplete(source,'API_ALIAS'));

for (const source of [
  'function consume(value){} consume(globalThis.lp);',
  'function consume(value){} consume(globalThis.globalThis);',
  'const {draw} = globalThis.lp; draw({});',
  'const {lp: api} = globalThis; api.draw({});',
  'const {fetch} = globalThis.globalThis; fetch("https://example.com");',
  'const api = globalThis["lp"]; api.draw({});',
]) test(`API-root values and destructuring stay unchecked: ${source}`,()=>incomplete(source,'API_ALIAS'));

for (const source of [
  'function read(key){return globalThis[key];}',
  'function read(key){return globalThis.lp[key];}',
]) test(`dynamic API member stays unchecked: ${source}`,()=>incomplete(source,'DYNAMIC_MEMBER'));

for (const [source,name] of [
  ['(()=>arguments)();','arguments'],
  ['function f(a = document) { var document; return a }; f();','document'],
]) test(`body bindings cannot hide unavailable globals: ${source}`,()=>{
  const result = check(source);
  assert.equal(result.status,'invalid');
  assert.ok(result.diagnostics.some(item=>item.code==='GLOBAL_DENIED' && item.message.includes(name)),JSON.stringify(result));
});

for (const source of [
  'function f(document, a = document) { var document; return a }; f(1);',
  'function f() { var document = 1; return document; }; f();',
  'function f() { return (()=>arguments[0])(); }; f(1);',
]) test(`legal local and inherited bindings stay valid: ${source}`,()=>{
  const result = check(source);
  assert.equal(result.status,'ok',JSON.stringify(result));
  assert.deepEqual(result.unchecked,[]);
});

for (const source of ['throw new Error("entry must not execute");','while(true){}']) {
  test(`static ok makes no execution claim: ${source}`,()=>{
    const result=check(source);
    assert.equal(result.status,'ok',JSON.stringify(result));
    assert.deepEqual(result.unchecked,[]);
    assert.ok(result.checked.some(item=>item.code==='QUICKJS_COMPILED'));
    assert.ok(!result.checked.some(item=>/executed|first_frame|layout|webview/i.test(item.code)));
  });
}

for (const source of [
  'lp.setOutput("selectedId", null, {expectedRevision:0, expectedRevison:0});',
  'lp.invoke("device.open", {}, {invocationId:"open-1", invocationID:"typo"});',
]) test(`generation checker policy still catches extra option spellings: ${source}`,()=>{
  const result = check(source);
  assert.equal(result.status,'invalid');
  assert.ok(result.diagnostics.some(item=>item.code==='OPTION_KEY_INVALID'),JSON.stringify(result));
});

test('malformed source retains a parse failure and its source hash',()=>{
  const result=check('const value = ;');
  assert.equal(result.status,'invalid');
  assert.ok(result.diagnostics.some(item=>item.code==='PARSE_ERROR'));
});

test('UTF-8 source beyond 1 MiB is retained as an explicit budget failure',()=>{
  const source='//'+ '界'.repeat(Math.ceil(1_048_576/3));
  assert.ok(Buffer.byteLength(source,'utf8')>1_048_576);
  const result=check(source,{overBudget:true});
  assert.equal(result.status,'invalid');
  assert.ok(result.diagnostics.some(item=>item.code==='SOURCE_BUDGET'));
  assert.ok(!result.checked.some(item=>item.code==='QUICKJS_COMPILED'));
});
