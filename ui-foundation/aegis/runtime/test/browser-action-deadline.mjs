import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const out=path.resolve(process.argv[2]);fs.mkdirSync(out,{recursive:true});
const browser=await chromium.launch({headless:true,...(process.env.LP_TEST_CHROME?{executablePath:process.env.LP_TEST_CHROME}:{})});
const page=await browser.newPage();
try{
 await page.goto('http://127.0.0.1:48511/');await page.waitForFunction(()=>acceptance.snapshot().statuses.at(-1)?.status==='ready');
 await page.evaluate(async()=>{acceptance.setMode('pending');await acceptance.setActionTimeout(40000)});
 await page.waitForFunction(()=>acceptance.snapshot().statuses.at(-1)?.status==='ready');
 await page.frameLocator('iframe').getByRole('button',{name:'Open selected device details',exact:true}).click();
 await page.waitForTimeout(31000);
 await page.evaluate(()=>acceptance.complete({status:'succeeded',value:null}));await page.waitForTimeout(200);
 const summary=await page.frameLocator('iframe').getByRole('status').textContent();
 fs.writeFileSync(path.join(out,'observation.json'),JSON.stringify({browser:browser.version(),summary,snapshot:await page.evaluate(()=>acceptance.snapshot())},null,2));
 assert.match(summary,/Details opened/);fs.writeFileSync(path.join(out,'result.json'),JSON.stringify({passed:true},null,2));
}catch(error){fs.writeFileSync(path.join(out,'result.json'),JSON.stringify({passed:false,error:String(error)},null,2));process.exitCode=1}
finally{await browser.close()}
