import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
const base=process.argv[2]??'http://127.0.0.1:48511/';
const output=path.resolve(process.argv[3]);fs.mkdirSync(output,{recursive:true});
const browser=await chromium.launch({headless:true,...(process.env.LP_TEST_CHROME?{executablePath:process.env.LP_TEST_CHROME}:{})});
const results=[],errors=[];
const observations=()=>fetch(new URL('/observations',base)).then(response=>response.json());
const source=(urls)=>`(async()=>{const {state}=await lp.ready();let results=[];const draw=()=>lp.present({state_revision:state.revision,summary:JSON.stringify(results),primitives:[],targets:[{id:'request',label:'Request link',x:0,y:0,width:100,height:44,selected:false,movable:false}]});lp.onInput(event=>{if(event.type==='activate')for(const url of ${JSON.stringify(urls)})lp.openUrl(url).then(value=>{results.push(value);draw()},error=>{results.push(error.code);draw()})});draw()})()`;
async function run(name,callback){
 const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage();
 page.on('pageerror',error=>errors.push({name,error:String(error)}));
 try{
  await page.goto(base);await page.waitForFunction(()=>acceptance.snapshot().statuses.at(-1)?.status==='ready');
  const install=async urls=>{await page.evaluate(value=>acceptance.useSource(value),source(urls));await page.waitForFunction(()=>acceptance.snapshot().statuses.at(-1)?.status==='ready');await page.frameLocator('iframe').getByRole('button',{name:'Request link',exact:true}).click()};
  await callback(page,context,install);results.push({name,pass:true});
 }catch(error){results.push({name,pass:false,error:String(error)});await page.screenshot({path:path.join(output,`${results.length}-failure.png`),fullPage:true});}
 await context.close();fs.writeFileSync(path.join(output,'progress.json'),JSON.stringify(results,null,2));
}
const destination=new URL('/opened?case=confirmed',base).href;
await run('real activation has no opener or referrer',async(page,context,install)=>{
 const before=await observations();await install([destination]);
 await page.getByText(`Open ${destination}?`,{exact:true}).waitFor();
 assert.equal((await observations()).length,before.length);
 await page.screenshot({path:path.join(output,'confirmation-wide.png'),fullPage:true});
 await page.getByRole('link',{name:'Open link',exact:true}).click();await page.waitForTimeout(150);assert.equal((await observations()).length,before.length,'a click within the arming delay does not open');await page.waitForTimeout(500);
 const created=context.waitForEvent('page');await page.getByRole('link',{name:'Open link',exact:true}).click();const popup=await created;
 await popup.waitForFunction(()=>globalThis.openerWasNull===true);
 await page.frameLocator('iframe').getByRole('status').filter({hasText:'link_activated'}).waitFor();
 const hits=await observations();assert.equal(hits.length,before.length+1);assert.equal(hits.at(-1).referrer,null);
});
await run('cancel and script activation do not navigate',async(page,_context,install)=>{
 const before=(await observations()).length;await install([destination]);await page.getByRole('button',{name:'Cancel',exact:true}).click();
 await page.frameLocator('iframe').getByRole('status').filter({hasText:'effect_cancelled'}).waitFor();
 await install([destination]);await page.getByRole('link',{name:'Open link',exact:true}).evaluate(link=>link.click());
 await page.frameLocator('iframe').getByRole('status').filter({hasText:'effect_cancelled'}).waitFor();assert.equal((await observations()).length,before);
});
await run('one pending confirmation, expiry and retry revocation',async(page,_context,install)=>{
 const before=(await observations()).length;await install([destination,destination]);
 await page.frameLocator('iframe').getByRole('status').filter({hasText:'effect_pending'}).waitFor();assert.equal(await page.getByRole('link',{name:'Open link'}).count(),1);
 await page.frameLocator('iframe').getByRole('status').filter({hasText:'effect_expired'}).waitFor({timeout:27000});assert.equal(await page.getByRole('link',{name:'Open link'}).count(),0);
 await install([destination]);const old=await page.getByRole('link',{name:'Open link'}).elementHandle();await page.evaluate(()=>acceptance.retry());
 assert.equal(await page.getByRole('link',{name:'Open link'}).count(),0);await old.evaluate(link=>link.click());assert.equal((await observations()).length,before);
});
await run('long destination and controls fit narrow view',async(page,_context,install)=>{
 await page.setViewportSize({width:360,height:1000});const url=new URL('/opened?path='+ 'a'.repeat(1900),base).href;await install([url]);
 await page.getByRole('link',{name:'Open link'}).waitFor();
 const measures=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,targets:[...document.querySelectorAll('.littlepress-program-confirmation a,.littlepress-program-confirmation button')].map(element=>element.getBoundingClientRect().height)}));
 assert.ok(measures.scroll<=measures.width);assert.ok(measures.targets.every(height=>height>=44));
 await page.screenshot({path:path.join(output,'confirmation-narrow.png'),fullPage:true});
});
const rejected=['javascript:alert(1)','data:text/html,hello','file:///private/test','https://example.invalid/',new URL('/opened',base).href.replace('127.0.0.1','localhost'),destination.replace('http://','http://user@'),destination+'\n',destination.replace('127.0.0.1','2130706433')];
await run('invalid schemes, origins, userinfo and noncanonical URLs never navigate',async(page,_context,install)=>{
 const before=(await observations()).length;await install(rejected);
 await page.waitForFunction(()=>acceptance.snapshot().statuses.at(-1)?.status==='ready');
 await page.frameLocator('iframe').getByRole('status').filter({hasText:'effect_rejected'}).waitFor();
 const summary=JSON.parse(await page.frameLocator('iframe').getByRole('status').textContent());assert.equal(summary.length,rejected.length);assert.ok(summary.every(value=>value==='effect_rejected'));
 assert.equal(await page.getByRole('link',{name:'Open link'}).count(),0);assert.equal((await observations()).length,before);
});
fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({browser:browser.version(),results,errors,passed:results.every(result=>result.pass)&&errors.length===0},null,2));
await browser.close();if(results.some(result=>!result.pass)||errors.length)process.exitCode=1;
