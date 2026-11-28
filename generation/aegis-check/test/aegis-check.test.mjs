import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { inspectAegisProgram as checkAegisProgram, AEGIS_CHECK_SOURCE_BYTES } from '../dist/aegis/inspect.js';

const artifact = { inputs: {}, outputs: { selectedId: { type: 'string', nullable: true } }, required_actions: ['device.open'], client_effects: [] };
const check = source => checkAegisProgram(source, { artifact });
const has = (result, code, list = 'diagnostics') => assert.ok(result[list].some(d => d.code === code), JSON.stringify(result));
const frame = '{state_revision:0,summary:"Ready",primitives:[],targets:[]}';
// CLI runs assert verdicts and exit codes, so their checker never reaches its deadline on a slow machine.
const noDeadlines = ['--import', fileURLToPath(new URL('fixtures/no-deadlines.mjs', import.meta.url))];

for (const name of ['relationships', 'city-walk', 'neon-breaker', 'snake']) {
  test(`existing ${name} script passes language, policy and compile-only checks`, async () => {
    const source = fs.readFileSync(new URL(`../../../ui-foundation/aegis/runtime/examples/${name}.js`, import.meta.url), 'utf8');
    const result = await checkAegisProgram(source);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.status, 'unchecked', 'example frames depend on runtime state');
    has(result, 'QUICKJS_COMPILED', 'checked');
    has(result, 'DYNAMIC_FRAME', 'unchecked');
  });
}

test('stable fully checked result for literal frames and declared literal names', async () => {
  const source = `lp.present(${frame}); lp.setOutput('selectedId','x',{expectedRevision:0}); lp.invoke('device.open',{}, {invocationId:'open-1'});`;
  const result = await check(source);
  assert.equal(result.status, 'ok', JSON.stringify(result));
  assert.deepEqual(result.diagnostics, []);
  assert.deepEqual(result.unchecked, []);
  has(result, 'FRAME_VALID', 'checked');
  const again = await check(source);
  assert.deepEqual({ ...result, timings: null }, { ...again, timings: null });
});

for (const source of ['const = ;', 'await lp.ready();', 'import x from "x";', 'export const x=1;', 'import.meta;', 'let x; let x;']) {
  test(`global script syntax and semantic rejection: ${source}`, async () => {
    const result = await check(source);
    assert.equal(result.status, 'invalid');
    has(result, 'PARSE_ERROR');
    assert.ok(!result.checked.some(d => d.phase === 'engine'), 'parse errors stop later phases');
  });
}

for (const source of ['document.body;', 'fetch("x");', 'window.location;', 'localStorage.getItem("x");', 'new Worker("x");', 'process.exit();', 'require("fs");', 'console.log("x");', 'navigator;', 'XMLHttpRequest;', 'setTimeout(()=>{},1);']) {
  test(`unavailable global: ${source}`, async () => {
    const result = await check(source);
    assert.equal(result.status, 'invalid');
    has(result, 'GLOBAL_DENIED');
  });
}
for (const source of ['globalThis.fetch();', 'globalThis["fetch"]();', 'globalThis.noSuchMember;', 'globalThis.globalThis.document;', 'globalThis.lp.draw();']) {
  test(`fixed globalThis allowlist: ${source}`, async () => {
    const result = await check(source);
    assert.equal(result.status, 'invalid');
    assert.ok(result.diagnostics.some(d => ['GLOBAL_MEMBER_DENIED', 'LP_MEMBER_DENIED'].includes(d.code)));
  });
}
for (const source of ['lp.draw();', 'lp["draw"]();', 'lp?.draw?.();', 'lp["d\\u0072aw"]();']) {
  test(`unknown lp member: ${source}`, async () => has(await check(source), 'LP_MEMBER_DENIED'));
}

test('local scopes and property names do not masquerade as forbidden globals', async () => {
  const result = await check(`
    const x = {document:1, fetch:2}; x.document;
    function f({fetch}, document = 1) { return fetch + document; }
    try {} catch (document) { document; }
    { const fetch = 1; fetch; }
    for (let document of [1]) { document; }
    class Device { fetch() { return 1; } }
  `);
  assert.equal(result.status, 'ok', JSON.stringify(result));
  for (const source of ['{let fetch=1;} fetch();', 'function f(document){} document;', 'for(let fetch of []){} fetch();',
    'function f(x=fetch()){var fetch=1;}', 'switch(fetch()){case 0: let fetch=1;}', '(()=>arguments)();']) has(await check(source), 'GLOBAL_DENIED');
});

test('object shorthand values are references, while property keys and destructuring names are not', async () => {
  const result = await check('const x={document};');
  assert.equal(result.status, 'invalid', JSON.stringify(result));
  assert.deepEqual(result.unchecked, []);
  assert.deepEqual(result.diagnostics.map(({code,line,column}) => ({code,line,column})), [
    {code:'GLOBAL_DENIED', line:1, column:10},
  ], 'a shorthand reports its value reference exactly once');
  for (const source of [
    'const x={document: 1};',
    'const {document}={document: 1}; document;',
    'const document=1; const x={document};',
    'function f({document}) { return {document}; } f({document:1});',
  ]) {
    const local = await check(source);
    assert.equal(local.status, 'ok', JSON.stringify({source, result:local}));
    assert.deepEqual(local.diagnostics, []);
    assert.deepEqual(local.unchecked, []);
  }
  has(await check('const x={[document]:1};'), 'GLOBAL_DENIED');
  has(await check('const {value=document}={};'), 'GLOBAL_DENIED');
});

test('parameter defaults cannot see body vars, while body vars and parameter bindings remain local', async () => {
  // These fixed fixtures execute only in the test, never in the checker request path.
  const { newQuickJSWASMModuleFromVariant } = await import('quickjs-emscripten');
  const { default: variant } = await import('@jitl/quickjs-singlefile-browser-release-sync');
  const engine = await newQuickJSWASMModuleFromVariant(variant);
  for (const [source, expected, value] of [
    ['function f(a = document) { var document; return a }\nf();', 'invalid'],
    ['const f = function(a = document) { var document; return a }; f();', 'invalid'],
    ['const f = (a = document) => { var document; return a }; f();', 'invalid'],
    ['function f() { var document = 1; return document }\nf();', 'ok', 1],
    ['function f(a = 1) { var document = a; return document }\nf();', 'ok', 1],
    ['function f(document, a = document) { var document; return a }\nf(1);', 'ok', 1],
    ['function f() { return document; var document }\nf();', 'ok', undefined],
  ]) {
    const result = await check(source);
    assert.equal(result.status, expected, JSON.stringify({source, result}));
    assert.deepEqual(result.unchecked, []);
    if (expected === 'invalid') {
      const diagnostic = result.diagnostics.find(item => item.code === 'GLOBAL_DENIED');
      assert.ok(diagnostic, JSON.stringify(result));
      assert.match(diagnostic.message, /document/);
      if (source.startsWith('function f(a = document)')) {
        assert.deepEqual([diagnostic.line, diagnostic.column], [1, 16]);
      }
    } else assert.deepEqual(result.diagnostics, []);
    const context = engine.newContext();
    try {
      const executed = context.evalCode(source, 'parameter-scope-fixture.js', {type:'global'});
      if (executed.error) {
        try {
          assert.equal(expected, 'invalid', source);
          const error = context.dump(executed.error);
          assert.equal(error.name, 'ReferenceError');
          assert.match(error.message, /document.*not defined/);
        } finally { executed.error.dispose(); }
      } else {
        try {
          assert.equal(expected, 'ok', source);
          assert.equal(context.dump(executed.value), value);
        } finally { executed.value.dispose(); }
      }
    } finally { context.dispose(); }
  }
});

test('Annex B block functions are conservative only in non-strict code',async()=>{
  const body='function f(){ {function fetch(){return 1;}} return fetch();} f();';
  for(const prefix of ['', '"use\\x20strict";']){
    const result=await check(prefix+body);
    assert.equal(result.status,'unchecked',JSON.stringify(result));
    assert.deepEqual(result.diagnostics,[]);
    has(result,'ANNEX_B_SCOPE','unchecked');
  }
  has(await check('"use strict";'+body),'GLOBAL_DENIED');
  has(await check('""; "use strict";'+body),'GLOBAL_DENIED');
  has(await check('function f(){"use strict"; {function fetch(){return 1;}} return fetch();} f();'),'GLOBAL_DENIED');
  has(await check('function f(){"";"use strict"; {function fetch(){return 1;}} return fetch();} f();'),'GLOBAL_DENIED');
});

test('option spellings are specific to each lp method, even with dynamic values or spreads', async () => {
  for (const source of [
    'lp.invoke("device.open",{}, {invocationID:"x"});',
    'lp.setOutput("selectedId",null, {expectedRevison:0});',
    'lp.setOutput("selectedId",null, {expectedrevision:0});',
    'lp.setOutput("selectedId",null, {invocationId:"x"});',
    'lp.invoke("device.open",{}, {expectedRevision:0});',
    'function f(x) {lp.invoke("device.open",{}, {...x, invocationID:x});}',
  ]) {
    const result = await check(source);
    assert.equal(result.status, 'invalid');
    has(result, 'OPTION_KEY_INVALID');
  }
  has(await check('lp.invoke("device.open",{}, {invocationId:3});'), 'OPTION_VALUE_INVALID');
  has(await check('lp.setOutput("selectedId",null, {expectedRevision:-1});'), 'OPTION_VALUE_INVALID');
});

test('literal frame validation reuses schema and duplicate-target rules', async () => {
  const invalid = await check('lp.present({state_revision:0,summary:"Ready",primitives:[{type:"html"}],targets:[]});');
  has(invalid, 'FRAME_INVALID');
  assert.equal(invalid.diagnostics.find(d => d.code === 'FRAME_INVALID').phase, 'contract');
  has(await check('lp.present({state_revision:0,summary:"Ready",primitives:[],targets:[],extra:true});'), 'FRAME_INVALID');
  has(await check('lp.present(null);'), 'FRAME_INVALID');
  has(await check('lp.present({state_revision:-1,summary:"Ready",primitives:[],targets:[]});'), 'FRAME_INVALID');
  has(await check('lp.present({state_revision:"0",summary:"Ready",primitives:[],targets:[]});'), 'FRAME_INVALID');
  has(await check('lp.present({state_revision:0,summary:"Ready",primitives:[],targets:[{id:"a",label:"A",x:0,y:0,width:1,height:1,selected:false,movable:false},{id:"a",label:"A",x:0,y:0,width:1,height:1,selected:false,movable:false}]});'), 'FRAME_INVALID');
});

test('final option values follow JavaScript overwrite order, with unknown overwrites unchecked',async()=>{
  const valid=await check('lp.invoke("device.open",{}, {invocationId:3,invocationId:"last"});');
  assert.equal(valid.status,'ok',JSON.stringify(valid));
  has(await check('lp.invoke("device.open",{}, {invocationId:"first",invocationId:3});'),'OPTION_VALUE_INVALID');
  for(const source of [
    'function f(x){lp.setOutput("selectedId",null, {expectedRevision:-1,...x});}',
    'function f(key){lp.invoke("device.open",{}, {invocationId:3,[key]:"maybe-valid"});}',
  ]){
    const result=await check(source);
    assert.equal(result.status,'unchecked',JSON.stringify(result));
    assert.deepEqual(result.diagnostics,[]);
    has(result,'DYNAMIC_OPTION_VALUE','unchecked');
  }
});

test('literal analysis depth reports its own incomplete boundary rather than claiming schema coverage',async()=>{
  const deep='{x:'.repeat(35)+'0'+'}'.repeat(35);
  const result=await check(`lp.present({state_revision:0,summary:"Ready",primitives:[],targets:[],extra:${deep}});`);
  assert.equal(result.status,'unchecked',JSON.stringify(result));
  has(result,'LITERAL_ANALYSIS_BUDGET','unchecked');
  assert.ok(!result.checked.some(d=>d.code==='FRAME_VALID'));
});

test('action, output and effect names must belong to artifact declarations', async () => {
  has(await check('lp.invoke("unknown",{}, {invocationId:"x"});'), 'ACTION_UNDECLARED');
  has(await check('lp.setOutput("unknown",null,{expectedRevision:0});'), 'OUTPUT_UNDECLARED');
  has(await check('lp.setOutput("toString",null,{expectedRevision:0});'), 'OUTPUT_UNDECLARED');
  has(await check('lp.openUrl("https://example.com");'), 'EFFECT_UNDECLARED');
  const noContext = await checkAegisProgram('lp.invoke("unknown",{}, {invocationId:"x"});');
  assert.equal(noContext.status, 'unchecked');
  has(noContext, 'ARTIFACT_CONTEXT_MISSING', 'unchecked');
});

test('dynamic values, aliases, computed members and code are explicitly unchecked', async () => {
  for (const [source, code] of [
    ['function f(frame){lp.present(frame);}', 'DYNAMIC_FRAME'],
    ['function f(revision){lp.present({state_revision:revision,summary:"Ready",primitives:[],targets:[]});}', 'DYNAMIC_FRAME'],
    ['(async()=>{const {state}=await lp.ready();lp.present({state_revision:state.revision+1,summary:"A",primitives:[],targets:[]});})();', 'DYNAMIC_FRAME'],
    ['function f(name){lp.invoke(name,{}, {invocationId:"x"});}', 'DYNAMIC_NAME'],
    ['function f(options){lp.invoke("device.open",{},options);}', 'DYNAMIC_OPTIONS'],
    ['function f(id){lp.invoke("device.open",{}, {invocationId:id});}', 'DYNAMIC_OPTION_VALUE'],
    ['function f(x){lp.setOutput("selectedId",x,{expectedRevision:0});}', 'DYNAMIC_PAYLOAD'],
    ['function f(key){lp[key]();}', 'DYNAMIC_MEMBER'],
    ['function f(key){globalThis[key];}', 'DYNAMIC_MEMBER'],
    ['const x=lp; x.draw();', 'API_ALIAS'],
    ['const x=globalThis.lp; x.draw();', 'API_ALIAS'],
    ['const present=lp.present; present({});', 'API_ALIAS'],
    ['const {present}=lp; present({});', 'API_ALIAS'],
    ['function f(lp){lp.draw();}', 'SHADOWED_API'],
    ['eval("lp.draw()");', 'DYNAMIC_CODE'],
    ['Function("lp.draw()");', 'DYNAMIC_CODE'],
    ['({}).constructor.constructor("lp.draw()");', 'DYNAMIC_CODE'],
    ['lp.present({get summary(){throw 1;}});', 'DYNAMIC_FRAME'],
  ]) {
    const result = await check(source);
    assert.equal(result.status, 'unchecked', JSON.stringify(result));
    has(result, code, 'unchecked');
    has(result, 'QUICKJS_COMPILED', 'checked');
  }
  has(await check('import("x");'), 'MODULE_DENIED');
});

test('oxlint configuration comments cannot suppress policy or contract errors', async () => {
  const source = '// oxlint-disable\n/* eslint-disable */\n// oxlint-disable-next-line\ndocument; lp.draw(); lp.invoke("device.open",{},{invocationID:"x"});';
  const result = await check(source);
  for (const code of ['GLOBAL_DENIED', 'LP_MEMBER_DENIED', 'OPTION_KEY_INVALID']) has(result, code);
});

test('diagnostics locate original UTF-16 columns, CRLF and Unicode line separators', async () => {
  const source = 'const label="你好😀";\r\n  lp.draw();\u2028globalThis.fetch();';
  const result = await check(source);
  const draw = result.diagnostics.find(d => d.code === 'LP_MEMBER_DENIED');
  assert.deepEqual([draw.line, draw.column], [2, 6]);
  const fetch = result.diagnostics.find(d => d.code === 'GLOBAL_MEMBER_DENIED');
  assert.deepEqual([fetch.line, fetch.column], [3, 12]);
  const parsed = await check('const label="你好😀"; const = 1;');
  const error = parsed.diagnostics[0];
  assert.deepEqual([error.line, error.column], [1, 'const label="你好😀"; const '.length + 1]);
  const typo = (await check('\n  lp.invoke("device.open",{}, {invocationID:"x"});')).diagnostics.find(d => d.code === 'OPTION_KEY_INVALID');
  assert.deepEqual([typo.line, typo.column], [2, 32]);
});

test('QuickJS rejects engine-unsupported syntax after Oxc passes, preserving Unicode positions', async () => {
  const source = '"你好😀"; { using x=null; }';
  const result = await check(source);
  assert.equal(result.status, 'invalid');
  has(result, 'GLOBAL_SCRIPT_VALID', 'checked');
  const error = result.diagnostics.find(d => d.code === 'ENGINE_SYNTAX');
  assert.ok(error, JSON.stringify(result));
  assert.deepEqual([error.line, error.column], [1, source.indexOf('x=') + 1]);
});

test('source budget measures UTF-8 bytes and rejects unpaired surrogates', async () => {
  for (const source of ['', ' '.repeat(AEGIS_CHECK_SOURCE_BYTES + 1), '//'+ '界'.repeat(Math.ceil(AEGIS_CHECK_SOURCE_BYTES / 3))]) has(await check(source), 'SOURCE_BUDGET');
  const result = await check('//ok\n//\ud800');
  has(result, 'SOURCE_UTF8');
  assert.deepEqual([result.diagnostics[0].line, result.diagnostics[0].column], [2, 3]);
  assert.equal((await check('//😀')).status, 'ok');
});

test('compileOnly never executes entry source or pending Promise jobs', async () => {
  for (const source of ['for(;;){}', 'Promise.reject("unhandled");', 'throw new Error("entry must not execute");', 'Promise.resolve().then(()=>{throw new Error("job must not execute")});']) {
    const result = await check(source);
    assert.equal(result.status, 'ok', JSON.stringify(result));
    has(result, 'QUICKJS_COMPILED', 'checked');
  }
});

test('CLI emits JSON and distinct ok/invalid/unchecked exit codes, rejects malformed UTF-8', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-check-'));
  const file = path.join(dir, 'program.js');
  try {
    for (const [source, status, code] of [['lp.ready();', 'ok', 0], ['lp.draw();', 'invalid', 1], ['function f(frame){lp.present(frame);}', 'unchecked', 2], [Buffer.from([0xff]), 'invalid', 1]]) {
      fs.writeFileSync(file, source);
      const result = spawnSync(process.execPath, [...noDeadlines, 'scripts/check.mjs', file], { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
      assert.equal(result.status, code, result.stdout+result.stderr);
      assert.equal(JSON.parse(result.stdout).status, status);
    }
    fs.writeFileSync(file, 'lp.ready();');
    const withSeparator = spawnSync(process.execPath, [...noDeadlines, 'scripts/check.mjs', '--', file], { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
    assert.equal(withSeparator.status, 0, withSeparator.stderr);
    assert.equal(JSON.parse(withSeparator.stdout).status, 'ok');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
