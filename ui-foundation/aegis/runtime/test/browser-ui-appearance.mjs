// A Host appearance reaches the page, a new environment changes it without a restart, an
// appearance that is hard to read falls back, and without one every element computes the same
// styles as the stylesheet before appearances existed.
// Run from this package after `node scripts/build.mjs`: node test/browser-ui-appearance.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { compileExample } from '../scripts/build-ui.mjs';
import { stylesheet } from '../src/ui/styles.js';
import { PALETTES } from '../src/ui/appearance.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const programs = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-ui-appearance-'));
const appearance = {
  color: { ...PALETTES.dark, bg: '#101010', accent: '#ffb000', accentText: '#101010' },
  text: { body: 20, title: 26, heading: 22, caption: 16.5 },
  boldText: true, minTouchTarget: 48, controlHeight: 44,
  radius: { control: 4, card: 20, pill: 6 },
  space: { gap: 16, cardPadding: 18, cardGap: 8 },
};
const light = { ...appearance, color: { ...PALETTES.light, bg: '#fffbe6' }, text: { body: 30, title: 37.5, heading: 31.5, caption: 25.5 }, boldText: false };
fs.writeFileSync(path.join(programs, 'appearance.json'), JSON.stringify(appearance));
fs.writeFileSync(path.join(programs, 'unreadable.json'), JSON.stringify({ ...appearance, color: { ...appearance.color, text: '#303030' } }));
fs.writeFileSync(path.join(programs, 'app.js'), await compileExample(`function App() {
  const [count, setCount] = React.useState(0);
  const environment = useEnvironment();
  return <div className="lp-card">
    <button onClick={() => setCount(count + 1)}>count {count}</button>
    <p id="seen">theme {environment.theme} body {environment.appearance ? environment.appearance.text.body : 'none'}</p>
  </div>;
}`));

const server = spawn(process.execPath, ['scripts/serve-ui.mjs', '--dir', programs], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
const base = await new Promise((resolve, reject) => {
  server.stdout.once('data', chunk => resolve(String(chunk).trim().split('\n')[0]));
  server.once('exit', code => reject(new Error(`serve-ui exited with ${code}`)));
});
// Playwright's own Chromium unless LP_TEST_CHROME names another browser (never the user's Chrome by default).
const chrome = process.env.LP_TEST_CHROME;
const browser = await chromium.launch({ headless: true, ...(chrome ? { executablePath: chrome } : {}) });
const checks = [];
const open = async query => {
  const page = await browser.newPage();
  await page.goto(`${base}run.html?program=programs/app.js&${query}`);
  await page.waitForFunction(() => ['ready', 'failed'].includes(globalThis.__lpRun?.status), null, { timeout: 20000 });
  assert.equal(await page.evaluate(() => globalThis.__lpRun.status), 'ready');
  return { page, frame: page.frames().find(item => item !== page.mainFrame()) };
};
const look = frame => frame.evaluate(() => {
  const style = element => getComputedStyle(element);
  const button = document.querySelector('button'), card = document.querySelector('.lp-card');
  return {
    background: style(document.body).backgroundColor, fontSize: style(document.body).fontSize, weight: style(document.body).fontWeight,
    buttonHeight: style(button).minHeight, buttonRadius: style(button).borderTopLeftRadius, cardRadius: style(card).borderTopLeftRadius,
    cardPadding: style(card).paddingTop, inline: document.documentElement.style.backgroundColor, stats: globalThis.__lpStats.appearance,
    seen: document.getElementById('u-seen').textContent, button: button.textContent,
  };
});
try {
  const { page, frame } = await open('theme=dark&appearance=programs/appearance.json');
  const first = await look(frame);
  checks.push(['the Host appearance sets colours, sizes, corners, gaps and weights', first.background === 'rgb(16, 16, 16)' && first.fontSize === '20px' && first.weight === '700'
    && first.buttonHeight === '48px' && first.buttonRadius === '4px' && first.cardRadius === '20px' && first.cardPadding === '18px' && first.inline === '' && first.stats?.status === 'host', first]);
  checks.push(['the program reads the appearance', first.seen === 'theme dark body 20', first.seen]);
  await frame.getByRole('button').click();
  await frame.waitForFunction(() => document.querySelector('button').textContent === 'count 1');
  const loads = await page.evaluate(() => globalThis.__lpRun.statuses.filter(item => item.status === 'loading').length);
  await page.evaluate(next => globalThis.__lpSetEnvironment({ theme: 'light', locale: 'en', reducedMotion: false, appearance: next }), light);
  await frame.waitForFunction(() => document.getElementById('u-seen').textContent === 'theme light body 30', null, { timeout: 5000 });
  const second = await look(frame);
  const statuses = await page.evaluate(() => globalThis.__lpRun.statuses.map(item => item.status));
  checks.push(['an environment message changes the page and the program without a restart', second.background === 'rgb(255, 251, 230)' && second.fontSize === '30px'
    && second.weight === '400' && second.button === 'count 1' && statuses.filter(item => item === 'loading').length === loads && !statuses.includes('failed'), { second, statuses }]);
  await page.evaluate(() => globalThis.__lpSetEnvironment({ theme: 'dark', locale: 'en', reducedMotion: false }));
  await frame.waitForFunction(() => document.getElementById('u-seen').textContent === 'theme dark body none', null, { timeout: 5000 });
  const third = await look(frame);
  checks.push(['an environment without appearance goes back to the built-in look', third.background === 'rgb(17, 24, 33)' && third.fontSize === '15px' && third.button === 'count 1' && third.stats?.status === 'built-in', third]);
  let refused = null;
  try { await page.evaluate(() => globalThis.__lpSetEnvironment({ theme: 'dark', locale: 'en', reducedMotion: false, appearance: { color: {} } })); } catch (error) { refused = String(error.message); }
  checks.push(['a malformed appearance is refused by the Host SDK', /invalid_environment/.test(refused ?? ''), refused]);
  await page.close();

  const unreadable = await open('theme=dark&appearance=programs/unreadable.json');
  const fallback = await look(unreadable.frame);
  checks.push(['text that is hard to read sends the whole appearance back to the built-in look', fallback.background === 'rgb(17, 24, 33)' && fallback.fontSize === '15px'
    && fallback.stats?.status === 'fallback' && fallback.stats?.reason === 'contrast:text/bg' && fallback.seen === 'theme dark body 20', fallback]);
  await unreadable.page.close();

  // Every element computes the same styles with the variables as with the values written out.
  const sample = `<main id="program"><div class="lp-root"><h1>a</h1><h2>b</h2><h3>c</h3><h4>d</h4><p>p <small>s</small> <code>c</code></p><pre>x</pre>
    <table><tr><th>h</th><td>d</td></tr></table><div class="lp-row"><button>b</button><button class="lp-btn-primary">p</button><button class="lp-btn-danger">d</button></div>
    <div class="lp-col lp-card"><span class="lp-card-title">t</span><span class="lp-text-title">t</span><span class="lp-text-heading">h</span><span class="lp-text-caption">c</span>
    <span class="lp-badge lp-tone-accent">b</span><div class="lp-stat"><span class="lp-stat-label">l</span><span class="lp-stat-value">v</span></div></div>
    <div class="lp-grid"><label class="lp-check"><input type="checkbox">c</label><input type="text"><select><option>o</option></select><textarea></textarea><input type="color"><input type="range"></div>
    <div class="lp-tabs"><button class="lp-tab lp-tab-on">a</button><button class="lp-tab">b</button></div><div class="lp-field"><div class="lp-field-head"><label>l</label><span class="lp-field-value">v</span></div></div>
    <canvas width="20" height="20"></canvas><lp-scene3d><span class="lp-scene-label">l</span></lp-scene3d><div class="lp-chart"><span class="lp-chart-title">c</span><div class="lp-chart-legend"><span>l</span></div></div></div></main>`;
  for (const dark of [false, true]) {
    const computed = async css => {
      const page = await browser.newPage();
      await page.setContent(`<!doctype html><html><head><style>${css}</style></head><body>${sample}</body></html>`);
      const values = await page.evaluate(() => [...document.querySelectorAll('*')].map(element => { const style = getComputedStyle(element); return [...style].map(name => `${name}:${style.getPropertyValue(name)}`).filter(entry => !entry.startsWith('--')).join(';'); }));
      await page.close();
      return values;
    };
    const old = await computed(fs.readFileSync(path.join(root, `test/fixtures/stylesheet-${dark ? 'dark' : 'light'}-before-appearance.css`), 'utf8'));
    const now = await computed(stylesheet(dark));
    const differing = old.map((value, index) => value === now[index] ? null : index).filter(index => index !== null);
    checks.push([`without an appearance every element computes the same styles as before (${dark ? 'dark' : 'light'})`, old.length > 40 && differing.length === 0, { elements: old.length, differing }]);
  }
} finally {
  await browser.close();
  server.kill();
  fs.rmSync(programs, { recursive: true, force: true });
}
let failed = 0;
for (const [name, ok, detail] of checks) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
  if (!ok) { failed++; console.log('     ', JSON.stringify(detail)); }
}
process.exit(failed ? 1 : 0);
