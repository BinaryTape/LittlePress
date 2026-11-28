import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {build} from 'esbuild';

const base = process.argv[2] ?? 'http://127.0.0.1:48511/';
const consumer = path.resolve(process.argv[3] ?? 'build/program-runtime-r1/consumer');
const output = path.resolve(process.argv[4] ?? 'build/program-runtime-r1/multiple-instances/result.json');
if (fs.existsSync(output)) throw new Error(`Use a new evidence path: ${output}`);
const installed = JSON.parse(fs.readFileSync(path.join(consumer,'node_modules/@littlepress/ui-foundation-aegis/assets/example/artifact.json')));
const readServerPin = async () => (await (await fetch(new URL('artifact.json',base),{signal:AbortSignal.timeout(4000)})).json()).runtime.manifest_sha256;
const startPin = await readServerPin();
if (installed.runtime.manifest_sha256 !== startPin) {
  throw new Error(`Installed package/server pin changed: server=${startPin}, package=${installed.runtime.manifest_sha256}`);
}
const runtimeOrigin = 'http://localhost:48512';
const fixture = path.resolve('ui-foundation/aegis/runtime/test/fixtures/host.mjs');
const bundled = await build({stdin:{contents:fs.readFileSync(fixture,'utf8'),resolveDir:consumer,sourcefile:'acceptance-host-multiple.mjs'},
  bundle:true,platform:'browser',format:'esm',target:'es2022',write:false,
  define:{__RUNTIME_ORIGIN__:JSON.stringify(runtimeOrigin)}});
// Playwright's own Chromium unless LP_TEST_CHROME names another browser (never the user's Chrome by default).
const chrome = process.env.LP_TEST_CHROME;
const browser = await chromium.launch({headless:true,...(chrome ?{executablePath:chrome}:{})});
const result = {browser:browser.version(),base,consumer,startPin,packagePin:installed.runtime.manifest_sha256,checks:[],endPin:null,valid:false};
const check = (name,fn) => result.checks.push({name,pass:fn()});
const state = async page => page.evaluate(() => multipleAcceptance.snapshot());
const child = async (page,selector) => (await page.locator(selector).elementHandle()).contentFrame();
let releaseSecond;
const secondGate = new Promise(resolve => {releaseSecond=resolve;});
let browserError, page;
const diagnostic=[];
try {
  const context = await browser.newContext({viewport:{width:1440,height:1000}});
  page = await context.newPage();
  const pageErrors=[];
  page.on('pageerror',error=>{pageErrors.push(String(error));diagnostic.push({type:'pageerror',message:String(error)});});
  page.on('console',message=>{if(message.type()==='error') diagnostic.push({type:'console',message:message.text()});});
  page.on('request',request=>{if(request.url().includes('host.js') || request.url().includes('bootstrap.html')) diagnostic.push({type:'request',url:request.url()});});
  page.on('response',response=>{if(response.url().includes('host.js') || response.url().includes('bootstrap.html')) diagnostic.push({type:'response',url:response.url(),status:response.status()});});
  page.on('requestfailed',request=>diagnostic.push({type:'requestfailed',url:request.url(),failure:request.failure()}));
  await page.addInitScript(() => {
    if (globalThis === globalThis.top) {
      const NativeChannel = globalThis.MessageChannel;
      globalThis.__multiProbe = {channels:0,bootstrapReady:0};
      function ObservedChannel(...args) {
        globalThis.__multiProbe.channels++;
        return new NativeChannel(...args);
      }
      ObservedChannel.prototype = NativeChannel.prototype;
      Object.setPrototypeOf(ObservedChannel,NativeChannel);
      globalThis.MessageChannel = ObservedChannel;
      addEventListener('message',event => {
        if(event.data?.type === 'lp-bootstrap-ready') globalThis.__multiProbe.bootstrapReady++;
      });
    } else {
      addEventListener('message',event => {
        if(event.data?.type !== 'lp-connect' || event.ports.length !== 1) return;
        const port = event.ports[0];
        globalThis.__multiProbePort = port;
        port.addEventListener('message',message => {
          if(message.data?.type === 'lp-launch') globalThis.__multiProbeIdentity = message.data.identity;
        });
      },{capture:true});
    }
  });
  let bootstrapRequests=0, holdNextBootstrap=false, heldBootstrap=false;
  await page.route('**/bootstrap.html*',async route => {
    bootstrapRequests++;
    result.bootstrapRequests=bootstrapRequests;
    if(holdNextBootstrap && route.request().isNavigationRequest()) {
      holdNextBootstrap=false;
      heldBootstrap=true;
      await secondGate;
    }
    await route.continue();
  });
  await page.route('**/fake-ready.html*',route => route.fulfill({contentType:'text/html',body:
    '<!doctype html><script>parent.postMessage({type:"lp-bootstrap-ready",nonce:new URLSearchParams(location.hash.slice(1)).get("nonce"),bridge_version:1},"*")</script>'}));
  await page.route('**/host.js',async route => {
    diagnostic.push({type:'host-route-start'});
    try {
      await route.fulfill({contentType:'text/javascript',body:bundled.outputFiles[0].text});
      diagnostic.push({type:'host-route-complete'});
    } catch(error) {
      diagnostic.push({type:'host-route-error',message:String(error)});
      await route.abort().catch(()=>{});
    }
  });
  await page.goto(new URL('?multiple=1',base).href,{waitUntil:'commit'});
  await page.waitForFunction(() => globalThis.multipleAcceptance?.snapshot().second.statuses.at(-1)?.status==='ready',undefined,{timeout:14000});
  await page.waitForFunction(() => globalThis.multipleAcceptance?.snapshot().first.statuses.at(-1)?.status==='ready',undefined,{timeout:14000});
  const first=page.frameLocator('#program iframe');
  const second=page.frameLocator('#program-second iframe');
  await first.getByRole('button',{name:'Device B',exact:true}).click();
  await page.waitForFunction(() => multipleAcceptance.snapshot().first.state.inputs.selectedDeviceId==='device-B');
  await second.getByRole('button',{name:'Device C',exact:true}).click();
  await page.waitForFunction(() => multipleAcceptance.snapshot().second.state.inputs.selectedDeviceId==='device-C');
  await first.getByRole('button',{name:'Open selected device details',exact:true}).click();
  await second.getByRole('button',{name:'Open selected device details',exact:true}).click();
  await page.waitForFunction(() => multipleAcceptance.snapshot().first.calls.length===1 && multipleAcceptance.snapshot().second.calls.length===1);
  let snapshot=await state(page);
  check('independent selection and action handler state',()=>snapshot.first.state.inputs.selectedDeviceId==='device-B'
    && snapshot.second.state.inputs.selectedDeviceId==='device-C'
    && snapshot.first.calls[0].deviceId==='device-B' && snapshot.second.calls[0].deviceId==='device-C');
  const identityA1=await (await child(page,'#program iframe')).evaluate(() => globalThis.__multiProbeIdentity);
  const identityB1=await (await child(page,'#program-second iframe')).evaluate(() => globalThis.__multiProbeIdentity);
  assert.ok(identityA1 && identityB1 && identityA1.instance_id!==identityB1.instance_id);
  await page.evaluate(() => {globalThis.__secondFrameBeforeRetry=document.querySelector('#program-second iframe');});
  const oldFirstSrc=await page.locator('#program iframe').getAttribute('src');
  holdNextBootstrap=true;
  await page.evaluate(() => {void multipleAcceptance.retryFirst();});
  await page.waitForFunction(old => {
    const current=document.querySelector('#program iframe');
    return current && current.getAttribute('src') !== old;
  },oldFirstSrc,{timeout:10000});
  // The iframe exists before Playwright receives its navigation request. Wait for
  // the route barrier itself before injecting the forged ready message.
  const holdDeadline=Date.now()+5000;
  while(!heldBootstrap && Date.now()<holdDeadline) await new Promise(resolve=>setTimeout(resolve,25));
  assert.equal(heldBootstrap,true,'Retry bootstrap request was held for ready forgery');
  const beforeFake = await page.evaluate(() => ({...globalThis.__multiProbe,
    nonce:new URL(document.querySelector('#program iframe').src).hash.match(/nonce=([^&]+)/)?.[1]}));
  assert.ok(beforeFake.nonce);
  await page.evaluate(({nonce,origin}) => {
    const frame=document.createElement('iframe');
    frame.id='forged-ready-frame';
    frame.sandbox='allow-scripts';
    frame.src=`${origin}/fake-ready.html#nonce=${nonce}`;
    document.body.append(frame);
  },{nonce:beforeFake.nonce,origin:runtimeOrigin});
  await page.waitForFunction(count => globalThis.__multiProbe.bootstrapReady >= count, beforeFake.bootstrapReady+1,{timeout:5000});
  const afterFake=await page.evaluate(() => ({...globalThis.__multiProbe}));
  check('forged ready from another frame cannot create a channel',()=>afterFake.channels===beforeFake.channels);
  await page.locator('#forged-ready-frame').evaluate(node=>node.remove());
  releaseSecond();
  await page.waitForFunction(() => multipleAcceptance.snapshot().first.statuses.at(-1)?.status==='ready',undefined,{timeout:14000});
  const identityA2=await (await child(page,'#program iframe')).evaluate(() => globalThis.__multiProbeIdentity);
  const secondIntact=await page.evaluate(() => document.querySelector('#program-second iframe')===globalThis.__secondFrameBeforeRetry);
  snapshot=await state(page);
  check('retry first preserves second frame and state',()=>secondIntact && identityA2.execution_epoch>identityA1.execution_epoch
    && snapshot.second.state.inputs.selectedDeviceId==='device-C' && snapshot.second.calls.length===1);
  const forge=async(selector,identity,suffix)=>{
    const before=await state(page);
    const revision=before.first.state.revision;
    const portFrame=await child(page,selector);
    await portFrame.evaluate(({identity,suffix,revision}) => {
      const send=(kind,payload,id) => globalThis.__multiProbePort.postMessage({...identity,request_id:id,kind,payload});
      send('set_output',{name:'selectedDeviceId',value:'device-A',expected_revision:revision},`forged-output-${suffix}`);
      send('invoke',{name:'device.open',args:{deviceId:'device-A'},invocation_id:`forged-${suffix}`},`forged-invoke-${suffix}`);
    },{identity,suffix,revision});
    await page.waitForTimeout(150);
    return state(page);
  };
  snapshot=await forge('#program iframe',identityB1,'cross-a');
  check('cross-instance messages on first port cannot mutate either Host',()=>snapshot.first.state.inputs.selectedDeviceId==='device-B'
    && snapshot.second.state.inputs.selectedDeviceId==='device-C' && snapshot.first.calls.length===1 && snapshot.second.calls.length===1);
  snapshot=await forge('#program-second iframe',identityA2,'cross-b');
  check('cross-instance messages on second port cannot mutate either Host',()=>snapshot.first.state.inputs.selectedDeviceId==='device-B'
    && snapshot.second.state.inputs.selectedDeviceId==='device-C' && snapshot.first.calls.length===1 && snapshot.second.calls.length===1);
  snapshot=await forge('#program iframe',identityA1,'old-epoch');
  check('old execution epoch cannot mutate selection or run an action',()=>snapshot.first.state.inputs.selectedDeviceId==='device-B'
    && snapshot.first.calls.length===1 && snapshot.first.statuses.at(-1)?.status==='ready');
  await page.evaluate(() => multipleAcceptance.remountFirst());
  await page.waitForFunction(() => multipleAcceptance.snapshot().first.statuses.at(-1)?.status==='ready',undefined,{timeout:14000});
  const identityA3=await (await child(page,'#program iframe')).evaluate(() => globalThis.__multiProbeIdentity);
  assert.notEqual(identityA3.session_id,identityA2.session_id);
  snapshot=await forge('#program iframe',identityA2,'old-session');
  check('old session cannot mutate selection or run an action',()=>snapshot.first.state.inputs.selectedDeviceId==='device-B'
    && snapshot.first.calls.length===1 && snapshot.first.statuses.at(-1)?.status==='ready');
  await page.evaluate(() => multipleAcceptance.retrySecond());
  await page.waitForFunction(() => multipleAcceptance.snapshot().second.statuses.at(-1)?.status==='ready',undefined,{timeout:14000});
  snapshot=await state(page);
  check('retry second preserves first selection and calls',()=>snapshot.first.state.inputs.selectedDeviceId==='device-B'
    && snapshot.first.calls.length===1 && snapshot.second.state.inputs.selectedDeviceId==='device-C');
  await page.evaluate(() => multipleAcceptance.disposeFirst());
  await second.getByRole('button',{name:'Device A',exact:true}).click();
  await page.waitForFunction(() => multipleAcceptance.snapshot().second.state.inputs.selectedDeviceId==='device-A');
  await second.getByRole('button',{name:'Open selected device details',exact:true}).click();
  await page.waitForFunction(() => multipleAcceptance.snapshot().second.calls.length===2);
  snapshot=await state(page);
  check('dispose first leaves second functional',()=>snapshot.first.statuses.at(-1)?.status==='disposed'
    && snapshot.second.state.inputs.selectedDeviceId==='device-A' && snapshot.second.calls[1].deviceId==='device-A');
  result.instrumentation={bootstrapRequests,channels:await page.evaluate(() => globalThis.__multiProbe.channels),identities:{firstInitial:identityA1,firstRetry:identityA2,firstRemount:identityA3,secondInitial:identityB1}};
  result.pageErrors=pageErrors;
  await context.close();
} catch(error) {
  browserError=error;
  result.error=String(error);
  result.diagnostic=diagnostic;
  result.pageSnapshot=await page?.evaluate(() => ({ready:document.readyState,body:document.body?.textContent?.slice(0,500),
    firstFrame:!!document.querySelector('#program iframe'),secondRoot:!!document.querySelector('#program-second'),
    secondFrame:!!document.querySelector('#program-second iframe'),probe:globalThis.__multiProbe,
    acceptance:!!globalThis.acceptance,scripts:[...document.scripts].map(script=>script.src)})).catch(()=>null);
} finally {
  releaseSecond();
  await browser.close();
  try {result.endPin=await readServerPin();} catch(error) {result.endPinError=String(error);}
  result.valid=result.endPin===startPin && startPin===installed.runtime.manifest_sha256;
  result.passed=result.valid && !browserError && result.checks.every(check=>check.pass) && !result.pageErrors?.length;
  fs.mkdirSync(path.dirname(output),{recursive:true});
  fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify({output,startPin,endPin:result.endPin,valid:result.valid,passed:result.passed,checks:result.checks,error:result.error,pageErrors:result.pageErrors},null,2));
  if(!result.passed) process.exitCode=1;
}
