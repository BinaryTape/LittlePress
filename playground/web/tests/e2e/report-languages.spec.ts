import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
const catalogs = Object.fromEntries(await Promise.all(['en','zh'].map(async lang => [lang,JSON.parse(await readFile(new URL(`../../public/presets/report/catalog${lang==='zh'?'.zh':''}.json`,import.meta.url),'utf8'))])));
test.beforeEach(async({page})=>{
 await page.route('**/api/service/models',r=>r.fulfill({json:{engine:'offline',models:[],defaults:{widget:null,report:null}}}));
});
for(const lang of ['en','zh']) for (const width of [390, 1440]) test(`all 17 saved Reports open in ${lang} at ${width}px without generation`,async({page})=>{
 await page.setViewportSize({ width, height: 1000 });
 let posts=0; page.on('request',r=>{if(r.method()==='POST') posts++;});
 await page.goto(`/playground/flow/report?lang=${lang==='zh'?'zh-Hans':'en'}`);
 const list=page.getByRole('navigation',{name:lang==='zh'?'报告预设':'Report presets',exact:true});
 for(const s of catalogs[lang].scenarios){
  if (width === 390) await page.getByRole('button', { name: /^(Expand navigation|展开导航)$/ }).click();
  await list.getByRole('button',{name:s.title,exact:true}).click();
  if (width === 390) await expect(page.locator('.workspace-menu')).toBeHidden();
  const entry=catalogs[lang].entries.find((e:{scenarioId:string})=>e.scenarioId===s.id);
  await expect(page.getByRole('heading',{level:1})).toHaveText(entry.result.document.title);
  await expect(page.locator('.report-body .a2ui-surface')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
 }
 expect(posts).toBe(0);
});
test('language change replaces the open preset and its regeneration input',async({page})=>{
 await page.goto('/playground/flow/report?report=field-ops-1&lang=en');
 const en=catalogs.en.entries.find((e:{scenarioId:string})=>e.scenarioId==='field-ops-1');
 const zh=catalogs.zh.entries.find((e:{scenarioId:string})=>e.scenarioId==='field-ops-1');
 await expect(page.getByRole('heading',{level:1})).toHaveText(en.result.document.title);
 await page.locator('.workspace-settings-trigger').click();
 await page.locator('#workspace-interface-language').selectOption('zh');
 await page.keyboard.press('Escape');
 await expect(page.getByRole('heading',{level:1})).toHaveText(zh.result.document.title);
 let sent: Record<string, unknown> | null = null;
 await page.route('**/api/service/report-generations/stream', async route => {
   sent = route.request().postDataJSON();
   await route.fulfill({ status: 503, json: { detail: 'No model is called in this input test.' } });
 });
 expect(new URL(page.url()).searchParams.get('report')).toBe('field-ops-1');
 await page.reload();
 await expect(page.getByRole('heading',{level:1})).toHaveText(zh.result.document.title);
 await page.getByRole('button',{name:'生成',exact:true}).click();
 await expect.poll(() => sent).not.toBeNull();
 expect(sent!.locale).toBe('zh-CN');
 expect(sent!.question).toBe(catalogs.zh.scenarios.find((s:{id:string})=>s.id==='field-ops-1').question);
});
