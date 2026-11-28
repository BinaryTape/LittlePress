// Real-browser checks for out-of-frame action confirmation: keyboard round trips, pointer focus,
// and the trusted, armed click (docs/architecture/surface-pipeline.md).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
const base=process.argv[2]??'http://127.0.0.1:48511/';
const output=path.resolve(process.argv[3]??'build/aegis-confirmation');fs.mkdirSync(output,{recursive:true});
// Playwright's own Chromium unless LP_TEST_CHROME names another browser (never the user's Chrome by default).
const chrome = process.env.LP_TEST_CHROME;
const browser=await chromium.launch({headless:true,...(chrome ?{executablePath:chrome}:{})});
const results=[],errors=[];
async function run(name,callback){
 const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage();
 page.on('pageerror',error=>errors.push({name,error:String(error)}));
 try{
  await page.goto(base);await page.waitForFunction(()=>acceptance.snapshot().statuses.at(-1)?.status==='ready');
  await page.evaluate(()=>acceptance.setConsequence('confirm'));
  await page.waitForFunction(()=>acceptance.snapshot().statuses.at(-1)?.status==='ready');
  await callback(page);results.push({name,pass:true});
 }catch(error){results.push({name,pass:false,error:String(error)});await page.screenshot({path:path.join(output,`${results.length}-failure.png`),fullPage:true});}
 await context.close();
}
const frame=page=>page.frames().find(item=>item!==page.mainFrame());
const innerFocus=async page=>frame(page).evaluate(()=>document.activeElement?.tagName==='BUTTON'?document.activeElement.textContent:document.activeElement?.tagName);
const outerFocus=page=>page.evaluate(()=>document.activeElement?.tagName==='BUTTON'?document.activeElement.textContent:document.activeElement?.tagName);
const program=page=>page.frameLocator('iframe').getByRole('button',{name:'Open selected device details'});
const bar=page=>page.getByRole('group',{name:'Open device details'});
const calls=page=>page.evaluate(()=>acceptance.snapshot().calls.length);

await run('Cancel by keyboard returns focus to the program button; Enter asks again',async page=>{
 await program(page).focus();await page.keyboard.press('Enter');await bar(page).waitFor();
 assert.equal(await outerFocus(page),'DIV','the bar, not Confirm, takes focus');
 await page.keyboard.press('Tab');assert.equal(await outerFocus(page),'Cancel');
 await page.keyboard.press('Enter');await bar(page).waitFor({state:'detached'});
 await page.waitForFunction(()=>true);await page.waitForTimeout(100);
 assert.equal(await outerFocus(page),'IFRAME');assert.equal(await innerFocus(page),'Open selected device details');
 await page.keyboard.press('Enter');await bar(page).waitFor();
 assert.equal(await calls(page),0);
});

await run('Confirm by keyboard runs once and returns focus to the program',async page=>{
 await program(page).focus();await page.keyboard.press('Enter');await bar(page).waitFor();
 await page.keyboard.press('Tab');await page.keyboard.press('Tab');assert.equal(await outerFocus(page),'Confirm');
 await page.waitForTimeout(600);await page.keyboard.press('Enter');await bar(page).waitFor({state:'detached'});
 await page.waitForFunction(()=>acceptance.snapshot().calls.length===1);
 await page.waitForTimeout(100);
 assert.equal(await outerFocus(page),'IFRAME');
 assert.match(await innerFocus(page),/Open selected device details|Details opened|Opening details/);
});

await run('script clicks never confirm, and a real click needs the arming delay',async page=>{
 await program(page).focus();await page.keyboard.press('Enter');await bar(page).waitFor();
 const confirm=page.getByRole('button',{name:'Confirm',exact:true});
 await confirm.click();await page.waitForTimeout(100);
 assert.equal(await calls(page),0,'a real click within 500 ms is ignored');
 await page.waitForTimeout(600);
 await page.evaluate(()=>[...document.querySelectorAll('button')].find(button=>button.textContent==='Confirm').click());
 await page.evaluate(()=>[...document.querySelectorAll('button')].find(button=>button.textContent==='Confirm').dispatchEvent(new MouseEvent('click',{bubbles:true})));
 await page.waitForTimeout(100);
 assert.equal(await calls(page),0,'script clicks are untrusted');
 assert.equal(await bar(page).count(),1);
 await confirm.click();await page.waitForFunction(()=>acceptance.snapshot().calls.length===1);
});

await run('focus handed back from the Host returns to a zoom control too',async page=>{
 const zoom=page.frameLocator('iframe').getByRole('button',{name:/zoom in/i}).first();
 assert.ok(await zoom.count(),'the diagram layout shows zoom controls');
 await zoom.focus();const label=await innerFocus(page);
 await page.evaluate(()=>document.getElementById('retry').focus());
 await page.evaluate(()=>document.querySelector('iframe').focus());await page.waitForTimeout(100);
 assert.equal(await innerFocus(page),label);
});

await run('pressing into the drawing does not pull focus onto the last button',async page=>{
 await program(page).focus();
 await page.evaluate(()=>document.getElementById('retry').focus());
 const box=await page.locator('iframe').boundingBox();
 await page.mouse.click(box.x+box.width-20,box.y+20);await page.waitForTimeout(100);
 assert.notEqual(await innerFocus(page),'Open selected device details');
});

fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({browser:browser.version(),results,errors,passed:results.every(result=>result.pass)&&errors.length===0},null,2));
console.log(JSON.stringify({results,errors},null,1));
await browser.close();if(results.some(result=>!result.pass)||errors.length)process.exitCode=1;
