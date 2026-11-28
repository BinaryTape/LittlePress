import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';

const base = process.argv[2] ?? 'http://127.0.0.1:48511/';
const output = path.resolve(process.argv[3] ?? 'build/program-runtime-r1/browser-boundaries-1');
fs.mkdirSync(output,{recursive:true});
if(fs.existsSync(path.join(output,'result.json'))) throw new Error('Use a new evidence directory');
// Playwright's own Chromium unless LP_TEST_CHROME names another browser (never the user's Chrome by default).
const chrome = process.env.LP_TEST_CHROME;
const browser = await chromium.launch({headless:true,...(chrome ?{executablePath:chrome}:{})});
const results = [], allErrors = [];
const baselineArtifact = await fetch(new URL('artifact.json', base)).then(response => response.json());
let page, context;
const frame = () => page.frameLocator('iframe');
const snapshot = () => page.evaluate(()=>acceptance.snapshot());
const latest = status => page.waitForFunction(status=>globalThis.acceptance?.snapshot().statuses.at(-1)?.status===status,status,{timeout:14000});
const install = async source => {await page.evaluate(source=>acceptance.useSource(source),source);};
const present = expression => `(async()=>{const initial=await lp.ready();let state=initial.state;const show=()=>lp.present({state_revision:state.revision,summary:${expression},primitives:[{type:'circle',x:50,y:50,radius:20,color:'accent'}],targets:[{id:'target',label:'Test target',x:20,y:20,width:60,height:60,selected:false,movable:true}]});lp.onState(next=>{state=next;show()});show();`;
const end = '})();';
async function check(name, run, options={}) {
  if (process.argv[4] && name !== process.argv[4]) return;
  context = await browser.newContext({viewport:{width:options.width??1440,height:1000},reducedMotion:options.reducedMotion??'no-preference'});
  page = await context.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(String(error)));
  try {
    await page.goto(base);
    await latest('ready');
    await run();
    assert.deepEqual(errors,[],'No unhandled page errors');
    results.push({name,pass:true});
  } catch(error) {
    results.push({name,pass:false,error:String(error),snapshot:await snapshot().catch(()=>null)});
    await page.screenshot({path:path.join(output,`${results.length}-failure.png`),fullPage:true}).catch(()=>{});
  }
  allErrors.push(...errors);
  fs.writeFileSync(path.join(output,'progress.json'),JSON.stringify(results,null,2));
  await context.close();
}

await check('keyboard selection, movement, focus and semantic controls',async()=>{
  const button=frame().getByRole('button',{name:'Device B',exact:true});
  await button.focus();
  await button.press('Enter');
  await page.waitForFunction(()=>acceptance.snapshot().state.inputs.selectedDeviceId==='device-B');
  await frame().locator('button[aria-label="Device B"][aria-current="true"]').waitFor();
  await button.press('ArrowRight');
  await page.waitForTimeout(100);
  assert.equal(await button.evaluate(node=>document.activeElement===node),true);
  assert.equal(await frame().getByRole('button',{name:'Zoom in',exact:true}).count(),1);
  assert.equal(await frame().locator('canvas').getAttribute('aria-hidden'),'true');
  await page.screenshot({path:path.join(output,'keyboard.png'),fullPage:true});
});
await check('pointer dragging updates the picture locally',async()=>{
  const canvas=frame().locator('canvas');
  const initialBox=await canvas.boundingBox();
  // Compare the canvas bitmap, not element screenshots: in Chrome, an element screenshot taken
  // inside the cross-origin program frame often sends the next mouse press to the Host page.
  const beforePixels=await canvas.evaluate(node=>node.toDataURL());
  const box=await canvas.boundingBox();
  fs.writeFileSync(path.join(output,'pointer-geometry.json'),JSON.stringify({initialBox,box},null,2));
  const centerY=box.y+(box.height-64)/2;
  await page.mouse.move(box.x+box.width/2,centerY);
  await page.mouse.down();await page.mouse.move(box.x+box.width/2+40,centerY+25,{steps:8});await page.mouse.up();
  // Pointer input crosses the display, Worker and paint queues. Wait for the
  // actual changed bitmap instead of assuming a fixed 100ms render deadline.
  const paintDeadline=Date.now()+3000;
  while(await canvas.evaluate(node=>node.toDataURL())===beforePixels && Date.now()<paintDeadline) {
    await page.waitForTimeout(25);
  }
  assert.notEqual(await canvas.evaluate(node=>node.toDataURL()),beforePixels);
  await canvas.screenshot({path:path.join(output,'pointer-after.png')});
  assert.equal((await snapshot()).state.inputs.selectedDeviceId,'device-A');
});
await check('sandbox has no browser or native network globals',async()=>{
  const names=['fetch','XMLHttpRequest','WebSocket','RTCPeerConnection','window','document','navigator','Worker','importScripts','postMessage','webkit','LittlePressAegisNative','process','require','WebAssembly'];
  await install(present(`JSON.stringify(${JSON.stringify(names)}.map(name=>[name,typeof globalThis[name]]))`)+end);
  await latest('ready');
  const globals=JSON.parse(await frame().getByRole('status').textContent());
  assert.ok(globals.every(([,kind])=>kind==='undefined'));
  await install(present(`JSON.stringify([Function('return typeof fetch')(),({}).constructor.constructor('return typeof window')()])`)+end);
  await latest('ready');
  assert.deepEqual(JSON.parse(await frame().getByRole('status').textContent()),['undefined','undefined']);
});
for(const [name,source,code] of [
  ['infinite loop','while(true){}','cpu_limit'],
  ['caught infinite loop','while(true){try{while(true){}}catch(e){}}','cpu_limit'],
  ['heap limit','new ArrayBuffer(64*1024*1024);','program_error'],
  ['promise flood','function spin(){Promise.resolve().then(spin)}spin();','job_limit'],
  ['output flood',`(async()=>{const {state}=await lp.ready();for(let i=0;i<100000;i++)lp.present({state_revision:state.revision,summary:'Flood',primitives:[],targets:[]})})();`,'message_limit'],
  ['invalid frame',`(async()=>{const {state}=await lp.ready();lp.present({state_revision:state.revision,summary:'Bad',primitives:[{type:'html',html:'<script>bad</script>'}],targets:[]})})();`,'invalid_program_message'],
]) await check(`${name} fails locally and recovers`,async()=>{
  await page.getByLabel('Notes').fill('Retained draft');
  await page.getByLabel('Selected device').selectOption('device-B');
  await install(source);await latest('failed');
  assert.equal((await snapshot()).statuses.at(-1).code,code);
  assert.equal(await page.getByLabel('Notes').inputValue(),'Retained draft');
  await install(null);await latest('ready');
  assert.equal((await snapshot()).state.inputs.selectedDeviceId,'device-B');
});
await check('first frame watchdog rejects a silent program',async()=>{
  await install('void 0;');await latest('failed');
  assert.equal((await snapshot()).statuses.at(-1).code,'first_frame_timeout');
});
await check('stale state cannot replace the newer Host selection',async()=>{
  await install(present(`state.inputs.selectedDeviceId`)+`lp.onInput(async event=>{if(event.type!=='activate')return;try{await lp.setOutput('selectedDeviceId','device-A',{expectedRevision:0})}catch(e){}});`+end);
  await latest('ready');await page.getByLabel('Selected device').selectOption('device-B');
  await frame().getByRole('status').filter({hasText:'device-B'}).waitFor();
  await frame().getByRole('button',{name:'Test target'}).click();
  await page.waitForTimeout(150);
  assert.equal((await snapshot()).state.inputs.selectedDeviceId,'device-B');
});
await check('action dedupe, conflict and authorization',async()=>{
  const code=present(`'Action test'`)+`lp.onInput(async event=>{if(event.type!=='activate')return;const a=await lp.invoke('device.open',{deviceId:'device-A'},{invocationId:'same'});const b=await lp.invoke('device.open',{deviceId:'device-A'},{invocationId:'same'});const c=await lp.invoke('device.open',{deviceId:'device-B'},{invocationId:'same'});const d=await lp.invoke('device.open',{deviceId:'missing'},{invocationId:'denied'});lp.present({state_revision:state.revision,summary:JSON.stringify([a,b,c,d]),primitives:[],targets:[]})});`+end;
  await install(code);await latest('ready');await frame().getByRole('button',{name:'Test target'}).click();
  await frame().getByRole('status').filter({hasText:'rejected'}).waitFor();
  const outcomes=JSON.parse(await frame().getByRole('status').textContent());
  assert.equal(outcomes[0].status,'succeeded');assert.deepEqual(outcomes[1],outcomes[0]);
  assert.equal(outcomes[2].status,'rejected');assert.equal(outcomes[3].status,'rejected');
  assert.equal((await snapshot()).calls.length,1);
});
await check('business timeout is unknown and does not replay on retry',async()=>{
  await page.evaluate(()=>acceptance.setMode('pending'));
  await frame().getByRole('button',{name:'Open selected device details',exact:true}).click();
  await frame().getByRole('status').filter({hasText:'could not be confirmed'}).waitFor({timeout:5000});
  assert.equal((await snapshot()).calls.length,1);
  await page.evaluate(()=>acceptance.retry());await latest('ready');
  await page.evaluate(()=>acceptance.complete({status:'succeeded',value:{deviceId:'device-A'}}));
  await page.waitForTimeout(150);
  assert.equal((await snapshot()).calls.length,1);
  assert.equal((await snapshot()).statuses.at(-1).status,'ready');
});
await check('cancelled and failed actions remain distinct',async()=>{
  await page.evaluate(()=>acceptance.setMode('cancelled'));
  await frame().getByRole('button',{name:'Open selected device details',exact:true}).click();
  await frame().getByRole('status').filter({hasText:'Opening cancelled'}).waitFor();
  await page.evaluate(()=>acceptance.setMode('failed'));
  await frame().getByRole('button',{name:'Open selected device details',exact:true}).click();
  await frame().getByRole('status').filter({hasText:'Could not open details'}).waitFor();
  assert.equal((await frame().getByRole('status').textContent()).includes('private business error'),false);
});
await check('pause and resume deliver latest state first',async()=>{
  await page.evaluate(()=>{acceptance.pause();acceptance.externalSelect('device-B');});
  await page.waitForTimeout(900);
  assert.equal((await snapshot()).statuses.at(-1).status,'suspended');
  await page.evaluate(()=>acceptance.resume());await latest('ready');
  await frame().getByRole('button',{name:'Device B',exact:true}).waitFor();
  assert.equal(await frame().getByRole('button',{name:'Device B',exact:true}).getAttribute('aria-current'),'true');
});
await check('parallel retry shares a start and survives old watchdog',async()=>{
  const before=await snapshot();
  await page.evaluate(()=>Promise.all(Array.from({length:5},()=>acceptance.retry())));await latest('ready');
  const after=await snapshot();assert.equal(after.sourceReads-before.sourceReads,1);
});
await check('disabled and altered assets create no iframe',async()=>{
  const before=await snapshot();await page.evaluate(()=>acceptance.setEnabled(false));await latest('fallback');
  const after=await snapshot();assert.equal(after.sourceReads,before.sourceReads);assert.equal(after.runtimeReads,before.runtimeReads);
  assert.equal(await page.locator('iframe').count(),0);
  await page.evaluate(()=>acceptance.setEnabled(true));await latest('ready');
  await page.evaluate(()=>acceptance.tamper(true));await latest('failed');
  assert.equal(await page.locator('iframe').count(),0);assert.equal((await snapshot()).statuses.at(-1).code,'asset_hash_mismatch');
});
await check('outer watchdog fails and recovers from an unresponsive fixed Worker',async()=>{
  const cdp=await context.newCDPSession(page);
  await page.evaluate(()=>acceptance.setWorker("self.onmessage=()=>{self.postMessage({type:'ready'});while(true){}}"));
  await latest('failed');
  assert.equal((await snapshot()).statuses.at(-1).code,'worker_timeout');
  const samples=[];
  for(let index=0;index<16;index++) {samples.push({at:Date.now(),targets:(await cdp.send('Target.getTargets')).targetInfos.filter(target=>target.type==='worker')});await page.waitForTimeout(250);}
  fs.writeFileSync(path.join(output,'worker-termination.json'),JSON.stringify(samples,null,2));
  // Inspector target lifetime is measured separately; it is not a termination deadline.
  await page.evaluate(()=>acceptance.setWorker(null));await latest('ready');
});
for(const width of [360,768,1440]) await check(`usable controls at ${width}px`,async()=>{
  await frame().getByRole('button',{name:'Device B',exact:true}).click();
  await page.waitForFunction(()=>acceptance.snapshot().state.inputs.selectedDeviceId==='device-B');
  const overflowing=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);
  assert.equal(overflowing,false);
  await page.screenshot({path:path.join(output,`normal-${width}.png`),fullPage:true});
},{width,reducedMotion:'reduce'});

await browser.close();
assert.ok(results.length>0,'The requested browser case must exist');
const result={browser:browser.version(),runtime:baselineArtifact.runtime,source:baselineArtifact.source,results,unhandledErrors:allErrors,passed:results.every(item=>item.pass)};
fs.writeFileSync(path.join(output,'result.json'),JSON.stringify(result,null,2));
console.log(JSON.stringify(result,null,2));
if(!result.passed)process.exitCode=1;
