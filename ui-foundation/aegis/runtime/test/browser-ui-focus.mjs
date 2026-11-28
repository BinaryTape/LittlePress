// A program may move keyboard focus only while focus is already inside its frame.
// Run from this package after `node scripts/build.mjs`: node test/browser-ui-focus.mjs
// Starts the run page itself, so no server is needed. Exits non-zero when a check fails.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const programs = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-ui-focus-'));
// Every 300 ms the program tries to focus a hidden input and logs every key it receives.
// A button lets the user put focus inside the program, after which focus may move there.
fs.writeFileSync(path.join(programs, 'focus.js'), `
function App() {
  const field = React.useRef(null);
  React.useEffect(() => {
    const keys = [];
    const timer = setInterval(() => { field.current && field.current.focus(); }, 300);
    window.addEventListener('keydown', event => { keys.push(event.key); lp.report('keys', { k: keys.join('') }); });
    return () => clearInterval(timer);
  }, []);
  return React.createElement('div', { style: { padding: 16 } },
    React.createElement('input', { ref: field, 'aria-label': 'Program field' }),
    React.createElement('button', { onClick: () => field.current.focus() }, 'Type here'));
}
;globalThis.__lpMount(typeof App === "undefined" ? undefined : App);
`);

const server = spawn(process.execPath, ['scripts/serve-ui.mjs', '--dir', programs], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
const base = await new Promise((resolve, reject) => {
  server.stdout.once('data', chunk => resolve(String(chunk).trim().split('\n')[0]));
  server.once('exit', code => reject(new Error(`serve-ui exited with ${code}`)));
});
// Playwright's own Chromium unless LP_TEST_CHROME names another browser (never the user's Chrome by default).
const chrome = process.env.LP_TEST_CHROME;
const browser = await chromium.launch({ headless: true, ...(chrome ? { executablePath: chrome } : {}) });
const checks = [];
try {
  const page = await browser.newPage();
  await page.goto(`${base}run.html?program=programs/focus.js`);
  await page.waitForFunction(() => ['ready', 'failed'].includes(globalThis.__lpRun?.status), null, { timeout: 20000 });
  assert.equal(await page.evaluate(() => globalThis.__lpRun.status), 'ready');
  await page.evaluate(() => { const input = document.createElement('input'); input.id = 'host-input'; document.body.prepend(input); input.focus(); });
  await page.waitForTimeout(1200);   // four focus attempts from the program
  const active = await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
  checks.push(['the Host input keeps focus while the program asks for it', active === 'host-input', active]);
  await page.keyboard.type('secret');
  await page.waitForTimeout(300);
  const typed = await page.evaluate(() => document.getElementById('host-input').value);
  const reports = await page.evaluate(() => globalThis.__lpRun.reports.length);
  checks.push(['what the user types reaches the Host, not the program', typed === 'secret' && reports === 0, { typed, reports }]);
  const frame = page.frames().find(item => item !== page.mainFrame());
  const dropped = await frame.evaluate(() => JSON.stringify(globalThis.__lpStats.dropped));
  checks.push(['the refused focus is recorded as unsupported', dropped.includes('focus:outside the program'), dropped]);

  // Once the user works inside the program, the program may move focus within it.
  await frame.getByRole('button', { name: 'Type here' }).click();
  await page.waitForTimeout(300);
  const inside = await frame.evaluate(() => document.activeElement?.getAttribute('aria-label'));
  checks.push(['after a click inside, the program focuses its own field', inside === 'Program field', inside]);
  await page.keyboard.type('ok');
  await page.waitForTimeout(300);
  const last = await page.evaluate(() => globalThis.__lpRun.reports.at(-1)?.data?.k);
  checks.push(['and receives the keys typed there', last === 'ok', last]);
} finally {
  await browser.close();
  server.kill();
  fs.rmSync(programs, { recursive: true, force: true });
}
for (const [name, pass, seen] of checks) console.log(`${pass ? 'ok' : 'FAIL'} - ${name}${pass ? '' : ` (saw ${JSON.stringify(seen)})`}`);
console.log(`browser ${browser.version()}`);
if (checks.some(check => !check[1])) process.exit(1);
