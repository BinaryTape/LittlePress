import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';

const base = process.argv[2] ?? 'http://127.0.0.1:48511/';
const output = path.resolve(process.argv[3] ?? 'build/program-runtime-r1/browser-smoke-1');
fs.mkdirSync(output,{recursive:true});
if (fs.existsSync(path.join(output,'result.json'))) throw new Error('Use a new evidence directory');
// Playwright's own Chromium unless LP_TEST_CHROME names another browser (never the user's Chrome by default).
const chrome = process.env.LP_TEST_CHROME;
const browser = await chromium.launch({headless:true,...(chrome ?{executablePath:chrome}:{})});
const page = await browser.newPage({viewport:{width:1440,height:1100}});
const errors = [], consoleErrors = [], checks = [];
page.on('pageerror',error=>errors.push(String(error)));
page.on('console',message=>{if(message.type()==='error')consoleErrors.push(message.text());});
try {
  await page.goto(base);
  await page.waitForFunction(()=>globalThis.acceptance?.snapshot().statuses.at(-1)?.status === 'ready',{},{timeout:15000});
  checks.push('actual first frame');
  const frame = page.frameLocator('iframe');
  await frame.getByRole('button',{name:'Device A',exact:true}).waitFor();
  await page.getByLabel('Notes').fill('Draft survives program recovery');
  await frame.getByRole('button',{name:'Device B',exact:true}).click();
  await page.waitForFunction(()=>acceptance.snapshot().state.inputs.selectedDeviceId === 'device-B');
  checks.push('program to Host selection');
  await page.getByLabel('Selected device').selectOption('device-C');
  await frame.getByRole('button',{name:'Device C',exact:true}).waitFor();
  await page.waitForFunction(()=>acceptance.snapshot().state.inputs.selectedDeviceId === 'device-C');
  checks.push('Host to program selection');
  await frame.getByRole('button',{name:'Zoom in',exact:true}).click();
  await frame.getByRole('status').filter({hasText:'110%'}).waitFor();
  checks.push('local zoom');
  await frame.getByRole('button',{name:'Open selected device details',exact:true}).click();
  await page.waitForFunction(()=>acceptance.snapshot().calls.length===1);
  await frame.getByRole('status').filter({hasText:'Details opened'}).waitFor();
  checks.push('asynchronous Host action');
  await page.screenshot({path:path.join(output,'normal.png'),fullPage:true});
  await page.getByRole('button',{name:'Retry',exact:true}).click();
  await page.waitForFunction(()=>acceptance.snapshot().statuses.at(-1)?.status==='ready');
  if (await page.getByLabel('Notes').inputValue() !== 'Draft survives program recovery') throw new Error('Draft lost');
  if (await page.getByLabel('Selected device').inputValue() !== 'device-C') throw new Error('Selection lost');
  checks.push('retry keeps draft and selection');
} catch(error) {
  errors.push(String(error));
  await page.screenshot({path:path.join(output,'failure.png'),fullPage:true});
} finally {
  const snapshot = await page.evaluate(()=>globalThis.acceptance?.snapshot()).catch(()=>null);
  const result = {browser:browser.version(),checks,errors,consoleErrors,snapshot};
  fs.writeFileSync(path.join(output,'result.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result,null,2));
  await browser.close();
}
if(errors.length) process.exitCode=1;
