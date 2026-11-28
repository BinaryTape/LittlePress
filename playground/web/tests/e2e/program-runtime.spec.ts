import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
const fixture = '/tests/fixtures/relationship-graph-host.html';

for (const [scenario, error] of [['disabled','disabled'], ['version','runtime_not_allowed'], ['permission','missing_action']] as const) {
  test(`${scenario} refuses before reading source or creating a frame`, async ({ page }) => {
    await page.goto(`${fixture}?scenario=${scenario}`);
    await expect(page.locator('[data-program-error]')).toHaveAttribute('data-program-error', error);
    await expect(page.locator('[data-source-reads]')).toHaveText('0');
    await expect(page.locator('iframe')).toHaveCount(0);
    await page.getByRole('combobox', { name:'Selected device' }).selectOption('B');
    await expect(page.getByRole('status').filter({hasText:'Selected:'})).toHaveText('Selected: B');
  });
}

test('source byte mismatch is visible and never starts the runtime', async ({ page }) => {
  await page.goto(`${fixture}?scenario=hash`);
  await expect(page.locator('[data-program-error]')).toHaveAttribute('data-program-error','source_hash_mismatch');
  await expect(page.getByRole('alert')).toContainText('program bytes do not match');
  await expect(page.locator('[data-source-reads]')).toHaveText('1');
  await expect(page.locator('iframe')).toHaveCount(0);
});

for (const scenario of ['loop', 'flood'] as const) {
  test(`${scenario} exceeds the guest budget without damaging the Host`, async ({ page }) => {
    await page.goto(`${fixture}?scenario=${scenario}`);
    await expect(page.locator('[data-program-error]')).toHaveAttribute('data-program-error','budget');
    await page.getByRole('textbox',{name:'Notes',exact:true}).fill('Keep this draft.');
    await page.getByRole('combobox',{name:'Selected device',exact:true}).selectOption('B');
    if(scenario==='loop') {
      await page.getByRole('button',{name:'Retry graph',exact:true}).click();
      await expect(page.locator('[data-relationship-graph-state=ready]')).toBeVisible();
      await expect(page.frameLocator('iframe').getByRole('button',{name:'Sensor B',exact:true})).toHaveAttribute('aria-pressed','true');
      await expect(page.locator('[data-source-reads]')).toHaveText('2');
    }
    await expect(page.getByRole('textbox',{name:'Notes',exact:true})).toHaveValue('Keep this draft.');
  });
}

test('the guest cannot invent a device in its layout', async ({ page }) => {
  await page.goto(`${fixture}?scenario=scene`);
  await expect(page.locator('[data-program-error]')).toHaveAttribute('data-program-error','invalid_scene');
  await expect(page.getByRole('combobox',{name:'Selected device'})).toHaveValue('A');
});

test('a rejected asynchronous state callback fails locally', async ({ page }) => {
  await page.goto(`${fixture}?scenario=rejected`);
  await expect(page.locator('[data-program-error]')).toHaveAttribute('data-program-error','execution');
  await page.getByRole('textbox',{name:'Notes'}).fill('Still editable');
  await expect(page.getByRole('combobox',{name:'Selected device'})).toHaveValue('A');
});

test('an unsupported Promise snapshot API fails instead of hiding a rejected chain', async ({ page }) => {
  await page.goto(`${fixture}?scenario=readyUnavailable`);
  await expect(page.locator('[data-program-error]')).toHaveAttribute('data-program-error','execution');
  await page.getByRole('textbox',{name:'Notes'}).fill('Still editable');
  await expect(page.getByRole('combobox',{name:'Selected device'})).toHaveValue('A');
});

test('a handled asynchronous callback rejection keeps the graph usable', async ({ page }) => {
  await page.goto(`${fixture}?scenario=recovered`);
  await expect(page.locator('[data-relationship-graph-state=ready]')).toBeVisible();
  await expect(page.frameLocator('iframe').getByRole('button',{name:'Gateway A',exact:true})).toBeVisible();
  await page.getByRole('combobox',{name:'Selected device'}).selectOption('B');
  await expect(page.frameLocator('iframe').getByRole('button',{name:'Sensor B',exact:true})).toHaveAttribute('aria-pressed','true');
});

for (const scenario of ['isolated','escaped'] as const) {
  test(`${scenario} guest uses the isolated engine and the admitted source byte limit`, async ({ page }) => {
    await page.goto(`${fixture}?scenario=${scenario}`);
    await expect(page.locator('[data-relationship-graph-state=ready]')).toBeVisible({timeout:12000});
    await expect(page.frameLocator('iframe').getByRole('button',{name:'Gateway A',exact:true})).toBeVisible();
  });
}

test('two running programs keep independent selections and drafts', async ({ page }) => {
  await page.goto(`${fixture}?two`);
  const first=page.getByRole('region',{name:'First graph',exact:true});
  const second=page.getByRole('region',{name:'Second graph',exact:true});
  await expect(first.locator('[data-relationship-graph-state=ready]')).toBeVisible();
  await expect(second.locator('[data-relationship-graph-state=ready]')).toBeVisible();
  await second.getByRole('textbox',{name:'Notes'}).fill('Second draft');
  await first.frameLocator('iframe').getByRole('button',{name:'Sensor B',exact:true}).click();
  await expect(first.getByRole('combobox',{name:'Selected device'})).toHaveValue('B');
  await expect(second.getByRole('combobox',{name:'Selected device'})).toHaveValue('A');
  await second.getByRole('combobox',{name:'Selected device'}).selectOption('C');
  await expect(first.frameLocator('iframe').getByRole('button',{name:'Sensor B',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(second.getByRole('textbox',{name:'Notes'})).toHaveValue('Second draft');
});

test('first-frame timeout consumes foreground time across background resumes', async ({ page }) => {
  await page.goto(`${fixture}?scenario=silent`);
  await expect(page.locator('iframe')).toHaveCount(1);
  await page.waitForTimeout(6200);
  await page.evaluate(()=>{ Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForTimeout(5500);
  await expect(page.locator('[data-relationship-graph-state=loading]')).toBeVisible();
  await page.getByRole('combobox',{name:'Selected device'}).selectOption('B');
  await page.evaluate(()=>{ Object.defineProperty(document,'hidden',{configurable:true,get:()=>false});document.dispatchEvent(new Event('visibilitychange')); });
  await expect(page.locator('[data-program-error=first_frame_timeout]')).toBeVisible({timeout:4500});
  await expect(page.getByRole('combobox',{name:'Selected device'})).toHaveValue('B');
});

test('a null selection received during WASM initialization remains null in the guest', async ({ page }) => {
  const source=await readFile(new URL('../../../../ui-foundation/surface/typescript/packages/renderer-web/dist/graph/program/worker.js',import.meta.url),'utf8');
  await page.goto(fixture);
  const selected=await page.evaluate(async source=>{
    const worker=new Worker(URL.createObjectURL(new Blob([source],{type:'text/javascript'})));
    const identity={bridge_version:1,instance_id:crypto.randomUUID(),session_id:crypto.randomUUID(),execution_id:crypto.randomUUID()};
    try {
      return await new Promise<number>((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new Error('Worker startup timed out')),10000);
        worker.onmessage=({data})=>{
          if(data.kind==='scene'){clearTimeout(timer);resolve(data.body.positions[0].x);}
          if(data.kind==='failed'){clearTimeout(timer);reject(new Error(data.body.code));}
        };
        worker.onerror=()=>reject(new Error('Worker failed'));
        worker.postMessage({...identity,kind:'initialize',state_revision:0,body:{graph:{nodes:[{id:'A',label:'Gateway'}],edges:[]},selectedId:'A',locale:'en',sourceText:"lp.onState(state=>lp.graph.render([{id:'A',x:state.selectedDeviceId===null?444:100,y:100}],state.state_revision));"}});
        worker.postMessage({...identity,kind:'state',state_revision:1,body:{selectedId:null}});
      });
    } finally {worker.terminate();}
  },source);
  expect(selected).toBe(444);
});
