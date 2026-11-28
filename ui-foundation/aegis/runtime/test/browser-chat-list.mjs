// Several programs in a chat-like list, as a Host shows them when a conversation opens.
// Checks three first-frame failures and one touch rule:
// 1. A program that animates from its first frame must still confirm that frame. Before it is
//    confirmed the frame is transparent and browsers run its animation frames rarely; a repaint
//    used to cancel the pending confirmation every time. A page with one such program shows this
//    in Chrome and WebKit; in the five-program list only WebKit shows it.
// 2. A program mounted below the first screen must not use up its first-frame budget before the
//    user scrolls to it: browsers do not run animation frames for an iframe outside the viewport.
// 3. Slow source and asset reads keep their own deadlines; they must not use up the first-frame
//    budget of a program that is on screen while it loads.
// 4. Quick repeated taps on program controls must not zoom the page (iOS treats them as a double
//    tap). The runtime page declares touch-action: manipulation on its root; pinch zoom stays.
// Usage: node test/browser-chat-list.mjs <evidence-dir> [webkit] [--consumer <package dir>]
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {chromium, webkit} from 'playwright';
import {build} from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const consumerIndex = args.indexOf('--consumer');
const consumer = path.resolve(consumerIndex < 0 ? root : args[consumerIndex + 1]);
const out = path.resolve(args[0]);
const useWebkit = args.includes('webkit');
const assets = path.join(consumer, 'assets');
fs.mkdirSync(out, {recursive: true});

const COUNT = 5;
const snake = fs.readFileSync(path.join(assets, 'example/snake.js'), 'utf8');
// The delivered Snake game, changed to start playing at once and restart instead of ending.
const animated = snake
  .replace("score=0;elapsed=0;phase='ready';feed();", "score=0;elapsed=0;phase='playing';feed();")
  .replace("phase='over';return;", 'reset();return;');
if (animated === snake) throw new Error('Snake source changed; update this test');

const host = `
import {mountAegis} from ${JSON.stringify(path.join(consumer, 'dist/index.js'))};
const read = async (url, max) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error('asset_read_failed');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > max) throw new Error('asset_too_large');
  return bytes;
};
const hex = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(n => n.toString(16).padStart(2, '0')).join('');
const artifact = await (await fetch('/assets/example/snake-artifact.json')).json();
const state = await (await fetch('/assets/example/snake-state.json')).json();
const params = new URLSearchParams(location.search);
const readDelay = Number(params.get('readDelay') ?? 0), assetDelay = Number(params.get('assetDelay') ?? 0);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const source = await read(params.has('static') ? '/assets/example/snake.js' : '/animated.js', 1 << 20);
artifact.source.size_bytes = source.length;
artifact.source.sha256 = await hex(source);
const statuses = globalThis.statuses = [];
const count = Number(new URLSearchParams(location.search).get('n') ?? ${COUNT});
for (let i = 0; i < count; i++) {
  const row = document.createElement('section');
  row.innerHTML = '<p class="bubble">Assistant message ' + (i + 1) + '</p><div class="widget" id="widget-' + i + '"></div>';
  document.getElementById('list').append(row);
  statuses.push([]);
  mountAegis(row.querySelector('.widget'), {
    artifact,
    policy: {enabled: true, runtimes: [artifact.runtime], surfaceActions: [], registeredActions: [], clientEffects: [], fallbackText: 'Unavailable.'},
    readSource: async () => { await wait(readDelay); return source.slice(); },
    readRuntimeAsset: async (_pin, key, {maxBytes}) => { await wait(assetDelay); return read('/assets/' + key, maxBytes); },
    stateBinding: {getSnapshot: () => state, subscribe: () => () => {}, commitOutput: () => { throw new Error('output_not_declared'); }},
    actions: {},
    environment: {theme: 'dark', locale: 'en', reducedMotion: false},
    onStatus: value => statuses[i].push(value),
  });
}
`;
const bundle = (await build({stdin: {contents: host, resolveDir: consumer, sourcefile: 'chat-list-host.mjs'},
  bundle: true, platform: 'browser', format: 'esm', target: 'es2022', write: false})).outputFiles[0].contents;
const bootstrapHash = createHash('sha256').update(fs.readFileSync(path.join(assets, 'bootstrap.js'))).digest('base64');
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Chat list</title><style>
body{margin:0;background:#111;color:#eee;font:15px system-ui}#list{max-width:720px;margin:0 auto;padding:24px 16px}
section{margin:0 0 32px}.bubble{background:#222;border-radius:12px;padding:12px 16px;margin:0 0 12px}
.widget{height:460px;border:1px solid #333;border-radius:12px;overflow:hidden}
</style></head><body><main id="list"></main><script type="module" src="/host.js"></script></body></html>`;
const server = http.createServer((request, response) => {
  const key = new URL(request.url, 'http://local').pathname;
  const file = key.startsWith('/assets/') ? path.join(assets, path.normalize(key.slice(8))) : null;
  const body = key === '/' ? page : key === '/host.js' ? bundle : key === '/animated.js' ? animated
    : file && file.startsWith(assets + path.sep) && fs.existsSync(file) ? fs.readFileSync(file) : null;
  // Same CSP shape as the package's inline acceptance server.
  response.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'self' 'sha256-${bootstrapHash}' blob: 'wasm-unsafe-eval'; worker-src blob:; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'self'; base-uri 'none'; object-src 'none'`);
  response.setHeader('Content-Type', key.endsWith('.js') ? 'text/javascript' : key.endsWith('.json') ? 'application/json' : 'text/html');
  response.setHeader('Cache-Control', 'no-store');
  response.statusCode = body ? 200 : 404;
  response.end(body ?? 'Not found');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

// Playwright's own Chromium unless LP_TEST_CHROME names another browser (never the user's Chrome by default).
const chrome = process.env.LP_TEST_CHROME;
const browser = useWebkit ? await webkit.launch({headless: true})
  : await chromium.launch({headless: true, ...(chrome ? {executablePath: chrome} : {})});
const tab = await (await browser.newContext({viewport: {width: 1280, height: 900}})).newPage();
const errors = [];
tab.on('pageerror', error => errors.push(String(error)));
const last = () => tab.evaluate(() => statuses.map(list => list.at(-1)?.status ?? 'none'));
const result = {browser: `${useWebkit ? 'webkit' : 'chrome'} ${browser.version()}`, consumer, checks: []};
const CHECKS = 6;
const check = (name, pass, detail) => result.checks.push({name, pass, detail});
try {
  // One program alone on the page, animating from its first frame.
  const single = await browser.newPage({viewport: {width: 1280, height: 900}});
  single.on('pageerror', error => errors.push(String(error)));
  await single.goto(`http://127.0.0.1:${server.address().port}/?n=1`);
  // Read the touch rule once the display has styled the page, before the first-frame outcome.
  const touchAction = await single.frameLocator('iframe').locator('canvas').evaluate(() => getComputedStyle(document.documentElement).touchAction, undefined, {timeout: 11500}).catch(String);
  check('repeated taps cannot zoom the program page', touchAction === 'manipulation', {touchAction});
  const singleReady = await single.waitForFunction(() => globalThis.statuses?.[0]?.at(-1)?.status === 'ready', undefined, {timeout: 11500})
    .then(() => true, () => false);
  check('a single program animating from its first frame is ready', singleReady,
    {statuses: await single.evaluate(() => globalThis.statuses?.[0]?.map(value => value.status + (value.code ? ':' + value.code : '')))});
  await single.close();
  // One static program on screen whose source takes 6 s and each runtime file 1.2 s to read:
  // each read stays within its own 10 s deadline, and the whole load takes longer than 10 s.
  const slow = await browser.newPage({viewport: {width: 1280, height: 900}});
  slow.on('pageerror', error => errors.push(String(error)));
  await slow.goto(`http://127.0.0.1:${server.address().port}/?n=1&static&readDelay=6000&assetDelay=1200`);
  const slowReady = await slow.waitForFunction(() => ['ready', 'failed'].includes(globalThis.statuses?.[0]?.at(-1)?.status), undefined, {timeout: 25000})
    .then(() => slow.evaluate(() => globalThis.statuses[0].at(-1).status === 'ready'), () => false);
  check('a slow load on screen does not use up the first-frame budget', slowReady,
    {statuses: await slow.evaluate(() => globalThis.statuses?.[0]?.map(value => value.status + (value.code ? ':' + value.code : '')))});
  await slow.close();
  await tab.goto(`http://127.0.0.1:${server.address().port}/`);
  await tab.waitForFunction(count => globalThis.statuses?.length === count, COUNT);
  const visible = await tab.evaluate(count => [...Array(count).keys()].map(i =>
    document.getElementById('widget-' + i).getBoundingClientRect().top < innerHeight), COUNT);
  // Longer than the 10 s first-frame budget.
  await tab.waitForTimeout(11500);
  const before = await last();
  check('animated programs on the first screen are ready', visible.every((shown, i) => !shown || before[i] === 'ready'), {visible, before});
  // Some engines still paint an iframe outside the viewport, so ready is allowed as well.
  check('programs below the first screen have not failed', visible.every((shown, i) => shown || ['loading', 'ready'].includes(before[i])), {visible, before});
  for (let i = 0; i < COUNT; i++) {
    await tab.locator('#widget-' + i).scrollIntoViewIfNeeded();
    await tab.waitForFunction(index => statuses[index].at(-1)?.status !== 'loading', i, {timeout: 8000}).catch(() => {});
  }
  const after = await last();
  check('every program is ready after scrolling to it', after.every(status => status === 'ready'), {after});
  await tab.screenshot({path: path.join(out, `${useWebkit ? 'webkit' : 'chrome'}-chat-list.png`)});
  result.statuses = await tab.evaluate(() => statuses);
} catch (error) {
  result.error = String(error);
} finally {
  result.errors = errors;
  result.passed = !result.error && !errors.length && result.checks.length === CHECKS && result.checks.every(item => item.pass);
  await browser.close();
  server.close();
  fs.writeFileSync(path.join(out, `${useWebkit ? 'webkit' : 'chrome'}-chat-list.json`), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({browser: result.browser, passed: result.passed, checks: result.checks.map(item => [item.name, item.pass]), error: result.error}, null, 2));
  if (!result.passed) process.exitCode = 1;
}
