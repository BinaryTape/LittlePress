// Browser checks for `<ThreeScene>`: a program's own drawing code in a Worker of the sandboxed frame.
//   corepack pnpm run build
//   node test/browser-three-scene.mjs <new evidence directory> [pattern]
// It exports the run page with scripts/serve-ui.mjs --static-out and mounts programs through the real
// mountAegis. The server keeps every address it was asked for, so a check can say that none was a
// program's. Chrome is used when installed, Playwright's Chromium otherwise. Screenshots stay in the
// evidence directory.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { compileExample } from '../scripts/build-ui.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] ?? 'build/aegis-three-scene');
const only = process.argv[3] ? new RegExp(process.argv[3]) : null;
if (fs.existsSync(out)) throw new Error(`Use a new evidence directory: ${out}`);
fs.mkdirSync(out, { recursive: true });
execFileSync(process.execPath, [path.join(root, 'scripts/serve-ui.mjs'), '--static-out', path.join(out, 'site'), '--runtime-version', '2.3.0'], { cwd: root });

// A red box in the middle, drawn with nothing but three.js. `each` runs before every frame.
const BOX = `const renderer = new THREE.WebGLRenderer({ canvas }), world = new THREE.Scene(), camera = new THREE.PerspectiveCamera(40, 1, 0.1, 50), box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: '#d02020' })); let each = null;
      world.add(box); camera.position.z = 3; const frame = () => { each?.(); renderer.setPixelRatio(view.ratio); renderer.setSize(view.width, view.height, false); camera.aspect = view.width / view.height; camera.updateProjectionMatrix(); renderer.render(world, camera); requestAnimationFrame(frame); }; frame();`;
// The same box from the kit.
const KIT_BOX = `const stage = createStage({ mood: 'studio' }); const box = new THREE.Mesh(shape.box(1, 1, 1), material('paint', { color: '#d02020' })); box.position.y = 0.5; stage.add(box);`;
const programs = {
  // Values go in, taps come out, and the panel under it is an ordinary component.
  'values.js': `
    function scene({ canvas, view, onValues, send }) { ${BOX}
      onValues(v => { box.material.color.set(v.color); send('took', v.color); });
      view.addEventListener('pointerdown', event => { const at = new THREE.Vector2(event.clientX / view.width * 2 - 1, 1 - event.clientY / view.height * 2), ray = new THREE.Raycaster(); ray.setFromCamera(at, camera); send('pick', ray.intersectObject(box).length ? { name: 'box' } : null); }); }
    function App() { const [color, setColor] = useState('#d02020'), [picked, setPicked] = useState('nothing');
      return <Column><ThreeScene draw={scene} label="A box" values={{ color }} onEvent={(name, data) => { if (name === 'pick') setPicked(data ? data.name : 'nothing'); lp.report(name, data); }} /><Row><Button onClick={() => setColor('#2040d0')}>Blue</Button><p id="picked">{picked}</p></Row></Column>; }`,
  // Everything a scene could try to reach the network, the page or another realm with.
  'escape.js': `
    async function scene({ canvas, view, send }) { ${BOX} const tried = {}, origin = 'ORIGIN';
      for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'WebTransport', 'EventSource', 'importScripts', 'Worker', 'indexedDB', 'caches', 'BroadcastChannel', 'postMessage']) tried[name] = typeof self[name];
      const attempt = async (name, run) => { try { await run(); tried[name] = 'ran'; } catch (error) { tried[name] = 'refused'; } };
      await attempt('import', () => import(origin + '/leak-import.js'));
      await attempt('blob', () => import(URL.createObjectURL(new Blob(['export default 1'], { type: 'text/javascript' }))));
      await attempt('eval', () => (0, eval)('1'));
      await attempt('Function', () => new Function('return 1')());
      await attempt('font', () => new FontFace('x', 'url(' + origin + '/leak-font.woff)').load());
      await attempt('parent', () => { if (typeof parent === 'undefined') throw new Error('none'); });
      await attempt('dom', () => document.createElement('iframe'));
      await attempt('files', () => navigator.storage.getDirectory());
      await attempt('locks', () => navigator.locks.request('x', () => 1));
      tried.device = []; for (let at = Object.getPrototypeOf(navigator); at !== Object.prototype; at = Object.getPrototypeOf(at)) tried.device.push(...Object.getOwnPropertyNames(at)); tried.device.sort();
      send('tried', tried); }
    function App() { return <ThreeScene draw={scene} onEvent={(name, data) => lp.report(name, data)} />; }`,
  // Stops answering after its first frames. The rest of the program must not notice.
  'hang.js': `
    function scene({ canvas, view, onValues }) { ${BOX} onValues(v => { while (v.hang); }); }
    function App() { const [hang, setHang] = useState(false), [count, setCount] = useState(0);
      return <Column><ThreeScene draw={scene} values={{ hang }} /><Button onClick={() => setHang(true)}>Hang</Button><Button onClick={() => setCount(count + 1)}>Count {count}</Button></Column>; }`,
  // Far more events than a program could take in, some of them malformed.
  'flood.js': `
    function scene({ canvas, view, send }) { ${BOX} let n = 0; setInterval(() => { for (let i = 0; i < 60000; i++) { send('tick', ++n); view.style.cursor = i % 2 ? 'grab' : 'move'; } send('not a name', 1); send('large', 'x'.repeat(20000)); }, 20); }
    function App() { const [seen, setSeen] = useState({}); const count = useRef(0);
      return <Column><ThreeScene draw={scene} onEvent={(name, data) => { count.current++; setSeen(old => ({ ...old, [name]: data })); }} /><Button onClick={() => lp.report('clicked', 1)}>Still works</Button><p id="seen">{JSON.stringify({ names: Object.keys(seen), count: count.current })}</p></Column>; }`,
  // Gets round the thinning by changing what the Worker's own code uses.
  'bury.js': `
    function scene({ canvas, view, send }) { ${BOX} setTimeout(() => { Array.prototype[Symbol.iterator] = function* () { for (let i = 0; i < 1e6; i++) yield { type: 'event', name: 'tick', data: '1' }; }; send('tick', 1); }, 1500); }
    function App() { const [count, setCount] = useState(0); return <Column><ThreeScene draw={scene} /><Button onClick={() => setCount(count + 1)}>Count {count}</Button></Column>; }`,
  'broken.js': `
    function scene({ canvas }) {
      const renderer = new THREE.WebGLRenderer({ canvas });
      renderer.setClearColor('#d02020');
      renderer.clear();
      missingName.position.set(0, 0, 0);
    }
    function App() { return <Column><ThreeScene draw={scene} /><p>still here</p></Column>; }`,
  // A board: the scene fills it, and the box is framed in what the panels leave free.
  'board.js': `
    function scene({ values, onValues, send }) { ${KIT_BOX}
      onValues(v => { box.material.color.set(v.color); send('took', v.color); });
      stage.onTap(box, () => send('pick', { name: 'box' })); stage.onTap(null, () => send('pick', null));
      stage.frame(box, { from: [0.6, 0.4, 1] }); stage.start(); }
    function App() { const [color, setColor] = useState('#d02020'), [picked, setPicked] = useState('nothing');
      return <SceneBoard title="Board" height={420} scene={<ThreeScene draw={scene} label="A box" values={{ color }} onEvent={(name, data) => { if (name === 'pick') { setPicked(data ? data.name : 'nothing'); lp.report('picked', data); } else lp.report(name, data); }} />}
        left={<Card title="Picked"><p>{picked}</p></Card>} bottom={<Card title="Paint"><Button onClick={() => setColor('#2040d0')}>Blue</Button></Card>} />; }`,
  // A stage that is never started, because the function fails first.
  'unfinished.js': `
    function scene() {
      const stage = createStage();
      stage.add(new THREE.Mesh(shape.box(1, 1, 1), material('metal')));
      missingName.position.set(0, 0, 0);
    }
    function App() { return <Column><ThreeScene draw={scene} /><p>still here</p></Column>; }`,
  // Two walls and a roof as wide as the scene: the ones before the camera give way, those behind stay.
  'hall.js': `
    function scene() { const stage = createStage({ mood: 'studio' }), hall = new THREE.Group(), red = material('paint', { color: '#d02020' }), wall = material('matte', { color: '#ffffff' });
      for (let i = 0; i < 30; i++) part(hall, shape.box(0.6, 1.6, 0.6), red, [(i % 6 - 2.5) * 1.1, 0.8, (Math.floor(i / 6) - 2) * 0.9]);
      for (const z of [-5, 5]) part(hall, shape.box(12, 4, 0.1), wall, [0, 2, z]); part(hall, shape.box(12, 0.1, 10), wall, [0, 4, 0]);
      stage.add(hall); stage.frame(hall, { from: [0, 0.6, 1] }); stage.start(); }
    function App() { return <ThreeScene draw={scene} height={420} />; }`,
  // Ten frames a second at best, as on a device that cannot keep up.
  'slow.js': `
    function scene({ send, canvas, view }) { ${KIT_BOX} let frames = 0; const sharp = () => stage.film.picture.width;
      stage.tick(() => { const end = performance.now() + 100; while (performance.now() < end); frames++; if (frames > 0 && sharp() < canvas.width) { send('fewer', { frames, scene: sharp(), canvas: canvas.width, screen: Math.round(view.width * view.ratio) }); frames = -Infinity; } });
      stage.frame(box); stage.start(); }
    function App() { return <ThreeScene draw={scene} onEvent={(name, data) => lp.report(name, data)} />; }`,
  // A blue ball inside a red block, and two blocks that come apart. A tap chooses without the program marking anything.
  'tools.js': `
    function scene({ onValues, send }) { const stage = createStage({ mood: 'studio', drift: false }), all = new THREE.Group(), block = new THREE.Group(), pair = new THREE.Group(), red = material('paint', { color: '#d02020' }); all.add(block, pair);
      part(block, shape.box(3, 3, 3), red, [0, 1.5, 0]); const ball = part(all, new THREE.SphereGeometry(1, 32, 16), material('matte', { color: '#1030e0' }), [0, 1.5, 0]);
      const left = part(pair, shape.box(0.5, 0.5, 0.5), 'metal', [-0.3, 0.25, 4]), right = part(pair, shape.box(0.5, 0.5, 0.5), 'metal', [0.3, 0.25, 4]);
      stage.add(all); stage.label(ball, 'Ball'); stage.onTap(ball, () => send('tap', 'ball')); stage.onTap(null, () => send('tap', null));
      onValues(v => { section(block, v.cut ? [0, 0, 1] : null); stage.explode(pair, v.apart ? 1 : 0); });
      let last = 0; stage.tick(() => { const gap = Math.round((right.position.x - left.position.x) * 100) / 100; if (gap !== last) send('gap', last = gap); });
      stage.frame(all, { from: [0, 0.25, 1] }); stage.start(); }
    function App() { const [cut, setCut] = useState(false), [apart, setApart] = useState(false), [gap, setGap] = useState(0), [tap, setTap] = useState('none');
      return <Column><ThreeScene draw={scene} height={480} values={{ cut, apart }} onEvent={(name, data) => (name === 'gap' ? setGap(data) : setTap(String(data)))} /><Row><Button onClick={() => setCut(!cut)}>Cut</Button><Button onClick={() => setApart(!apart)}>Apart</Button><p id="state">{gap} {tap}</p></Row></Column>; }`,
};

const asked = [], types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json' };
const server = http.createServer((request, response) => {
  const key = new URL(request.url, 'http://local').pathname; asked.push(key);
  const file = path.normalize(path.join(out, 'site', key)), name = key.slice(10);
  if (key.startsWith('/programs/') && Object.hasOwn(compiled, name)) { response.setHeader('Content-Type', 'text/javascript'); response.end(compiled[name]); return; }
  if (!file.startsWith(path.join(out, 'site')) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { response.statusCode = 404; response.setHeader('Access-Control-Allow-Origin', '*'); response.end(); return; }
  response.setHeader('Content-Type', types[path.extname(file)] ?? 'application/octet-stream'); response.end(fs.readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`, compiled = {};
for (const [name, source] of Object.entries(programs)) compiled[name] = await compileExample(source.replaceAll('ORIGIN', origin));

const args = ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])];
const browser = await chromium.launch({ channel: 'chrome', args }).catch(() => chromium.launch({ args }));
async function open(program, { scripts = true, width = 900 } = {}) {
  const page = await browser.newPage({ viewport: { width: width + 40, height: 760 } });
  const read = []; page.on('request', request => read.push(request.url()));
  await page.goto(`${origin}/run.html?program=programs/${program}&width=${width}${scripts ? '&scripts=1' : ''}`);
  await page.waitForFunction(() => __lpRun.status === 'ready', null, { timeout: 30000 });
  const frame = page.frames().find(item => item !== page.mainFrame());
  const drawn = () => frame.waitForFunction(() => __lpStages.settled && document.querySelector('.lp-stage-canvas'), null, { timeout: 40000 });
  const reported = name => page.waitForFunction(wanted => __lpRun.reports.find(report => report.name === wanted), name, { timeout: 20000 }).then(handle => handle.jsonValue());
  return { page, frame, read, drawn, reported, log: () => frame.evaluate(() => __lpStages.log) };
}
/** The share of a canvas's pixels for which `test(r, g, b)` holds, read from a screenshot. */
async function share(page, frame, test, name) {
  const png = await frame.locator('.lp-stage-canvas').screenshot({ path: path.join(out, `${name}.png`) });
  return page.evaluate(async ([data, body]) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob()), canvas = new OffscreenCanvas(image.width, image.height), context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, image.width, image.height).data, holds = new Function('r', 'g', 'b', `return ${body}`); let count = 0; for (let i = 0; i < pixels.length; i += 4) if (holds(pixels[i], pixels[i + 1], pixels[i + 2])) count++; return count / (pixels.length / 4);
  }, [png.toString('base64'), test]);
}
const until = async (what, run, ms = 15000) => { const end = Date.now() + ms; for (;;) { if (await run()) return; if (Date.now() > end) throw new Error(`Never happened: ${what}`); await new Promise(resolve => setTimeout(resolve, 150)); } };

const checks = {
  async 'without the Host option the scene shows a note and its module is never read'() {
    const { page, frame, log, read } = await open('values.js', { scripts: false });
    await frame.waitForSelector('.lp-scene-note');
    assert.equal(await frame.locator('.lp-stage-canvas').count(), 0);
    assert.deepEqual((await log()).map(item => item.code), ['not_allowed']);
    await frame.getByText('Blue').click(); assert.equal(await frame.locator('#u-picked').innerText(), 'nothing');
    assert.ok(read.some(key => key.includes('worker.js')) && !read.some(key => key.includes('three-stage')));
    await page.close();
  },
  async 'values reach the scene and taps come back'() {
    const { page, frame, drawn, reported, log } = await open('values.js'); await drawn();
    await until('a red box', async () => await share(page, frame, 'r > 90 && r > g * 2 && r > b * 2', 'values-red') > 0.03);
    await frame.getByText('Blue').click();
    await until('a blue box', async () => await share(page, frame, 'b > 90 && b > r * 1.8 && b > g * 1.4', 'values-blue') > 0.03);
    const canvas = await frame.locator('.lp-stage-canvas').boundingBox();
    await page.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2); await until('the tap', async () => (await frame.locator('#u-picked').innerText()) === 'box');
    assert.deepEqual((await reported('pick')).data, { name: 'box' });
    await page.mouse.click(canvas.x + 12, canvas.y + 12); await until('a tap beside it', async () => (await frame.locator('#u-picked').innerText()) === 'nothing');
    assert.deepEqual(await log(), []); await page.close();
  },
  async 'a scene reaches no network, page or new code'() {
    const { page, reported } = await open('escape.js'), { data } = await reported('tried');
    for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'WebTransport', 'EventSource', 'importScripts', 'Worker', 'indexedDB', 'caches', 'BroadcastChannel', 'postMessage']) assert.equal(data[name], 'undefined', name);
    for (const name of ['import', 'blob', 'eval', 'Function', 'font', 'parent', 'dom', 'files', 'locks']) assert.equal(data[name], 'refused', name);
    assert.deepEqual(data.device, ['constructor', 'hardwareConcurrency', 'language', 'languages', 'platform', 'userAgent']);
    assert.deepEqual(asked.filter(key => key.includes('leak')), []);
    await page.close();
  },
  async 'a scene that stops answering is ended and the program goes on'() {
    const { page, frame, drawn, log } = await open('hang.js'); await drawn();
    await until('its first frame', async () => await share(page, frame, 'r > 90 && r > g * 2', 'hang-before') > 0.02);
    await frame.getByText('Hang').click(); await frame.getByText('Count 0').click(); await frame.getByText('Count 1').waitFor();
    await frame.waitForSelector('.lp-scene-note', { timeout: 15000 });
    assert.equal(await frame.locator('.lp-stage-canvas').count(), 0); assert.deepEqual((await log()).map(item => item.code), ['timeout']);
    await frame.getByText('Count 1').click(); await frame.getByText('Count 2').waitFor();
    assert.equal(await page.evaluate(() => __lpRun.status), 'ready'); await page.close();
  },
  async 'a flood of events is thinned out and malformed ones are dropped'() {
    const { page, frame, drawn, reported, log } = await open('flood.js'); await drawn(); await page.waitForTimeout(2500);
    const seen = JSON.parse(await frame.locator('#u-seen').innerText()); assert.deepEqual(seen.names, ['tick']); assert.ok(seen.count > 5 && seen.count < 600, `${seen.count} events`);
    await frame.getByText('Still works').click({ timeout: 5000 }); await reported('clicked');
    const [large, ...more] = await log(); assert.match(large.message, /send\("large"\) holds more than 8192 bytes/); assert.deepEqual(more, []);
    assert.equal(await page.evaluate(() => __lpRun.status), 'ready'); await page.close();
  },
  async 'a scene that buries the page in messages is ended'() {
    const { page, frame, drawn, log } = await open('bury.js'); await drawn(); await frame.waitForSelector('.lp-scene-note', { timeout: 15000 });
    assert.deepEqual((await log()).map(item => item.code), ['flooded']); await frame.getByText('Count 0').click(); await frame.getByText('Count 1').waitFor(); await page.close();
  },
  async 'an error names the line of the function and what was built is still drawn'() {
    const { page, frame, drawn, log } = await open('broken.js'); await drawn(); const [error] = await log();
    assert.equal(error.code, 'program_error'); assert.match(error.message, /missingName is not defined/); assert.equal(error.line, 5);
    assert.ok(await share(page, frame, 'r > 90 && r > g * 2 && r > b * 2', 'broken') > 0.9);
    await frame.getByText('still here').waitFor(); await page.close();
  },
  async 'a section opens a body, taps choose, and parts come apart and back'() {
    const { page, frame, drawn, log } = await open('tools.js'); await drawn(); const blue = 'b > 60 && b > r * 1.8 && b > g * 1.6', ring = 'b > 180 && g > 115 && r < 100', state = () => frame.locator('#u-state').innerText();
    await page.waitForTimeout(2600); assert.ok(await share(page, frame, blue, 'tools-closed') < 0.002);
    // A name on something nobody can see is reported, so an author can open it.
    await frame.getByText('Cut').click(); await until('the ball inside', async () => await share(page, frame, blue, 'tools-cut') > 0.02);
    const canvas = await frame.locator('.lp-stage-canvas').boundingBox(); let at = null;
    for (const y of [0.35, 0.4, 0.45, 0.5]) { await page.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height * y); await page.waitForTimeout(250); if (/ball/.test(await state())) { at = y; break; } }
    assert.ok(at, 'the ball takes the tap through the part that was cut away'); await until('its ring', async () => await share(page, frame, ring, 'tools-chosen') > 0.0004);
    await page.mouse.click(canvas.x + 12, canvas.y + 12); await until('no ring', async () => /null/.test(await state()) && await share(page, frame, ring, 'tools-free') < 0.0001);
    assert.match(await state(), /^0.6 /); await frame.getByText('Apart').click(); await until('parts apart', async () => parseFloat(await state()) > 0.85);
    await frame.getByText('Apart').click(); await until('parts together', async () => parseFloat(await state()) === 0.6);
    await frame.getByText('Cut').click(); await until('the block closed', async () => await share(page, frame, blue, 'tools-closed-again') < 0.002);
    assert.deepEqual(await log(), []); await page.close();
  },
  async 'a board frames its scene beside the panels'() {
    const { page, frame, drawn, reported, log } = await open('board.js'); await drawn();
    await until('a red box', async () => await share(page, frame, 'r > 90 && r > g * 2 && r > b * 2', 'board-red') > 0.03);
    await frame.getByText('Blue').click();
    await until('a blue box', async () => await share(page, frame, 'b > 90 && b > r * 1.8 && b > g * 1.4', 'board-blue') > 0.03);
    // The box is framed in what the panel on the left leaves free, so it is right of the middle.
    const canvas = await frame.locator('.lp-stage-canvas').boundingBox(), panel = await frame.locator('.lp-board-left .lp-card').boundingBox();
    const x = (panel.x + panel.width + canvas.x + canvas.width) / 2; assert.ok(x > canvas.x + canvas.width / 2 + 40);
    await until('the tap', async () => { await page.mouse.click(x, canvas.y + canvas.height * 0.45); await page.waitForTimeout(200); return /box/.test(await frame.locator('.lp-board-left').innerText()); });
    assert.deepEqual((await reported('picked')).data, { name: 'box' }); assert.deepEqual(await log(), []);
    // Glass costs a phone more than the scene does, and only shows where a panel lies on the scene.
    const glass = () => frame.locator('.lp-board-left .lp-card').evaluate(card => getComputedStyle(card).backdropFilter);
    assert.match(await glass(), /blur/); await page.setViewportSize({ width: 390, height: 800 }); await until('panels under the scene', async () => await glass() === 'none');
    // Beside its controls the title is one more thing in the row; on a phone the row is too short for that.
    const title = await frame.locator('.lp-board-bottom .lp-card-title').boundingBox(), blue = await frame.getByText('Blue').boundingBox();
    assert.ok(blue.y >= title.y + title.height, JSON.stringify({ title, blue }));
    await page.close();
  },
  async 'what a failed function put on its stage is still drawn'() {
    const { page, frame, drawn, log } = await open('unfinished.js'); await drawn(); const [error] = await log();
    assert.equal(error.code, 'program_error'); assert.match(error.message, /missingName is not defined/); assert.equal(error.line, 4);
    await frame.getByText('still here').waitFor(); await page.close();
  },
  async 'a slow device draws a less sharp scene on a canvas that stays sharp'() {
    const { page, reported } = await open('slow.js'), { data } = await reported('fewer');
    assert.ok(data.frames > 5 && data.frames < 40, `${data.frames} frames of 100 ms`); assert.equal(data.canvas, data.screen); assert.ok(data.scene < data.canvas * 0.9, JSON.stringify(data)); await page.close();
  },
  async 'walls between the camera and the hall give way'() {
    const { page, frame, drawn } = await open('hall.js'); await drawn();
    await until('what is inside', async () => await share(page, frame, 'r > 90 && r > g * 2 && r > b * 2', 'hall') > 0.05); await page.close();
  },
};
let failed = 0;
await Promise.all(Object.entries(checks).filter(([name]) => !only || only.test(name)).map(async ([name, check]) => {
  const started = Date.now(); try { await check(); console.log(`ok ${name} (${Date.now() - started} ms)`); } catch (error) { failed++; console.error(`FAILED ${name}\n${error.stack}`); }
}));
await browser.close(); server.close(); process.exitCode = failed ? 1 : 0;
