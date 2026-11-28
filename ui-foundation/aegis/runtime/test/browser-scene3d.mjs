// Browser checks for the 3D scene module of aegis-quickjs-ui: the branches a unit test cannot
// reach because they need WebGL, a real frame and the Host's module read.
//   corepack pnpm run build
//   node test/browser-scene3d.mjs <new evidence directory>
// It exports the run page with scripts/serve-ui.mjs --static-out, serves an intact copy, a copy
// whose scene3d.js has one byte changed and a copy without scene3d.js, and mounts programs
// through the real mountAegis. Chrome is used when installed, Playwright's Chromium otherwise.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] ?? 'build/aegis-scene3d');
if (fs.existsSync(out)) throw new Error(`Use a new evidence directory: ${out}`);
fs.mkdirSync(out, { recursive: true });

// ---- Three copies of the run page and runtime ------------------------------------------
const site = path.join(out, 'site');
// 2.2.0 is the runtime built from src/; it runs the older programs too.
execFileSync(process.execPath, [path.join(root, 'scripts/serve-ui.mjs'), '--static-out', path.join(site, 'intact'), '--runtime-version', '2.2.0'], { cwd: root });
fs.cpSync(path.join(site, 'intact'), path.join(site, 'altered'), { recursive: true });
fs.cpSync(path.join(site, 'intact'), path.join(site, 'missing'), { recursive: true });
const altered = path.join(site, 'altered/runtime/scene3d.js'), bytes = fs.readFileSync(altered);
bytes[bytes.length - 2] ^= 1; // same length, different SHA-256
fs.writeFileSync(altered, bytes);
fs.rmSync(path.join(site, 'missing/runtime/scene3d.js'));

const mount = body => `${body}\n;globalThis.__lpMount(typeof App === "undefined" ? undefined : App);\n`;
const programs = {
  'orbits.js': fs.readFileSync(path.join(root, 'assets/aegis-quickjs-ui/2.2.0/example/orbits.js'), 'utf8'),
  // Points at the origin under a sky with bloom: the case where an undefined GLSL operation
  // (pow of a negative number) once made every point NaN and the scene came out black.
  'cinematic.js': mount(`function App() {
  return React.createElement(Scene3D, { height: 320, sky: { top: '#000010', horizon: '#201040' }, bloom: 0.8, camera: { position: [0, 30, 40], target: [0, 0, 0] } },
    React.createElement(Points3D, { count: 65536, layout: 'spiral' }));
}`),
  // The scene goes away after 3 s, so its module disposes it.
  'unmount.js': mount(`function App() {
  const [shown, setShown] = useState(true);
  useEffect(() => { const timer = setTimeout(() => setShown(false), 3000); return () => clearTimeout(timer); }, []);
  return React.createElement('div', null, shown ? React.createElement(Scene3D, { height: 200 }, React.createElement(Sphere, {})) : React.createElement('p', null, 'gone'));
}`),
  // 520 boxes that each listen for a click; the scene draws the first 500.
  'many.js': mount(`function App() {
  const boxes = Array.from({ length: 520 }, (_, index) => React.createElement(Box, { key: index, size: 0.25, position: [(index % 26) * 0.4 - 5, Math.floor(index / 26) * 0.4 - 4, 0], onClick: () => lp.report('box', { index }) }));
  return React.createElement(Scene3D, { height: 360, orbit: false, camera: { position: [0, 0, 16], target: [0, 0, 0] } }, boxes);
}`),
  // A sun that changes colour and strength every 150 ms under `shadows`, which end at step 30.
  'sun.js': mount(`function App() {
  const [step, setStep] = useState(0);
  useEffect(() => { const timer = setInterval(() => setStep(value => value + 1), 150); return () => clearInterval(timer); }, []);
  return React.createElement('div', null, React.createElement('p', null, String(step)),
    React.createElement(Scene3D, { height: 240, orbit: false, shadows: step < 30, camera: { position: [4, 5, 6], target: [0, 0, 0] } },
      React.createElement(DirectionalLight, { intensity: 1.5 + (step % 4) * 0.3, color: step % 2 ? '#fff1d6' : '#ffffff', position: [-4, 8, 4] }),
      React.createElement(Plane, { size: [12, 12], rotation: [-Math.PI / 2, 0, 0], color: '#88aa66' }),
      React.createElement(Box, { position: [0, 0.5, 0], color: '#cc5544' })));
}`),
  // Everything that moves by itself: clouds, stars, waves and birds, which unfold after 1 s.
  'ambient.js': mount(`function App() {
  const [state, setState] = useState('shards');
  useEffect(() => { const timer = setTimeout(() => setState('fly'), 1000); return () => clearTimeout(timer); }, []);
  return React.createElement('div', null, React.createElement('p', null, state),
    React.createElement(Scene3D, { height: 240, orbit: false, sky: { top: '#0f55d0', horizon: '#a8d6ff', clouds: 0.9, stars: 0.5 }, camera: { position: [4, 3, 6], target: [0, 0, 0] } },
      React.createElement(Ocean3D, { wind: 4 }),
      React.createElement(Flock3D, { count: 9, state, from: [0, 3, -4], center: [0, 4, -8] }),
      React.createElement(Box, {})));
}`),
  // What moves by itself, and a box behind the camera that changes every 300 ms: a change the
  // picture does not show, so the frames it causes are told apart only by what moved meanwhile.
  'drift.js': mount(`function App() {
  const [step, setStep] = useState(0);
  useEffect(() => { const timer = setInterval(() => setStep(value => value + 1), 300); return () => clearInterval(timer); }, []);
  return React.createElement(Scene3D, { height: 240, orbit: false, tone: 'neutral', sky: { top: '#02030c', horizon: '#1a2450', stars: 0.8, clouds: 0.6 }, camera: { position: [0, 3, 12], target: [0, 1, 0] } },
    React.createElement(Ocean3D, { wind: 4 }),
    React.createElement(Flock3D, { count: 12, state: 'fly', center: [0, 5, -4], spread: [5, 1.5, 2], birdSize: 3 }),
    React.createElement(Points3D, { count: 4000, layout: 'sphere', extent: 3, motion: 'spin', speed: 1.5 }),
    React.createElement(Box, { position: [0, 3, 40], color: step % 2 ? '#aa3344' : '#3344aa' }));
}`),
  // Flat ground seen from 10 units away, which says where it was clicked.
  'ground.js': mount(`function App() {
  const [point, setPoint] = useState(null);
  return React.createElement('div', null, React.createElement('p', null, point ? point.map(value => value.toFixed(3)).join(' ') : 'none'),
    React.createElement(Scene3D, { height: 320, orbit: false, camera: { position: [0, 8, 6], target: [0, 0, 0] } },
      React.createElement(Plane, { size: [40, 40], rotation: [-Math.PI / 2, 0, 0], onClick: event => setPoint(event.point) })));
}`),
  // Every part of the drawn look at once.
  'drawn.js': mount(`function App() {
  return React.createElement(Scene3D, { height: 320, orbit: false, tone: 'neutral', shadows: true, dof: 0.5, ink: 0.6, inkColor: '#22304a', fog: { color: '#a8d6ff', near: 10, far: 60 },
      sky: { top: '#0f55d0', horizon: '#a8d6ff', sun: 0.5, clouds: 0.9 }, camera: { position: [4, 3, 7], target: [0, 0.5, 0] } },
    React.createElement(HemisphereLight, { color: '#fff7e8', groundColor: '#7f98e0', intensity: 1.5 }),
    React.createElement(DirectionalLight, { color: '#ffe9c2', intensity: 2.2, position: [-6, 10, 6] }),
    React.createElement(Plane, { size: [30, 30], rotation: [-Math.PI / 2, 0, 0], color: '#78c24c', material: 'toon', brush: 0.8, brushSize: 3 }),
    React.createElement(Sphere, { radius: 0.8, position: [0, 0.8, 0], color: '#e0563f', material: 'toon', outline: 0.04, outlineColor: '#3a1410' }));
}`),
};
for (const copy of ['intact', 'altered', 'missing']) for (const [name, source] of Object.entries(programs)) fs.writeFileSync(path.join(site, copy, 'programs', name), source);

const server = http.createServer((request, response) => {
  const file = path.join(site, decodeURIComponent(new URL(request.url, 'http://local').pathname));
  if (!file.startsWith(site + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { response.statusCode = 404; response.end('Not found'); return; }
  response.setHeader('Content-Type', file.endsWith('.html') ? 'text/html; charset=utf-8' : file.endsWith('.json') ? 'application/json' : 'text/javascript; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(fs.readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

// ---- Browser helpers --------------------------------------------------------------------
// Playwright's own Chromium unless LP_TEST_CHROME names another browser (never the user's Chrome by default).
const chrome = process.env.LP_TEST_CHROME;
const launch = args => chromium.launch({ headless: true, ...(chrome ? { executablePath: chrome } : {}), args });
const withWebgl = await launch(['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader']);
const withoutWebgl = await launch(['--disable-webgl', '--disable-3d-apis']);
const result = { browser: withWebgl.version(), checks: [], valid: false };

async function open(browser, copy, program, options = {}) {
  const page = await browser.newPage({ viewport: { width: 520, height: 900 }, ...options });
  const errors = [], logged = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => { if (message.type() === 'error') logged.push(message.text()); });
  await page.goto(`${base}/${copy}/run.html?program=programs/${program}&width=480`);
  await page.waitForFunction(() => globalThis.__lpRun?.status === 'ready', null, { timeout: 15_000 });
  let frame = null;
  for (const until = Date.now() + 10_000; !frame && Date.now() < until; await page.waitForTimeout(100)) {
    for (const candidate of page.frames()) {
      if (candidate === page.mainFrame()) continue;
      try { if (await candidate.evaluate(() => typeof __lpInspect === 'function')) frame = candidate; } catch (_) { /* not ready */ }
    }
  }
  assert.ok(frame, 'the program frame is found');
  return { page, frame, errors, logged };
}
const said = frame => frame.evaluate(() => document.querySelector('p').textContent);
// A WebGL canvas cannot be read back after it is shown, so measure a screenshot of it.
async function brightness(page, frame) {
  const png = (await frame.locator('canvas.lp-scene-canvas').first().screenshot()).toString('base64');
  return page.evaluate(async data => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const copy = document.createElement('canvas'), context = copy.getContext('2d');
    copy.width = 64; copy.height = 40;
    context.drawImage(image, 0, 0, 64, 40);
    const pixels = context.getImageData(0, 0, 64, 40).data;
    let sum = 0;
    for (let index = 0; index < pixels.length; index += 4) sum += pixels[index] + pixels[index + 1] + pixels[index + 2];
    return sum / (pixels.length / 4) / 3;
  }, png);
}
/** How many pixels of two PNG pictures of one size differ by more than 4 of 255 in a channel. */
const differing = (page, first, second) => page.evaluate(async pictures => {
  const [one, two] = await Promise.all(pictures.map(async data => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const copy = document.createElement('canvas'), context = copy.getContext('2d');
    copy.width = image.width; copy.height = image.height;
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, image.width, image.height).data;
  }));
  if (one.length !== two.length) return one.length;
  let count = 0;
  for (let index = 0; index < one.length; index += 4) if (Math.abs(one[index] - two[index]) > 4 || Math.abs(one[index + 1] - two[index + 1]) > 4 || Math.abs(one[index + 2] - two[index + 2]) > 4) count++;
  return count;
}, [first, second]);
/** Counts the frame's calls to the named WebGL methods from now on, in `globalThis.__gl`. */
const countGl = (frame, names) => frame.evaluate(list => {
  const count = globalThis.__gl = {}, gl = WebGL2RenderingContext.prototype;
  for (const [name, key] of list) { count[key] ??= 0; const original = gl[name]; gl[name] = function (...args) { count[key]++; return original.apply(this, args); }; }
}, names);
const DRAWS = ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced'].map(name => [name, 'draws']);
const drawsIn = (frame, ms) => frame.evaluate(async time => { const from = globalThis.__gl.draws; await new Promise(resolve => setTimeout(resolve, time)); return globalThis.__gl.draws - from; }, ms);
const sceneState = frame => frame.evaluate(() => ({
  canvases: document.querySelectorAll('canvas.lp-scene-canvas').length,
  notes: [...document.querySelectorAll('.lp-scene-note')].map(note => note.textContent),
  sliders: document.querySelectorAll('input[type=range]').length,
}));
async function until(read, accept, ms = 10_000) {
  let value;
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 100))) { value = await read(); if (accept(value)) return value; }
  return value;
}
async function check(name, run) {
  const started = Date.now();
  try { const detail = await run(); result.checks.push({ name, pass: true, ms: Date.now() - started, detail }); }
  catch (error) { result.checks.push({ name, pass: false, ms: Date.now() - started, error: String(error?.stack ?? error) }); }
}
const shot = (page, name) => page.screenshot({ path: path.join(out, `${name}.png`), fullPage: true });

// ---- Checks -----------------------------------------------------------------------------
try {
  await check('an intact module draws the scene and reports no module failure', async () => {
    const { page, frame, errors } = await open(withWebgl, 'intact', 'orbits.js');
    const state = await until(() => sceneState(frame), value => value.canvases === 1);
    assert.deepEqual({ canvases: state.canvases, notes: state.notes }, { canvases: 1, notes: [] });
    assert.deepEqual(await page.evaluate(() => globalThis.__lpRun.moduleFailures), []);
    assert.deepEqual(errors, []);
    await shot(page, 'intact');
    await page.close();
    return state;
  });

  await check('a lost context shows the note, and a restored one removes it', async () => {
    const { page, frame } = await open(withWebgl, 'intact', 'orbits.js');
    await until(() => sceneState(frame), value => value.canvases === 1);
    const detail = await frame.evaluate(async () => {
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const canvas = document.querySelector('canvas.lp-scene-canvas');
      const extension = canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
      const notes = () => [...document.querySelectorAll('.lp-scene-note')].map(note => note.textContent);
      extension.loseContext();
      await wait(500);
      const afterLoss = notes();
      extension.restoreContext();
      await wait(1500);
      return { afterLoss, afterRestore: notes(), lost: canvas.getContext('webgl2').isContextLost() };
    });
    assert.equal(detail.afterLoss.length, 1);
    assert.deepEqual(detail.afterRestore, []);
    assert.equal(detail.lost, false);
    await shot(page, 'restored');
    await page.close();
    return detail;
  });

  await check('a disposed scene gives its context back and does not ask for it again', async () => {
    const { page, frame, errors } = await open(withWebgl, 'intact', 'unmount.js');
    await until(() => sceneState(frame), value => value.canvases === 1);
    await frame.evaluate(() => {
      const canvas = document.querySelector('canvas.lp-scene-canvas');
      globalThis.__disposed = { canvas, lost: [] };
      // Added after the module's own listener, so it sees whether the module asked to restore.
      canvas.addEventListener('webglcontextlost', event => globalThis.__disposed.lost.push(event.defaultPrevented));
    });
    await until(() => frame.evaluate(() => !globalThis.__disposed.canvas.isConnected), Boolean);
    await page.waitForTimeout(1500);
    const detail = await frame.evaluate(() => ({
      connected: globalThis.__disposed.canvas.isConnected,
      lostEvents: globalThis.__disposed.lost,
      contextLost: globalThis.__disposed.canvas.getContext('webgl2')?.isContextLost() ?? null,
      notes: document.querySelectorAll('.lp-scene-note').length,
      gone: document.body.textContent.includes('gone'),
    }));
    assert.deepEqual(detail, { connected: false, lostEvents: [false], contextLost: true, notes: 0, gone: true });
    assert.deepEqual(errors, []);
    await page.close();
    return detail;
  });

  await check('objects the scene does not draw are not offered to tools', async () => {
    const { page, frame } = await open(withWebgl, 'intact', 'many.js');
    await until(() => sceneState(frame), value => value.canvases === 1);
    const listed = await until(() => frame.evaluate(() => __lpInspect().filter(entry => entry.kind === 'object3d')), value => value.length > 0 && value.every(entry => entry.rect.width < 100));
    const canvas = await frame.evaluate(() => { const box = document.querySelector('canvas.lp-scene-canvas').getBoundingClientRect(); return { width: box.width }; });
    assert.equal(listed.length, 500);
    assert.ok(listed.every(entry => entry.rect.width > 0 && entry.rect.width < canvas.width / 4), 'every listed object has its own small box');
    await shot(page, 'many');
    await page.close();
    return { listed: listed.length, canvasWidth: canvas.width };
  });

  for (const [copy, code] of [['altered', 'asset_hash_mismatch'], ['missing', 'asset_read_failed']]) {
    await check(`${copy === 'altered' ? 'an' : 'a'} ${copy} module shows the note, keeps the program running and tells the Host ${code}`, async () => {
      const { page, frame } = await open(withWebgl, copy, 'orbits.js');
      const state = await until(() => sceneState(frame), value => value.notes.length === 1);
      const host = await until(() => page.evaluate(() => ({ status: globalThis.__lpRun.status, moduleFailures: globalThis.__lpRun.moduleFailures })), value => value.moduleFailures.length > 0);
      assert.deepEqual(state, { canvases: 0, notes: [state.notes[0]], sliders: 2 });
      assert.deepEqual(host, { status: 'ready', moduleFailures: [{ module: 'scene3d.js', code }] });
      await shot(page, copy);
      await page.close();
      return { state, host };
    });
  }

  await check('without WebGL the scene shows the note, the program keeps running, and no module failure is reported', async () => {
    const { page, frame } = await open(withoutWebgl, 'intact', 'orbits.js');
    const state = await until(() => sceneState(frame), value => value.notes.length === 1);
    assert.deepEqual({ canvases: state.canvases, notes: state.notes.length, sliders: state.sliders }, { canvases: 0, notes: 1, sliders: 2 });
    assert.deepEqual(await page.evaluate(() => globalThis.__lpRun.moduleFailures), []);
    await shot(page, 'no-webgl');
    await page.close();
    return state;
  });
  await check('a cinematic scene draws points placed at the origin', async () => {
    const { page, frame, errors } = await open(withWebgl, 'intact', 'cinematic.js');
    await until(() => sceneState(frame), value => value.canvases === 1);
    const mean = await until(() => brightness(page, frame), value => value > 6, 8000);
    assert.ok(mean > 6, `the galaxy is drawn (mean brightness ${mean.toFixed(1)}; a black scene is about 2)`);
    assert.deepEqual(errors, []);
    await shot(page, 'cinematic');
    await page.close();
    return { mean };
  });

  await check('a light that changes colour and strength keeps its shadow map, and gives it back when shadows end', async () => {
    const { page, frame, errors } = await open(withWebgl, 'intact', 'sun.js');
    await until(() => sceneState(frame), value => value.canvases === 1);
    const step = async () => Number(await said(frame));
    // Two steps on, the first frames are drawn and the shadow map exists: count from there.
    const from = await step();
    await until(step, value => value >= from + 2);
    await countGl(frame, [['createFramebuffer', 'made'], ['deleteFramebuffer', 'freed']]);
    await until(step, value => value >= from + 10);
    const lit = await frame.evaluate(() => ({ ...globalThis.__gl }));
    assert.ok(await step() < 28, 'the shadows are still on when the count is read');
    const after = await until(() => frame.evaluate(() => ({ step: Number(document.querySelector('p').textContent), ...globalThis.__gl })), value => value.step >= 33);
    assert.deepEqual(lit, { made: 0, freed: 0 }, 'eight changes of the light allocate nothing');
    assert.deepEqual({ made: after.made, freed: after.freed }, { made: 0, freed: 1 }, 'the shadow map is freed once the scene has no shadows');
    assert.deepEqual(errors, []);
    await page.close();
    return { lit, after };
  });

  await check('with reduced motion a change still plays, and ambient motion alone draws no frames', async () => {
    const still = await open(withWebgl, 'intact', 'ambient.js', { reducedMotion: 'reduce' });
    assert.equal(await still.frame.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), true, 'the program frame sees the setting');
    await until(() => sceneState(still.frame), value => value.canvases === 1);
    await countGl(still.frame, DRAWS);
    await until(() => said(still.frame), value => value === 'fly');
    const unfolding = await drawsIn(still.frame, 600);
    const settled = await until(() => drawsIn(still.frame, 1000), value => value === 0, 12_000);
    await shot(still.page, 'reduced-motion');
    const moving = await open(withWebgl, 'intact', 'ambient.js');
    await until(() => sceneState(moving.frame), value => value.canvases === 1);
    await countGl(moving.frame, DRAWS);
    await until(() => said(moving.frame), value => value === 'fly');
    await moving.page.waitForTimeout(5000);
    const ambient = await drawsIn(moving.frame, 1000);
    assert.ok(unfolding > 0, 'the birds unfold under reduced motion');
    assert.equal(settled, 0, 'a settled scene draws nothing under reduced motion');
    assert.ok(ambient > 0, 'the same scene keeps moving without the setting');
    assert.deepEqual([...still.errors, ...moving.errors], []);
    await still.page.close();
    await moving.page.close();
    return { unfolding, settled, ambient };
  });

  await check('with reduced motion the picture holds its place from one change to the next', async () => {
    // Two pictures 700 ms apart, and the draw calls between them.
    const pair = async ({ page, frame }) => {
      const canvas = frame.locator('canvas.lp-scene-canvas').first(), draws = () => frame.evaluate(() => globalThis.__gl.draws);
      const from = await draws(), first = (await canvas.screenshot()).toString('base64');
      await page.waitForTimeout(700);
      const second = (await canvas.screenshot()).toString('base64');
      return { draws: (await draws()) - from, differing: await differing(page, first, second) };
    };
    const still = await open(withWebgl, 'intact', 'drift.js', { reducedMotion: 'reduce' });
    await until(() => sceneState(still.frame), value => value.canvases === 1);
    await countGl(still.frame, DRAWS);
    const tries = [];
    const held = await until(async () => { tries.push(await pair(still)); return tries.at(-1); }, value => value.draws > 0 && value.differing === 0, 12_000);
    await shot(still.page, 'reduced-motion-held');
    const moving = await open(withWebgl, 'intact', 'drift.js');
    await until(() => sceneState(moving.frame), value => value.canvases === 1);
    await countGl(moving.frame, DRAWS);
    await moving.page.waitForTimeout(1500);
    const moved = await pair(moving);
    assert.ok(held.draws > 0, 'the unseen change draws frames between the two pictures');
    assert.equal(held.differing, 0, 'waves, birds, points and sky are where they were');
    assert.ok(moved.differing > 0, 'the same scene moves without the setting');
    assert.deepEqual([...still.errors, ...moving.errors], []);
    await still.page.close();
    await moving.page.close();
    return { held, moved, tries };
  });

  await check('a click on a mesh tells the program where in the scene it landed', async () => {
    const { page, frame, errors } = await open(withWebgl, 'intact', 'ground.js');
    await until(() => sceneState(frame), value => value.canvases === 1);
    const canvas = frame.locator('canvas.lp-scene-canvas').first(), box = await canvas.boundingBox();
    const clicked = async (x, y) => {
      await canvas.click({ position: { x, y } });
      const text = await until(() => said(frame), value => value !== 'none');
      return text.split(' ').map(Number);
    };
    // The camera looks at the origin from 10 away with a 50 degree view: the centre of the picture
    // is the origin, and halfway to the right edge is tan(25 degrees) * aspect * 10 / 2 along x.
    const centre = await clicked(box.width / 2, box.height / 2);
    const right = await until(() => clicked(box.width * 0.75, box.height / 2), value => Math.abs(value[0]) > 0.5);
    const expected = Math.tan((25 * Math.PI) / 180) * (box.width / box.height) * 5;
    const near = (point, to) => point.length === 3 && point.every((value, index) => Math.abs(value - to[index]) < 0.06);
    assert.ok(near(centre, [0, 0, 0]), `the centre is the origin (${centre})`);
    assert.ok(near(right, [expected, 0, 0]), `halfway right is x = ${expected.toFixed(3)} (${right})`);
    assert.deepEqual(errors, []);
    await page.close();
    return { centre, right, expected };
  });

  await check('a scene with every part of the drawn look draws a picture and logs no error', async () => {
    const { page, frame, errors, logged } = await open(withWebgl, 'intact', 'drawn.js');
    await until(() => sceneState(frame), value => value.canvases === 1);
    const mean = await until(() => brightness(page, frame), value => value > 60, 8000);
    assert.ok(mean > 60, `a daylight picture is drawn (mean brightness ${mean.toFixed(1)}; a black scene is about 2)`);
    // Each prop reaches the display as the attribute the scene reads.
    const attributes = await frame.evaluate(() => {
      const read = node => Object.fromEntries(node.getAttributeNames().map(name => [name, node.getAttribute(name)]));
      return { scene: read(document.querySelector('lp-scene3d')), ball: read(document.querySelector('lp-mesh[outline]')), ground: read(document.querySelector('lp-mesh[brush]')) };
    });
    const wanted = {
      scene: { tone: 'neutral', shadows: '', dof: 0.5, ink: 0.6, 'ink-color': '#22304a', 'fog-color': '#a8d6ff', 'fog-near': 10, 'fog-far': 60, 'sky-top': '#0f55d0', 'sky-horizon': '#a8d6ff', sun: 0.5, clouds: 0.9 },
      ball: { material: 'toon', outline: 0.04, 'outline-color': '#3a1410' },
      ground: { material: 'toon', brush: 0.8, 'brush-size': 3 },
    };
    for (const [node, list] of Object.entries(wanted)) {
      const seen = Object.fromEntries(Object.entries(list).map(([name, value]) => [name, typeof value === 'number' ? Number(attributes[node][name] ?? NaN) : attributes[node][name]]));
      assert.deepEqual(seen, list, `${node}: ${JSON.stringify(attributes[node])}`);
    }
    assert.deepEqual(logged.filter(text => /three|webgl|shader|program/i.test(text)), []);
    assert.deepEqual(errors, []);
    await shot(page, 'drawn');
    await page.close();
    return { mean, attributes };
  });
} finally {
  await withWebgl.close();
  await withoutWebgl.close();
  server.close();
}

result.valid = result.checks.length === 13 && result.checks.every(entry => entry.pass);
fs.writeFileSync(path.join(out, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
for (const entry of result.checks) console.log(`${entry.pass ? 'pass' : 'FAIL'}  ${entry.name}${entry.pass ? '' : `\n${entry.error}`}`);
console.log(`${result.checks.filter(entry => entry.pass).length}/${result.checks.length} checks passed; evidence in ${out}`);
process.exit(result.valid ? 0 : 1);
