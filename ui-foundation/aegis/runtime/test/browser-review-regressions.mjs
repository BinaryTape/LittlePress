import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const out=path.resolve(process.argv[2]);if(fs.existsSync(out))throw new Error('Use a new evidence directory');fs.mkdirSync(out,{recursive:true});
const browser=await chromium.launch({headless:true,...(process.env.LP_TEST_CHROME?{executablePath:process.env.LP_TEST_CHROME}:{})});
const results=[];
for(const name of ['queued movement','removed focus','removed distant focus']){
 const context=await browser.newContext({viewport:{width:name==='removed distant focus'?360:1440,height:1000}}),page=await context.newPage();
 try{
  await page.goto('http://127.0.0.1:48511/');await page.waitForFunction(()=>acceptance.snapshot().statuses.at(-1)?.status==='ready');
  if(name==='queued movement'){
   await page.evaluate(async()=>{
    await acceptance.useSource(`(async()=>{const {state}=await lp.ready();let moved=0;function draw(){lp.present({state_revision:state.revision,summary:'Moved '+moved,primitives:[{type:'circle',x:50+moved,y:50,radius:20,color:'accent'}],targets:[{id:'drag',label:'Drag node',x:20+moved,y:20,width:60,height:60,selected:false,movable:true}]})}lp.onInput(event=>{if(event.type==='pointermove'){moved+=event.dx;draw()}});draw()})();`);
    const source=await fetch('http://localhost:48512/worker.js').then(response=>response.text());
    await acceptance.setWorker(`const originalPost=self.postMessage.bind(self);self.postMessage=message=>{if(message.type==='ack'&&message.id>1)setTimeout(()=>originalPost(message),120);else originalPost(message)};`+source);
   });
   await page.waitForFunction(()=>acceptance.snapshot().statuses.at(-1)?.status==='ready');
   const box=await page.frameLocator('iframe').locator('canvas').boundingBox();
   await page.mouse.move(box.x+50,box.y+50);await page.mouse.down();
   await page.mouse.move(box.x+70,box.y+50);await page.waitForTimeout(25);
   await page.mouse.move(box.x+90,box.y+50);await page.waitForTimeout(25);await page.mouse.up();
   await page.waitForTimeout(600);
   const summary=await page.frameLocator('iframe').getByRole('status').textContent();
   assert.equal(summary,'Moved 40');
  }else if(name==='removed focus'){
   await page.frameLocator('iframe').getByRole('button',{name:'Device B',exact:true}).focus();
   await page.evaluate(()=>acceptance.setDevices([{id:'device-A',label:'Device A'},{id:'device-C',label:'Device C'}]));
   await page.waitForTimeout(180);
   const active=await page.frameLocator('iframe').locator('body').evaluate(()=>({tag:document.activeElement.tagName,label:document.activeElement.getAttribute('aria-label'),text:document.activeElement.textContent.slice(0,80)}));
   assert.equal(active.tag,'BUTTON');assert.ok(['Device A','Device C','Open selected device details'].includes(active.label));
  }else{
   const devices=Array.from({length:20},(_,index)=>({id:`device-${index}`,label:`Long device name for keyboard focus ${index}`}));
   await page.evaluate(devices=>acceptance.setDevices(devices),devices);
   const frame=page.frameLocator('iframe');
   await frame.getByRole('button',{name:devices.at(-1).label,exact:true}).focus();
   await page.evaluate(devices=>acceptance.setDevices(devices.slice(0,-1)),devices);
   await page.waitForTimeout(200);
   const active=await frame.locator('body').evaluate(()=>{const element=document.activeElement,box=element.getBoundingClientRect();return {label:element.getAttribute('aria-label'),top:box.top,bottom:box.bottom,height:innerHeight,scroll:document.scrollingElement.scrollTop}});
   fs.writeFileSync(path.join(out,'removed-distant-focus.json'),JSON.stringify(active,null,2));
   assert.equal(active.label,devices[0].label);
   assert.ok(active.top>=-1&&active.bottom<=active.height+1,`Recovered focus is outside the visible frame: ${JSON.stringify(active)}`);
  }
  results.push({name,pass:true});
 }catch(error){results.push({name,pass:false,error:String(error)});await page.screenshot({path:path.join(out,`${name.replace(' ','-')}.png`),fullPage:true});}
 await context.close();
}
fs.writeFileSync(path.join(out,'result.json'),JSON.stringify({browser:browser.version(),results},null,2));console.log(JSON.stringify(results,null,2));await browser.close();if(results.some(result=>!result.pass))process.exitCode=1;
