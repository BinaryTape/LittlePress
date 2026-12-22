// Browser checks for the 3D scene module of aegis-quickjs-ui: the branches a unit test cannot
// reach because they need WebGL, a real frame and the Host's module read.
//   corepack pnpm run build
//   node test/browser-scene3d.mjs <new evidence directory> [pattern]
// With a pattern, only the checks whose names match it run.
// A check waits for what it needs (a text the program shows, a frame the scene draws) and never
// for a length of time, so a slow machine makes it slower, not wrong. Its programs change when the
// check presses a button, not by the clock. Only `quiet` watches the clock: saying that nothing
// is drawn takes a while of looking.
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
const only = process.argv[3] ? new RegExp(process.argv[3]) : null;
if (fs.existsSync(out)) throw new Error(`Use a new evidence directory: ${out}`);
fs.mkdirSync(out, { recursive: true });

// ---- Three copies of the run page and runtime ------------------------------------------
const site = path.join(out, 'site');
// 2.3.0 is the runtime built from src/; it runs the older programs too.
execFileSync(process.execPath, [path.join(root, 'scripts/serve-ui.mjs'), '--static-out', path.join(site, 'intact'), '--runtime-version', '2.3.0'], { cwd: root });
fs.cpSync(path.join(site, 'intact'), path.join(site, 'altered'), { recursive: true });
fs.cpSync(path.join(site, 'intact'), path.join(site, 'missing'), { recursive: true });
const altered = path.join(site, 'altered/runtime/scene3d.js'), bytes = fs.readFileSync(altered);
bytes[bytes.length - 2] ^= 1; // same length, different SHA-256
fs.writeFileSync(altered, bytes);
fs.rmSync(path.join(site, 'missing/runtime/scene3d.js'));

const mount = body => `${body}\n;globalThis.__lpMount(typeof App === "undefined" ? undefined : App);\n`;
const edgesScene = (edges, shape) => mount(`function App() {
  return React.createElement(Scene3D, { height: 240, orbit: false, background: '#000000', edges: ${edges}, camera: { position: [2.5, 2, 4], target: [0, 0.3, 0] } }, ${shape});
}`);
const programs = {
  'orbits.js': fs.readFileSync(path.join(root, 'assets/aegis-quickjs-ui/2.3.0/example/orbits.js'), 'utf8'),
  // Points at the origin under a sky with bloom: the case where an undefined GLSL operation
  // (pow of a negative number) once made every point NaN and the scene came out black.
  'cinematic.js': mount(`function App() {
  return React.createElement(Scene3D, { height: 320, sky: { top: '#000010', horizon: '#201040' }, bloom: 0.8, camera: { position: [0, 30, 40], target: [0, 0, 0] } },
    React.createElement(Points3D, { count: 65536, layout: 'spiral' }));
}`),
  // "remove" takes the scene away, so its module disposes it.
  'unmount.js': mount(`function App() {
  const [shown, setShown] = useState(true);
  return React.createElement('div', null, React.createElement(Button, { onClick: () => setShown(false) }, 'remove'),
    shown ? React.createElement(Scene3D, { height: 200 }, React.createElement(Sphere, {})) : React.createElement('p', null, 'gone'));
}`),
  // 520 boxes that each listen for a click; the scene draws the first 500.
  'many.js': mount(`function App() {
  const boxes = Array.from({ length: 520 }, (_, index) => React.createElement(Box, { key: index, size: 0.25, position: [(index % 26) * 0.4 - 5, Math.floor(index / 26) * 0.4 - 4, 0], onClick: () => lp.report('box', { index }) }));
  return React.createElement(Scene3D, { height: 360, orbit: false, camera: { position: [0, 0, 16], target: [0, 0, 0] } }, boxes);
}`),
  // A sun that takes a new colour and strength at each "change", under `shadows` that "end" takes away.
  'sun.js': mount(`function App() {
  const [step, setStep] = useState(0);
  const [shadows, setShadows] = useState(true);
  return React.createElement('div', null, React.createElement('p', null, step + (shadows ? '' : ' end')),
    React.createElement(Button, { onClick: () => setStep(value => value + 1) }, 'change'),
    React.createElement(Button, { onClick: () => setShadows(false) }, 'end'),
    React.createElement(Scene3D, { height: 240, orbit: false, shadows, camera: { position: [4, 5, 6], target: [0, 0, 0] } },
      React.createElement(DirectionalLight, { intensity: 1.5 + (step % 4) * 0.3, color: step % 2 ? '#fff1d6' : '#ffffff', position: [-4, 8, 4] }),
      React.createElement(Plane, { size: [12, 12], rotation: [-Math.PI / 2, 0, 0], color: '#88aa66' }),
      React.createElement(Box, { position: [0, 0.5, 0], color: '#cc5544' })));
}`),
  // Everything that moves by itself: clouds, stars, waves and hanging glass, which "fly" unfolds into birds.
  'ambient.js': mount(`function App() {
  const [state, setState] = useState('shards');
  return React.createElement('div', null, React.createElement('p', null, state),
    React.createElement(Button, { onClick: () => setState('fly') }, 'fly'),
    React.createElement(Scene3D, { height: 240, orbit: false, sky: { top: '#0f55d0', horizon: '#a8d6ff', clouds: 0.9, stars: 0.5 }, camera: { position: [4, 3, 6], target: [0, 0, 0] } },
      React.createElement(Ocean3D, { wind: 4 }),
      React.createElement(Flock3D, { count: 9, state, from: [0, 3, -4], center: [0, 4, -8] }),
      React.createElement(Box, {})));
}`),
  // What moves by itself, and a box behind the camera that "change" recolours: a change the
  // picture does not show, so the frames it causes are told apart only by what moved meanwhile.
  'drift.js': mount(`function App() {
  const [step, setStep] = useState(0);
  return React.createElement('div', null, React.createElement('p', null, String(step)),
    React.createElement(Button, { onClick: () => setStep(value => value + 1) }, 'change'),
    React.createElement(Scene3D, { height: 160, orbit: false, quality: 'low', tone: 'neutral', sky: { top: '#02030c', horizon: '#1a2450', stars: 0.8, clouds: 0.6 }, camera: { position: [0, 3, 12], target: [0, 1, 0] } },
      React.createElement(Ocean3D, { wind: 4 }),
      React.createElement(Flock3D, { count: 12, state: 'fly', center: [0, 5, -4], spread: [5, 1.5, 2], birdSize: 3 }),
      React.createElement(Points3D, { count: 60, layout: 'box', extent: [8, 3, 4], pointSize: 2, colors: ['#ff5a4d', '#59d98c', '#5aa8ff', '#ffd24d'], motion: 'spin', speed: 1.5 }),
      React.createElement(Box, { position: [0, 3, 40], color: step % 2 ? '#aa3344' : '#3344aa' })));
}`),
  // Six names on one spot, each a little nearer the camera than the one before, and one name alone.
  // The button turns their depths around.
  'labels.js': mount(`function App() {
  const [back, setBack] = useState(false);
  const names = ['North', 'South', 'East', 'West', 'Up', 'Down'];
  return React.createElement('div', null, React.createElement('button', { onClick: () => setBack(true) }, back ? 'Turned' : 'Turn'),
    React.createElement(Scene3D, { height: 240, orbit: false, camera: { position: [0, 0, 10], target: [0, 0, 0] } },
      React.createElement(Box, {}),
      names.map((text, index) => React.createElement(Label3D, { key: text, text, size: 16, position: [index * 0.05, 0, (back ? 5 - index : index) * 0.5] })),
      React.createElement(Label3D, { text: 'Alone', size: 16, position: [3, -1.5, 0] })));
}`),
  // Black shapes on black, so only the lines `edges` draws can show: a box, two instanced
  // boxes, the same without edges, and a sphere, whose faces meet too gently for a line.
  'edges-box.js': edgesScene(0.8, `React.createElement(Box, { color: '#000000', material: 'basic' })`),
  'edges-instanced.js': edgesScene(0.8, `React.createElement(InstancedMesh3D, { material: 'basic', instances: [[-1, 0, 0, 1, 1, 1, 0, 0, 0], [1, 0.5, 0, 1, 2, 1, 0, 0, 0]] })`),
  'edges-off.js': edgesScene(0, `React.createElement(Box, { color: '#000000', material: 'basic' })`),
  'edges-sphere.js': edgesScene(0.8, `React.createElement(Sphere, { radius: 1.2, color: '#000000', material: 'basic' })`),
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
  // GPU-instanced skyline bars with procedural PMREM reflections and selective HDR emissive highlights.
  // A scene with reflections, to lose and restore its context.
  // The same scene with no reflections: an unlit metal sphere, drawn almost black.
  ...Object.fromEntries([['reflect.js', 'studio'], ['reflect-none.js', 'none']].map(([name, reflections]) => [name, mount(`function App() {
  return React.createElement(Scene3D, { height: 240, orbit: false, reflections: '${reflections}', camera: { position: [3, 2, 4], target: [0, 0, 0] } },
    React.createElement(Sphere, { radius: 1, color: '#9ca3af', metalness: 1, roughness: 0.2 }));
}`)])),
  'instanced.js': mount(`function App() {
  const bars = [];
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) {
    const h = 0.6 + ((Math.abs(x * 3 + z * 5) % 5) * 0.45);
    bars.push([x * 0.9, h / 2, z * 0.9, 0.55, h, 0.55, 0.2, 0.75, 1.0]);
  }
  return React.createElement(Scene3D, { height: 320, orbit: false, background: '#040812', reflections: 'cyber', bloom: 0.6, camera: { position: [5.5, 4.5, 6.5], target: [0, 0.8, 0] } },
    React.createElement(DirectionalLight, { color: '#e0f2fe', intensity: 1.6, position: [6, 10, 6] }),
    React.createElement(InstancedMesh3D, { geometry: 'box', args: [1, 1, 1], instances: bars, metalness: 0.7, roughness: 0.25 }),
    React.createElement(Sphere, { radius: 0.35, position: [0, 2.8, 0], color: '#38bdf8', emissive: '#22d3ee', emissiveIntensity: 2.2, material: 'basic' }));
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
const result = { browser: withWebgl.version(), checks: [], unshot: [], valid: false };
// How long a wait may last before its check fails. A check that passes never waits this long,
// so the figure only has to be more than a slow machine needs.
const PATIENCE = 30_000;
const opened = [];

async function open(browser, copy, program, options = {}) {
  const page = await browser.newPage({ viewport: { width: 520, height: 900 }, ...options });
  opened.push(page);
  const errors = [], logged = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => { if (message.type() === 'error') logged.push(message.text()); });
  await page.goto(`${base}/${copy}/run.html?program=programs/${program}&width=480`);
  await page.waitForFunction(() => globalThis.__lpRun?.status === 'ready', null, { timeout: PATIENCE });
  let frame = null;
  for (const until = Date.now() + PATIENCE; !frame && Date.now() < until; await page.waitForTimeout(100)) {
    for (const candidate of page.frames()) {
      if (candidate === page.mainFrame()) continue;
      try { if (await candidate.evaluate(() => typeof __lpInspect === 'function')) frame = candidate; } catch (_) { /* not ready */ }
    }
  }
  assert.ok(frame, 'the program frame is found');
  return { page, frame, errors, logged };
}
const said = frame => frame.evaluate(() => document.querySelector('p').textContent);
const url = picture => (picture.startsWith('data:') ? picture : `data:image/png;base64,${picture}`);
/** The mean brightness, 0 to 255, of a PNG picture (base64 or a data URL), or of its middle `part`. */
const brightness = (page, picture, part = 1) => page.evaluate(async ([data, part]) => {
  const image = new Image();
  image.src = data;
  await image.decode();
  const copy = document.createElement('canvas'), context = copy.getContext('2d');
  copy.width = 64; copy.height = 40;
  context.drawImage(image, 0, 0, 64, 40);
  const width = Math.round(64 * part), height = Math.round(40 * part);
  const pixels = context.getImageData((64 - width) / 2, (40 - height) / 2, width, height).data;
  let sum = 0;
  for (let index = 0; index < pixels.length; index += 4) sum += pixels[index] + pixels[index + 1] + pixels[index + 2];
  return sum / (pixels.length / 4) / 3;
}, [url(picture), part]);
/** How many pixels of two PNG pictures of one size differ by more than 4 of 255 in a channel. */
const differing = (page, first, second) => page.evaluate(async pictures => {
  const [one, two] = await Promise.all(pictures.map(async data => {
    const image = new Image();
    image.src = data;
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
}, [url(first), url(second)]);
// The picture of a scene that is not drawing can only come from a screenshot of the page, which
// waits for the browser to show a frame: slow beside a busy scene, so it gets time.
const screenshot = async frame => (await frame.locator('canvas.lp-scene-canvas').first().screenshot({ timeout: PATIENCE * 2 })).toString('base64');
/**
 * Watches the scene from inside its frame, in `globalThis.__scene`: the `frames` it draws (turns
 * of the display in which WebGL drew), the framebuffers `made` and `freed`, and for each `want`
 * the picture of the next frame, read from the canvas while the frame is still in it. Nothing
 * here depends on how long a frame takes.
 */
const watch = frame => frame.evaluate(() => {
  const scene = globalThis.__scene = { frames: 0, draws: 0, made: 0, freed: 0, want: 0, pictures: [] };
  const gl = WebGL2RenderingContext.prototype, canvas = document.querySelector('canvas.lp-scene-canvas');
  const count = (name, key) => { const original = gl[name]; gl[name] = function (...args) { scene[key]++; return original.apply(this, args); }; };
  for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) count(name, 'draws');
  count('createFramebuffer', 'made');
  count('deleteFramebuffer', 'freed');
  const request = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = callback => request(time => {
    const before = scene.draws;
    callback(time);
    if (scene.draws === before) return;
    scene.frames++;
    if (scene.want > 0) { scene.want--; scene.pictures.push(canvas.toDataURL('image/png')); }
  });
});
const seen = frame => frame.evaluate(() => { const { pictures, ...counts } = globalThis.__scene; return { ...counts, pictures: pictures.length }; });
/** Asks for the picture of the next frame the scene draws; `taken` waits for it. */
const ask = frame => frame.evaluate(() => { globalThis.__scene.want++; return globalThis.__scene.pictures.length + globalThis.__scene.want - 1; });
async function taken(frame, index) {
  const picture = await until(() => frame.evaluate(at => globalThis.__scene.pictures[at] ?? null, index), Boolean);
  assert.ok(picture, 'the scene draws a frame to take a picture of');
  return picture;
}
/** Keeps a picture the scene drew as evidence. A screenshot of the page beside a scene that is drawing takes seconds. */
const keep = (name, picture) => fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(picture.slice(picture.indexOf(',') + 1), 'base64'));
/** Two turns of the display: a frame the scene had asked for by now has been drawn. */
const turns = frame => frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
/** Presses a button of the program, then waits until the program shows `text` and the scene has drawn since. */
async function press(frame, name, text) {
  const before = (await seen(frame)).frames;
  await frame.getByRole('button', { name, exact: true }).click();
  const after = await until(async () => ({ said: await said(frame), ...(await seen(frame)) }), value => value.said === text && value.frames > before);
  assert.equal(after.said, text, `the program answers "${name}"`);
  assert.ok(after.frames > before, `the scene draws what "${name}" changed`);
  return after;
}
/** Waits until the scene has drawn nothing for 1.5 s. `still` is false if it never stopped. */
async function quiet(frame) {
  let frames = -1, same = 0;
  for (const end = Date.now() + PATIENCE * 2; same < 6 && Date.now() < end; await new Promise(resolve => setTimeout(resolve, 250))) {
    const now = (await seen(frame)).frames;
    same = now === frames ? same + 1 : 0;
    frames = now;
  }
  return { frames, still: same >= 6 };
}
const sceneState = frame => frame.evaluate(() => ({
  canvases: document.querySelectorAll('canvas.lp-scene-canvas').length,
  notes: [...document.querySelectorAll('.lp-scene-note')].map(note => note.textContent),
  sliders: document.querySelectorAll('input[type=range]').length,
}));
async function until(read, accept, ms = PATIENCE) {
  let value;
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 100))) { value = await read(); if (accept(value)) return value; }
  return value;
}
async function check(name, run) {
  if (only && !only.test(name)) return;
  const started = Date.now();
  try { const detail = await run(); result.checks.push({ name, pass: true, ms: Date.now() - started, detail }); }
  catch (error) { result.checks.push({ name, pass: false, ms: Date.now() - started, error: String(error?.stack ?? error) }); }
  // A check that fails half way leaves no page behind: a scene left drawing slows every check after it.
  finally { for (const page of opened.splice(0)) await page.close().catch(() => {}); }
}
// Evidence to look at. A check does not fail for want of it: `unshot` in the result names what is missing.
const shot = (page, name) => page.screenshot({ path: path.join(out, `${name}.png`), fullPage: true, timeout: PATIENCE * 2 }).catch(() => { result.unshot.push(name); });

// ---- Checks -----------------------------------------------------------------------------
try {
  await check('an intact module draws the scene and reports no module failure', async () => {
    const { page, frame, errors } = await open(withWebgl, 'intact', 'orbits.js');
    const state = await until(() => sceneState(frame), value => value.canvases === 1);
    assert.deepEqual({ canvases: state.canvases, notes: state.notes }, { canvases: 1, notes: [] });
    assert.deepEqual(await page.evaluate(() => globalThis.__lpRun.moduleFailures), []);
    assert.deepEqual(errors, []);
    await shot(page, 'intact');
    return state;
  });

  for (const [label, program] of [['', 'orbits.js'], [' with reflections', 'reflect.js']]) await check(`a lost context shows the note, and a restored one removes it${label}`, async () => {
    // The reflections light the metal sphere: the scene is brighter than the same one without them.
    let dark = null;
    if (program === 'reflect.js') {
      const plain = await open(withWebgl, 'intact', 'reflect-none.js');
      await until(() => sceneState(plain.frame), value => value.canvases === 1);
      dark = await until(async () => brightness(plain.page, await screenshot(plain.frame), 0.25), value => value > 0);
      assert.deepEqual(plain.errors, []);
      await plain.page.close();
    }
    const { page, frame, errors } = await open(withWebgl, 'intact', program);
    await until(() => sceneState(frame), value => value.canvases === 1);
    const lit = dark === null ? null : await until(async () => brightness(page, await screenshot(frame), 0.25), value => value > dark + 20);
    const detail = await frame.evaluate(async () => {
      // Waits for what should happen, not for a time; after 20 s it goes on with whatever is there.
      const when = async accept => { for (const end = Date.now() + 20_000; !accept() && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 50)); };
      const canvas = document.querySelector('canvas.lp-scene-canvas');
      const extension = canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
      const notes = () => [...document.querySelectorAll('.lp-scene-note')].map(note => note.textContent);
      extension.loseContext();
      // The note is there once the module has handled the loss, which is when a restore can be asked for.
      await when(() => notes().length === 1);
      const afterLoss = notes();
      extension.restoreContext();
      await when(() => notes().length === 0 && !canvas.getContext('webgl2').isContextLost());
      return { afterLoss, afterRestore: notes(), lost: canvas.getContext('webgl2').isContextLost() };
    });
    assert.equal(detail.afterLoss.length, 1);
    assert.deepEqual(detail.afterRestore, []);
    assert.equal(detail.lost, false);
    if (program === 'reflect.js') {
      // The scene draws again after the restore with its reflections rebuilt: as bright as before the
      // loss, and brighter than the scene without reflections.
      const restored = await until(async () => brightness(page, await screenshot(frame), 0.25), value => Math.abs(value - lit) < 2);
      Object.assign(detail, { lit, restored, dark });
      assert.ok(lit > dark + 20, `reflections light the scene: ${lit} against ${dark}`);
      assert.ok(Math.abs(restored - lit) < 2, `the restored scene is lit as before the loss: ${restored} against ${lit}`);
      assert.deepEqual(errors, []);
      assert.deepEqual(await page.evaluate(() => globalThis.__lpRun.moduleFailures), []);
    }
    await shot(page, `restored${program === 'reflect.js' ? '-reflections' : ''}`);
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
    await frame.getByRole('button', { name: 'remove', exact: true }).click();
    await until(() => frame.evaluate(() => !globalThis.__disposed.canvas.isConnected), Boolean);
    // The loss is told a moment after the scene lets go; two turns on, a second telling would be in.
    await until(() => frame.evaluate(() => globalThis.__disposed.lost.length), Boolean);
    await turns(frame);
    const detail = await frame.evaluate(() => ({
      connected: globalThis.__disposed.canvas.isConnected,
      lostEvents: globalThis.__disposed.lost,
      contextLost: globalThis.__disposed.canvas.getContext('webgl2')?.isContextLost() ?? null,
      notes: document.querySelectorAll('.lp-scene-note').length,
      gone: document.body.textContent.includes('gone'),
    }));
    assert.deepEqual(detail, { connected: false, lostEvents: [false], contextLost: true, notes: 0, gone: true });
    assert.deepEqual(errors, []);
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
      return { state, host };
    });
  }

  await check('without WebGL the scene shows the note, the program keeps running, and no module failure is reported', async () => {
    const { page, frame } = await open(withoutWebgl, 'intact', 'orbits.js');
    const state = await until(() => sceneState(frame), value => value.notes.length === 1);
    assert.deepEqual({ canvases: state.canvases, notes: state.notes.length, sliders: state.sliders }, { canvases: 0, notes: 1, sliders: 2 });
    assert.deepEqual(await page.evaluate(() => globalThis.__lpRun.moduleFailures), []);
    await shot(page, 'no-webgl');
    return state;
  });
  await check('a cinematic scene draws points placed at the origin', async () => {
    const { page, frame, errors } = await open(withWebgl, 'intact', 'cinematic.js');
    await until(() => sceneState(frame), value => value.canvases === 1);
    const mean = await until(async () => brightness(page, await screenshot(frame)), value => value > 6);
    assert.ok(mean > 6, `the galaxy is drawn (mean brightness ${mean.toFixed(1)}; a black scene is about 2)`);
    assert.deepEqual(errors, []);
    await shot(page, 'cinematic');
    return { mean };
  });

  await check('a light that changes colour and strength keeps its shadow map, and gives it back when shadows end', async () => {
    const { frame, errors } = await open(withWebgl, 'intact', 'sun.js');
    await until(() => sceneState(frame), value => value.canvases === 1);
    await watch(frame);
    let step = 0;
    const change = () => press(frame, 'change', String(++step));
    // Once a change has been drawn, the first frames are behind and the shadow map exists.
    await change();
    const base = await seen(frame);
    for (let index = 0; index < 8; index++) await change();
    const lit = await seen(frame);
    await press(frame, 'end', `${step} end`);
    const ended = await seen(frame);
    const since = (now, then) => ({ made: now.made - then.made, freed: now.freed - then.freed });
    assert.deepEqual(since(lit, base), { made: 0, freed: 0 }, 'eight changes of the light allocate nothing');
    assert.deepEqual(since(ended, lit), { made: 0, freed: 1 }, 'the shadow map is freed once the scene has no shadows');
    assert.deepEqual(errors, []);
    return { lit: since(lit, base), ended: since(ended, lit), frames: ended.frames - base.frames };
  });

  await check('with reduced motion a change still plays, and ambient motion alone draws no frames', async () => {
    const still = await open(withWebgl, 'intact', 'ambient.js', { reducedMotion: 'reduce' });
    assert.equal(await still.frame.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), true, 'the program frame sees the setting');
    await until(() => sceneState(still.frame), value => value.canvases === 1);
    await watch(still.frame);
    const hanging = await quiet(still.frame);
    await press(still.frame, 'fly', 'fly');
    const flown = await quiet(still.frame);
    const moving = await open(withWebgl, 'intact', 'ambient.js');
    await until(() => sceneState(moving.frame), value => value.canvases === 1);
    await watch(moving.frame);
    const ambient = await until(async () => (await seen(moving.frame)).frames, value => value >= 10);
    assert.ok(hanging.still, 'hanging glass, clouds, stars and waves draw no frames under reduced motion');
    // The wait and the unfolding take 3.4 s of the scene's time, and one frame covers at most 0.1 s of it.
    assert.ok(flown.frames - hanging.frames >= 30, `the birds unfold under reduced motion (${flown.frames - hanging.frames} frames)`);
    assert.ok(flown.still, 'the scene comes to rest once the birds have unfolded');
    assert.ok(ambient >= 10, 'the same scene keeps drawing without the setting');
    assert.deepEqual([...still.errors, ...moving.errors], []);
    return { hanging, flown, unfolding: flown.frames - hanging.frames, ambient };
  });

  await check('with reduced motion the picture holds its place from one change to the next', async () => {
    const still = await open(withWebgl, 'intact', 'drift.js', { reducedMotion: 'reduce' });
    await until(() => sceneState(still.frame), value => value.canvases === 1);
    await watch(still.frame);
    let step = 0;
    const change = () => press(still.frame, 'change', String(++step));
    // The picture of a frame drawn around a change that cannot be seen.
    const changed = async () => { const asked = await ask(still.frame); await change(); return taken(still.frame, asked); };
    const first = await changed(), from = (await seen(still.frame)).frames;
    for (let index = 0; index < 6; index++) await change();
    const second = await changed();
    const held = { frames: (await seen(still.frame)).frames - from, differing: await differing(still.page, first, second) };
    keep('reduced-motion-first', first);
    keep('reduced-motion-second', second);
    const moving = await open(withWebgl, 'intact', 'drift.js');
    await until(() => sceneState(moving.frame), value => value.canvases === 1);
    await watch(moving.frame);
    const one = await taken(moving.frame, await ask(moving.frame)), start = (await seen(moving.frame)).frames;
    await until(async () => (await seen(moving.frame)).frames, value => value >= start + 10);
    const moved = await differing(moving.page, one, await taken(moving.frame, await ask(moving.frame)));
    assert.ok(held.frames >= 7, `frames are drawn between the two pictures (${held.frames})`);
    assert.equal(held.differing, 0, 'waves, birds, points and sky are where they were');
    assert.ok(moved > 0, 'the same scene moves without the setting');
    assert.deepEqual([...still.errors, ...moving.errors], []);
    return { held, moved };
  });

  await check('names that would cover each other move apart or fade, the nearest first', async () => {
    const { frame, errors } = await open(withWebgl, 'intact', 'labels.js');
    await until(() => sceneState(frame), value => value.canvases === 1);
    await turns(frame);
    const read = () => frame.evaluate(() => [...document.querySelectorAll('.lp-scene-label')].map(node => {
      const box = node.getBoundingClientRect();
      return { text: node.textContent, shown: node.style.display !== 'none' && node.style.opacity !== '0', left: box.left, top: box.top, right: box.right, bottom: box.bottom };
    }));
    const labels = await until(read, list => list.length === 7 && list.some(label => label.shown));
    const shown = labels.filter(label => label.shown);
    for (const [index, one] of shown.entries()) for (const two of shown.slice(index + 1)) {
      assert.ok(one.right <= two.left || two.right <= one.left || one.bottom <= two.top || two.bottom <= one.top, `${one.text} and ${two.text} do not overlap`);
    }
    // The nearest name keeps its point; the next two move above and below it; the rest fade but stay in the page.
    assert.deepEqual(shown.map(label => label.text).sort(), ['Alone', 'Down', 'Up', 'West']);
    const at = text => shown.find(label => label.text === text);
    assert.ok(at('Up').bottom <= at('Down').top && at('West').top >= at('Down').bottom, 'Up is above Down and West below it');
    assert.equal(labels.length, 7);
    // Names whose depths cross stay where they are: the nearest is now North, which was faded.
    await frame.getByRole('button', { name: 'Turn' }).click();
    await frame.getByRole('button', { name: 'Turned' }).waitFor();
    await turns(frame);
    const turned = (await read()).filter(label => label.shown), after = text => turned.find(label => label.text === text);
    assert.deepEqual(turned.map(label => label.text).sort(), ['Alone', 'Down', 'Up', 'West']);
    assert.ok(after('Up').bottom <= after('Down').top && after('West').top >= after('Down').bottom, 'Up, Down and West keep their places');
    assert.deepEqual(errors, []);
    return { labels, turned };
  });

  await check('a click on a mesh tells the program where in the scene it landed', async () => {
    const { frame, errors } = await open(withWebgl, 'intact', 'ground.js');
    await until(() => sceneState(frame), value => value.canvases === 1);
    // The first frame puts the camera and the ground where a click is measured against.
    await turns(frame);
    const canvas = frame.locator('canvas.lp-scene-canvas').first(), box = await canvas.boundingBox();
    const clicked = async (x, y, previous) => {
      await canvas.click({ position: { x, y } });
      const text = await until(() => said(frame), value => value !== previous);
      return { text, point: text.split(' ').map(Number) };
    };
    // The camera looks at the origin from 10 away with a 50 degree view: the centre of the picture
    // is the origin, and halfway to the right edge is tan(25 degrees) * aspect * 10 / 2 along x.
    const centre = await clicked(box.width / 2, box.height / 2, 'none');
    const right = await clicked(box.width * 0.75, box.height / 2, centre.text);
    const expected = Math.tan((25 * Math.PI) / 180) * (box.width / box.height) * 5;
    const near = (point, to) => point.length === 3 && point.every((value, index) => Math.abs(value - to[index]) < 0.06);
    assert.ok(near(centre.point, [0, 0, 0]), `the centre is the origin (${centre.text})`);
    assert.ok(near(right.point, [expected, 0, 0]), `halfway right is x = ${expected.toFixed(3)} (${right.text})`);
    assert.deepEqual(errors, []);
    return { centre: centre.point, right: right.point, expected };
  });

  await check('a scene with every part of the drawn look draws a picture and logs no error', async () => {
    const { page, frame, errors, logged } = await open(withWebgl, 'intact', 'drawn.js');
    await until(() => sceneState(frame), value => value.canvases === 1);
    await watch(frame);
    // Its clouds keep the scene drawing, so the picture is that of a frame as the scene drew it.
    const picture = await taken(frame, await ask(frame)), mean = await brightness(page, picture);
    keep('drawn', picture);
    assert.ok(mean > 60 && mean < 220, `a daylight picture is drawn (mean brightness ${mean.toFixed(1)}; a black scene is about 2, an empty canvas 255)`);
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
      const got = Object.fromEntries(Object.entries(list).map(([name, value]) => [name, typeof value === 'number' ? Number(attributes[node][name] ?? NaN) : attributes[node][name]]));
      assert.deepEqual(got, list, `${node}: ${JSON.stringify(attributes[node])}`);
    }
    assert.deepEqual(logged.filter(text => /three|webgl|shader|program/i.test(text)), []);
    assert.deepEqual(errors, []);
    return { mean, attributes };
  });

  await check('edges draw lines along the hard edges of shapes and instanced copies, none on a sphere or when off', async () => {
    const pictures = {};
    for (const name of ['edges-box', 'edges-instanced', 'edges-off', 'edges-sphere']) {
      const { page, frame, errors } = await open(withWebgl, 'intact', `${name}.js`);
      await until(() => sceneState(frame), value => value.canvases === 1);
      await turns(frame);
      pictures[name] = { page, picture: await screenshot(frame) };
      assert.deepEqual(errors, [], `${name} draws without errors`);
      if (name !== 'edges-off') await shot(page, name);
    }
    const lit = {};
    for (const name of ['edges-box', 'edges-instanced', 'edges-sphere']) lit[name] = await differing(pictures[name].page, pictures[name].picture, pictures['edges-off'].picture);
    assert.ok(lit['edges-box'] > 300, `a box shows its edges (${lit['edges-box']} pixels)`);
    assert.ok(lit['edges-instanced'] > 300, `instanced copies show their edges (${lit['edges-instanced']} pixels)`);
    assert.ok(lit['edges-sphere'] < 30, `a sphere shows no edge lines (${lit['edges-sphere']} pixels)`);
    return lit;
  });

  await check('an instanced scene with procedural reflections draws without errors', async () => {
    const { page, frame, errors, logged } = await open(withWebgl, 'intact', 'instanced.js');
    await until(() => sceneState(frame), value => value.canvases === 1);
    const mean = await until(async () => brightness(page, await screenshot(frame)), value => value > 10);
    const attributes = await frame.evaluate(() => ({
      env: document.querySelector('lp-scene3d')?.getAttribute('reflections'),
      hasInstanced: Boolean(document.querySelector('lp-instanced-mesh')?.getAttribute('instances')),
      emissiveIntensity: document.querySelector('lp-mesh')?.getAttribute('emissive-intensity'),
    }));
    assert.ok(mean > 10, `instanced skyline renders visibly (mean brightness ${mean.toFixed(1)})`);
    assert.deepEqual(attributes, { env: 'cyber', hasInstanced: true, emissiveIntensity: '2.2' });
    assert.deepEqual(logged.filter(text => /three|webgl|shader|program/i.test(text)), []);
    assert.deepEqual(errors, []);
    await shot(page, 'instanced');
    return { mean, attributes };
  });
} finally {
  await withWebgl.close();
  await withoutWebgl.close();
  server.close();
}

result.valid = result.checks.length === 17 && result.checks.every(entry => entry.pass);
fs.writeFileSync(path.join(out, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
for (const entry of result.checks) console.log(`${entry.pass ? 'pass' : 'FAIL'}  ${entry.name}${entry.pass ? '' : `\n${entry.error}`}`);
console.log(`${result.checks.filter(entry => entry.pass).length}/${result.checks.length} checks passed; evidence in ${out}`);
process.exit(result.valid || (only && result.checks.every(entry => entry.pass)) ? 0 : 1);
