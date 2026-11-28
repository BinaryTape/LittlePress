import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {chromium,webkit} from 'playwright';

const base=process.argv[2]??'http://127.0.0.1:48621/';
const output=path.resolve(process.argv[3]??'../../../build/aegis-program-check/compatibility');
const engine=process.argv[4]??'chromium';
if(!['chromium','webkit'].includes(engine))throw Error('Engine must be chromium or webkit');
fs.mkdirSync(output,{recursive:true});
const chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let browser;
try{browser=await (engine==='webkit'?webkit:chromium).launch({headless:true,...(engine==='chromium'&&fs.existsSync(chrome)?{executablePath:chrome}:{})});}
catch(error){
  const result={engine,status:'unavailable',passed:false,reason:String(error.message).slice(0,512)};
  fs.writeFileSync(path.join(output,engine+'.json'),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result));process.exit(2);
}
const page=await browser.newPage({viewport:{width:900,height:800}});
const manifestBytes=fs.readFileSync(new URL('../assets/manifest.json',import.meta.url));
// The probe checkout's own manifest is NOT the identity of the service under test. Record it
// separately and capture the manifest actually served to and loaded by the browser.
const localProbeManifestSha256=createHash('sha256').update(manifestBytes).digest('hex');
let serviceRuntimeManifestSha256=null;
let markManifestSettled;
const manifestSettled=new Promise(resolve=>{markManifestSettled=resolve;});
const result={engine,version:browser.version(),localProbeManifestSha256,serviceRuntimeManifestSha256:null,
  mode:'desktop-headless-web-mount',android:{status:'not-tested',provider:null,version:null,WEB_MESSAGE_LISTENER:null},errors:[]};
page.on('response',async response=>{
  if(!response.url().includes('/manifest.json'))return;
  try{serviceRuntimeManifestSha256=createHash('sha256').update(await response.body()).digest('hex');}
  catch(error){result.errors.push(`manifest response read failed: ${String(error).slice(0,200)}`);}
  finally{markManifestSettled();}
});
page.on('pageerror',error=>result.errors.push(String(error).slice(0,512)));
try{
  const response=await page.goto(new URL('?inline',base).href);
  result.hostCsp=response.headers()['content-security-policy'];
  await page.waitForFunction(()=>['ready','failed','fallback'].includes(globalThis.acceptance?.snapshot().statuses.at(-1)?.status));
  // The runtime reads the manifest asynchronously; wait for its response body before recording it,
  // otherwise a successful run can still be reported as manifest=null (exit 1).
  await Promise.race([manifestSettled,new Promise(resolve=>setTimeout(resolve,2000))]);
  result.serviceRuntimeManifestSha256=serviceRuntimeManifestSha256;
  result.runtimeManifestMatched=serviceRuntimeManifestSha256!==null&&serviceRuntimeManifestSha256===localProbeManifestSha256;
  if(serviceRuntimeManifestSha256===null)result.errors.push('served runtime manifest was not observed');
  result.statuses=await page.evaluate(()=>acceptance.snapshot().statuses);
  result.fixedBlobWorkerWasmFirstFrame=result.statuses.at(-1)?.status==='ready';
  result.sandbox=await page.locator('iframe').getAttribute('sandbox');
  const frame=page.frames().find(f=>f.parentFrame());
  if(frame)result.behaviors=await frame.evaluate(async()=>{
    const controller=new AbortController(),target=document.createElement('div');let calls=0;
    const callback=()=>calls++;
    target.addEventListener('probe',callback,{signal:controller.signal});target.dispatchEvent(new Event('probe'));
    const registered=calls===1;controller.abort();target.dispatchEvent(new Event('probe'));
    const afterAbort=calls;target.removeEventListener('probe',callback);
    target.addEventListener('probe',callback,{signal:controller.signal});target.dispatchEvent(new Event('probe'));
    const abortSignalUnregister=registered&&afterAbort===1&&calls===1;target.removeEventListener('probe',callback);
    const flex=document.createElement('div');flex.style.cssText='position:absolute;left:-10000px;display:flex;flex-direction:column;gap:1px';
    for(let i=0;i<2;i++){const child=document.createElement('div');child.style.cssText='height:1px;width:1px;flex:none';flex.append(child);}
    document.body.append(flex);const flexGap=flex.offsetHeight===3;flex.remove();
    const resizeNode=document.createElement('div');resizeNode.style.cssText='position:absolute;left:-10000px;width:10px;height:10px';document.body.append(resizeNode);
    const resizeObserver=await new Promise(resolve=>{
      if(typeof ResizeObserver!=='function'){resolve(false);return;}
      const timer=setTimeout(()=>{observer.disconnect();resolve(false);},1000);
      const observer=new ResizeObserver(entries=>{if(entries.some(e=>e.contentRect.width===20)){clearTimeout(timer);observer.disconnect();resolve(true);}});
      observer.observe(resizeNode);resizeNode.style.width='20px';
    });resizeNode.remove();
    return{abortSignalUnregister,flexGap,resizeObserver,userAgent:navigator.userAgent,
      webMountInertProperty:'inert' in HTMLElement.prototype};
  });
  await page.screenshot({path:path.join(output,engine+'.png'),fullPage:true});
  result.passed=result.fixedBlobWorkerWasmFirstFrame&&result.sandbox==='allow-scripts'&&serviceRuntimeManifestSha256!==null&&['abortSignalUnregister','flexGap','resizeObserver'].every(key=>result.behaviors?.[key])&&result.errors.length===0;
} catch(error){result.errors.push(String(error).slice(0,512));result.passed=false;}
finally{
  await page.evaluate(()=>globalThis.acceptance?.dispose()).catch(()=>{});
  fs.writeFileSync(path.join(output,engine+'.json'),JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify(result,null,2));await browser.close();
}
if(!result.passed)process.exitCode=1;
