// Launches the registered `aegis-quickjs-ui` 2.1.0 runtime the way the Android Host does: the
// page is served from one origin, `worker.js` carries the page's Content Security Policy as a
// response header, and the launch has no display or worker text, so the bootstrap loads both
// beside itself. Also checks that an idle program gets no turns, that a display with the wrong
// bytes or a missing worker fails the program, and that a Web launch without the texts is refused.
//
//   node test/browser-native-launch.mjs <new evidence directory>
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtimeDir = path.resolve(root, '../spec/runtime/aegis-quickjs-ui/2.1.0');
const out = path.resolve(process.argv[2] ?? 'build/browser-native-launch');
if (fs.existsSync(out)) throw new Error(`Use a new evidence directory: ${out}`);
fs.mkdirSync(out, { recursive: true });

const ORIGIN = 'https://lp-native-launch.test';
const MEDIA = { '.html': 'text/html', '.js': 'text/javascript' };
const identity = { bridge_version: 1, instance_id: 'native-instance', session_id: 'native-session', execution_epoch: 1 };
const environment = { theme: 'light', locale: 'en', reducedMotion: false };
const pagePolicy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(fs.readFileSync(path.join(runtimeDir, 'bootstrap.html'), 'utf8'))[1];

const WEB_HOST = `<!doctype html><iframe id="program" sandbox="allow-scripts allow-same-origin" src="bootstrap.html#nonce=web-nonce&transport=web"></iframe>
<script>
globalThis.__sent = [];
const frame = document.getElementById('program');
addEventListener('message', event => {
  if (event.source !== frame.contentWindow || event.data?.type !== 'lp-bootstrap-ready') return;
  const channel = new MessageChannel();
  channel.port1.onmessage = message => globalThis.__sent.push(message.data);
  globalThis.__launch = launch => channel.port1.postMessage(launch);
  frame.contentWindow.postMessage({ type: 'lp-connect', nonce: 'web-nonce' }, '*', [channel.port2]);
  globalThis.__connected = true;
});
</script>`;

const browser = await chromium.launch({ headless: true, ...(process.env.LP_TEST_CHROME ? { executablePath: process.env.LP_TEST_CHROME } : {}) });
const results = [];

/** Opens one page as the Android Host would and launches [example]. */
async function open({ example, displayBytes, missing = [], transport = 'android', inline = false }) {
  const page = await browser.newPage();
  const requested = [];
  await page.route(`${ORIGIN}/**`, route => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (name === 'web-host.html') return route.fulfill({ status: 200, body: WEB_HOST, headers: { 'content-type': 'text/html' } });
    requested.push(name);
    const file = path.join(runtimeDir, name);
    if (missing.includes(name) || !['bootstrap.html', 'bootstrap.js', 'display.js', 'worker.js'].includes(name)) return route.fulfill({ status: 404, body: '' });
    const body = name === 'display.js' && displayBytes ? displayBytes : fs.readFileSync(file);
    const headers = { 'content-type': MEDIA[path.extname(name)], 'cache-control': 'no-store', 'access-control-allow-origin': ORIGIN };
    // As the Hosts do: a Worker loaded from a URL takes its policy from its own response.
    if (name === 'worker.js') headers['content-security-policy'] = pagePolicy;
    return route.fulfill({ status: 200, body, headers });
  });
  const artifact = JSON.parse(fs.readFileSync(path.join(runtimeDir, `example/${example}-artifact.json`), 'utf8'));
  const state = JSON.parse(fs.readFileSync(path.join(runtimeDir, `example/${example}-state.json`), 'utf8'));
  const sourceText = fs.readFileSync(path.join(runtimeDir, `example/${example}.js`), 'utf8');
  const launch = { type: 'lp-launch', identity, artifact, sourceText, state, environment };
  if (inline) Object.assign(launch, { displaySource: fs.readFileSync(path.join(runtimeDir, 'display.js'), 'utf8'), workerSource: fs.readFileSync(path.join(runtimeDir, 'worker.js'), 'utf8') });
  if (transport === 'web') {
    // A parent page frames the bootstrap and talks to it over a MessageChannel, as the Web Host does.
    await page.goto(`${ORIGIN}/web-host.html`);
    await page.waitForFunction(() => globalThis.__connected === true);
    await page.evaluate(launch => globalThis.__launch(launch), launch);
    return { page, requested };
  }
  await page.addInitScript(() => {
    globalThis.__sent = [];
    globalThis.LittlePressAegisNative = { onmessage: null, postMessage: text => globalThis.__sent.push(JSON.parse(text)) };
  });
  await page.goto(`${ORIGIN}/bootstrap.html#nonce=native-nonce&transport=android`);
  await page.waitForFunction(() => globalThis.__sent.some(message => message.type === 'lp-bootstrap-ready'));
  await page.evaluate(launch => globalThis.LittlePressAegisNative.onmessage({ data: JSON.stringify(launch) }), launch);
  return { page, requested };
}

const failureOf = page => page.waitForFunction(() => globalThis.__sent.find(message => message.kind === 'failed')?.payload.code, null, { timeout: 15000 }).then(handle => handle.jsonValue());

async function check(name, run) {
  try { await run(); results.push({ name, pass: true }); }
  catch (error) { results.push({ name, pass: false, error: String(error?.stack ?? error) }); }
}

await check('loads the display and worker beside the bootstrap', async () => {
  const { page, requested } = await open({ example: 'budget' });
  await page.waitForFunction(() => globalThis.__sent.some(message => message.kind === 'first_frame'), null, { timeout: 15000 });
  assert.deepEqual([...new Set(requested)].sort(), ['bootstrap.html', 'bootstrap.js', 'display.js', 'worker.js']);
  assert.equal(await page.evaluate(() => '__littlepressContracts' in globalThis), false);
  await page.screenshot({ path: path.join(out, 'budget.png') });
  // An idle program gets no turns: there is no heartbeat.
  const before = await page.evaluate(() => globalThis.__lpStats.turns);
  await page.waitForTimeout(3000);
  assert.equal(await page.evaluate(() => globalThis.__lpStats.turns), before);
  await page.close();
});

await check('refuses a display whose bytes do not match the bootstrap', async () => {
  const tampered = Buffer.concat([fs.readFileSync(path.join(runtimeDir, 'display.js')), Buffer.from('\n;void 0;\n')]);
  const { page } = await open({ example: 'budget', displayBytes: tampered });
  assert.equal(await failureOf(page), 'display_load_failed');
  assert.equal(await page.evaluate(() => globalThis.__sent.some(message => message.kind === 'first_frame')), false);
  await page.close();
});

await check('fails the program when the worker cannot be loaded', async () => {
  const { page } = await open({ example: 'budget', missing: ['worker.js'] });
  assert.equal(await failureOf(page), 'worker_failed');
  await page.close();
});

await check('refuses a Web launch without the display and worker texts', async () => {
  const { page, requested } = await open({ example: 'budget', transport: 'web' });
  assert.equal(await failureOf(page), 'invalid_launch');
  assert.equal(requested.includes('display.js'), false);
  await page.close();
});

await check('draws a Web launch with the texts through the same harness', async () => {
  // The positive control for the refusal above: the same parent page and launch, with the texts.
  const { page, requested } = await open({ example: 'budget', transport: 'web', inline: true });
  await page.waitForFunction(() => globalThis.__sent.some(message => message.kind === 'first_frame'), null, { timeout: 15000 });
  assert.equal(requested.includes('display.js') || requested.includes('worker.js'), false);
  await page.close();
});

await check('still takes the texts in the launch when they are sent', async () => {
  const { page, requested } = await open({ example: 'budget', inline: true });
  await page.waitForFunction(() => globalThis.__sent.some(message => message.kind === 'first_frame'), null, { timeout: 15000 });
  assert.deepEqual([...new Set(requested)].sort(), ['bootstrap.html', 'bootstrap.js']);
  await page.close();
});

await browser.close();
fs.writeFileSync(path.join(out, 'result.json'), `${JSON.stringify(results, null, 2)}\n`);
console.log(JSON.stringify(results, null, 2));
if (results.some(result => result.pass === false)) process.exit(1);
