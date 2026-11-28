import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
const output=path.resolve(process.argv[2]);fs.mkdirSync(output,{recursive:true});
const browser=await chromium.launch({headless:true,...(process.env.LP_TEST_CHROME?{executablePath:process.env.LP_TEST_CHROME}:{})});
const checks=[];
try {
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  await context.addInitScript(()=>{
    if(location.hostname==='localhost') {
      let delayed=false;const original=MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage=function(message,...rest){
        if(message?.kind==='first_frame'&&!delayed){
          delayed=true;parent.postMessage({type:'acceptance-paint-race'},'*');
          setTimeout(()=>original.call(this,message,...rest),40);return;
        }
        return original.call(this,message,...rest);
      };
    } else addEventListener('message',event=>{if(event.data?.type==='acceptance-paint-race')globalThis.acceptance?.externalSelect('device-B');});
  });
  const page=await context.newPage();await page.goto('http://127.0.0.1:48511/');
  await page.waitForFunction(()=>acceptance.snapshot().statuses.at(-1)?.status==='ready',null,{timeout:6000});
  assert.equal(await page.evaluate(()=>acceptance.snapshot().state.inputs.selectedDeviceId),'device-B');
  checks.push('A newer Host state overtaking the first paint does not leave loading stuck');
  await page.evaluate(()=>acceptance.pause());await page.setViewportSize({width:360,height:1000});
  await page.evaluate(()=>{acceptance.externalSelect('device-C');acceptance.resume();});
  await page.frameLocator('iframe').locator('button[aria-label="Device C"][aria-current="true"]').waitFor();
  await page.waitForTimeout(200);
  const pixel=await page.frameLocator('iframe').locator('canvas').evaluate(canvas=>{
    const ctx=canvas.getContext('2d');const x=Math.round(canvas.width/6),y=Math.round(canvas.height*0.35);
    return [...ctx.getImageData(x,y,1,1).data];
  });
  assert.notDeepEqual(pixel,[255,255,255,255]);
  await page.screenshot({path:path.join(output,'resumed-narrow.png'),fullPage:true});
  checks.push('Resize while paused is delivered on resume');
  await context.close();

  // Use an untracked CDP target so Playwright does not keep focus emulation on.
  const cdp=await browser.newBrowserCDPSession();
  const {browserContextId}=await cdp.send('Target.createBrowserContext');
  const {targetId}=await cdp.send('Target.createTarget',{browserContextId,url:'http://127.0.0.1:48511/'});
  const {sessionId}=await cdp.send('Target.attachToTarget',{targetId,flatten:false});
  let sequence=0;const pending=new Map();
  cdp.on('Target.receivedMessageFromTarget',event=>{
    if(event.sessionId!==sessionId)return;const message=JSON.parse(event.message),call=pending.get(message.id);
    if(call){pending.delete(message.id);clearTimeout(call.timer);message.error?call.reject(Error(JSON.stringify(message.error))):call.resolve(message.result);}
  });
  const send=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout'));},15000);
    pending.set(id,{resolve,reject,timer});cdp.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({id,method,params})}).catch(reject);
  });
  const evaluate=async expression=>{const result=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
  await send('Page.enable');
  await evaluate(`new Promise((resolve,reject)=>{const start=Date.now(),timer=setInterval(()=>{if(globalThis.acceptance?.snapshot().statuses.at(-1)?.status==='ready'){clearInterval(timer);resolve(true)}else if(Date.now()-start>10000){clearInterval(timer);reject(Error('not ready'))}},50)})`);
  await evaluate(`globalThis.lifecycleEvents=[];globalThis.ticks=0;setInterval(()=>ticks++,100);for(const type of ['freeze','resume','visibilitychange'])document.addEventListener(type,event=>lifecycleEvents.push({type,trusted:event.isTrusted,visibility:document.visibilityState,ticks}));document.getElementById('draft').value='Freeze draft';acceptance.externalSelect('device-B');`);
  const before=await evaluate(`({snapshot:acceptance.snapshot(),visibility:document.visibilityState,ticks})`);
  await send('Page.setWebLifecycleState',{state:'frozen'});await new Promise(resolve=>setTimeout(resolve,2200));
  await send('Page.setWebLifecycleState',{state:'active'});await send('Emulation.setFocusEmulationEnabled',{enabled:true});await new Promise(resolve=>setTimeout(resolve,350));
  const after=await evaluate(`({snapshot:acceptance.snapshot(),visibility:document.visibilityState,ticks,events:lifecycleEvents,draft:document.getElementById('draft').value})`);
  fs.writeFileSync(path.join(output,'freeze.json'),JSON.stringify({before,after},null,2));
  assert.ok(after.events.some(event=>event.type==='freeze'&&event.trusted));assert.ok(after.events.some(event=>event.type==='resume'&&event.trusted));
  assert.equal(after.snapshot.statuses.at(-1).status,'ready');assert.equal(after.snapshot.sourceReads,before.snapshot.sourceReads);
  assert.equal(after.snapshot.state.inputs.selectedDeviceId,'device-B');assert.equal(after.draft,'Freeze draft');
  checks.push('Trusted browser freeze/resume keeps execution and Host state');
  fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({passed:true,browser:browser.version(),checks},null,2));
} catch(error) {
  fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({passed:false,browser:browser.version(),checks,error:String(error)},null,2));
  process.exitCode=1;
} finally {await browser.close();}
