#!/usr/bin/env node
// Render every program an Aegis UI benchmark run accepted, in a real browser, the way a
// customer page mounts it (run.html → mountAegis → sandbox iframe → QuickJS).
//
// The run page is static: `serve-ui.mjs --static-out <run>/site` exports `run.html` and
// `runtime/` once, every compiled program is copied to `site/programs/`, and one local
// HTTP server serves the folder. `site/index.html` is then a gallery whose "play" links
// open each program live (`node scripts/benchmark-browser.mjs --serve <run>` serves it
// again later). `review/` holds the same gallery without the runtime, for static viewers
// that cannot hold iframes, so programs cannot run there.
//
// For each program: did it reach `ready`, what did the page log as errors, how long the
// program's turns and the paints took (`__lpStats`), what it reported (`__lpRun.reports`),
// a screenshot before and after one automatic interaction, and whether that interaction
// visibly changed anything. Each result is written next to the run's files as
// `<round>.browser.json`, the screenshots go to `site/shots/`, and `<run>/browser.json`
// collects them all. A per-program file counts as done only with `completed: true`; one
// that timed out or hit a harness error is written with `completed: false` and is checked
// again by `--resume`.
//
// "Interaction yes" means only that something which was still before one automatic action
// changed after it, or that the program sent a new report. The probe does not read the
// scenario's `interaction` text; whether the change is the expected one is for the human
// review in the gallery.
//
// Everything is read from the run directory the Generation Core benchmark wrote:
// `plan.json`, `scenarios.json` (the scenarios the models were given), `outcomes.json`
// (or `outcomes-<tag>.json`), and each program's compiled file and host meta file. A run
// written before `scenarios.json` existed needs `--scenarios <file>` once.
//
// The browser is Playwright's own headless Chromium. `--cdp <url>` attaches to a browser
// that is already running instead and opens each tab in the background, so the window
// never takes focus.
//
//   node scripts/benchmark-browser.mjs --run ../../../build/aegis-benchmark/<run-id>
//   node scripts/benchmark-browser.mjs --run <dir> --cdp http://127.0.0.1:9333 --only deepseek__deepseek-flash/snake
//   node scripts/benchmark-browser.mjs --serve <dir>

import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
let serveUi = path.join(here, 'serve-ui.mjs');
const VIEWPORT = {width: 420, height: 760};
const READY_TIMEOUT_MS = 10_000;
const SETTLE_MS = 1_000;
const IDLE_MS = 400;
const AFTER_MS = 700;
// Probe order: a control first, then something to drag, then anything clickable.
const KIND_ORDER = ['slider', 'input', 'checkbox', 'select', 'button', 'shape', 'canvas', 'object3d'];

function parseArgs(argv) {
  const args = {run: null, serve: null, cdp: null, only: [], port: 4610, tag: '', resume: false, scenarios: null};
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${flag} needs a value`);
      i += 1;
      return argv[i];
    };
    if (flag === '--run') args.run = path.resolve(value());
    else if (flag === '--serve') args.serve = path.resolve(value());
    else if (flag === '--cdp') args.cdp = value();
    else if (flag === '--only') args.only.push(value());
    // `--tag recheck` reads outcomes-recheck.json and writes site-recheck/, review-recheck/ and
    // browser-recheck.json, keeping the first results as they were.
    else if (flag === '--tag') args.tag = value();
    // Keep the programs a stopped run already checked; check only the rest.
    else if (flag === '--resume') args.resume = true;
    else if (flag === '--port') args.port = Number(value());
    // Only for a run written before the benchmark kept `<run>/scenarios.json`.
    else if (flag === '--scenarios') args.scenarios = path.resolve(value());
    else if (flag === '--serve-ui') serveUi = path.resolve(value()); // another build of the run page
    else throw new Error(`Unknown argument ${flag}`);
  }
  if (!args.run && !args.serve) throw new Error('Pass --run <build/aegis-benchmark/run-id> or --serve <run>.');
  return args;
}

const slug = (model) => model.replace(':', '__');
const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const percentile = (values, p) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
};
const round = (value) => (value == null ? null : Math.round(value * 10) / 10);
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c]);

/** Export run.html and runtime/ once into <run>/site. */
function exportSite(site) {
  // The newest runtime: it also runs programs written for 2.0.0 and 2.1.0.
  const done = spawnSync(process.execPath, [serveUi, '--static-out', site, '--runtime-version', '2.2.0'], {encoding: 'utf8'});
  if (done.status !== 0) throw new Error(`serve-ui --static-out failed: ${(done.stderr || done.stdout).slice(-800)}`);
  if (!fs.existsSync(path.join(site, 'run.html'))) throw new Error(`serve-ui --static-out wrote no run.html in ${site}`);
}

const MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml'};

/** Serve a folder on 127.0.0.1; resolves with its base URL and a close function. */
function serveFolder(root, port) {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://local');
    const file = path.resolve(root, `.${decodeURIComponent(url.pathname)}`);
    const target = file.endsWith(path.sep) || url.pathname.endsWith('/') ? path.join(file, 'index.html') : file;
    if (!target.startsWith(root + path.sep) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
      response.writeHead(404).end('not found');
      return;
    }
    response.writeHead(200, {'content-type': MIME[path.extname(target)] ?? 'application/octet-stream', 'cache-control': 'no-store'});
    fs.createReadStream(target).pipe(response);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({base: `http://127.0.0.1:${port}/`, close: () => server.close()}));
  });
}

const programName = (outcome) => `${slug(outcome.model)}__${outcome.scenario}__r${outcome.repeat}__${outcome.round}`;

/** Copy one program (and the host meta file its scenario needs) into the site; the run.html address. */
function stageProgram(run, site, outcome) {
  const folder = path.join(run, slug(outcome.model), outcome.scenario, `r${outcome.repeat}`);
  const name = programName(outcome);
  fs.mkdirSync(path.join(site, 'programs'), {recursive: true});
  fs.copyFileSync(path.join(folder, outcome.final_compiled_file), path.join(site, 'programs', `${name}.js`));
  let query = `program=programs/${name}.js`;
  if (outcome.host_meta_file) {
    fs.copyFileSync(path.join(folder, outcome.host_meta_file), path.join(site, 'programs', `${name}.json`));
    query += `&meta=programs/${name}.json`;
  }
  return `run.html?${query}&locale=zh-CN&width=${VIEWPORT.width - 32}`;
}

/** A new tab. Over CDP it is created in the background so the browser window keeps its place. */
async function openPage(browser, context, attached) {
  if (!attached) return context.newPage();
  const pending = context.waitForEvent('page');
  const session = await browser.newBrowserCDPSession();
  await session.send('Target.createTarget', {url: 'about:blank', background: true});
  await session.detach();
  return pending;
}

async function programFrame(page) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    for (const frame of page.frames()) {
      try {
        if (await inFrame(frame, () => typeof globalThis.__lpInspect === 'function')) return frame;
      } catch { /* a frame that is still loading */ }
    }
    await page.waitForTimeout(100);
  }
  return null;
}

/** Evaluates in the program frame, giving up after a few seconds: a frame that a failed
 * program left behind can stop answering, and one stuck program must not stop the run. */
async function inFrame(frame, fn, arg) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('frame_unresponsive')), 5000); });
  try { return await Promise.race([frame.evaluate(fn, arg), timeout]); } finally { clearTimeout(timer); }
}

/** What is on screen, as comparable keys: element attributes and text, control values,
 * and a fingerprint of each 2D canvas. Runs inside the program frame. */
function snapshotInFrame() {
  const out = {};
  const elements = document.querySelectorAll('body *');
  elements.forEach((element, index) => {
    const key = `${index}:${element.tagName.toLowerCase()}`;
    const attributes = [...element.attributes].map((a) => `${a.name}=${a.value}`).join(' ');
    const own = [...element.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
    const value = 'value' in element && typeof element.value === 'string' ? `value=${element.value}` : '';
    let pixels = '';
    if (element.tagName === 'CANVAS') {
      try {
        const context = element.getContext('2d');
        const data = context ? context.getImageData(0, 0, element.width, element.height).data : null;
        if (data) {
          let hash = 0;
          for (let i = 0; i < data.length; i += 16) hash = (hash * 31 + data[i] + data[i + 1] * 7 + data[i + 2] * 13) | 0;
          pixels = `pixels=${hash}`;
        } else {
          pixels = 'pixels=webgl';
        }
      } catch {
        pixels = 'pixels=unreadable';
      }
    }
    out[key] = [attributes, own, value, pixels].join('|');
  });
  return out;
}

const changedKeys = (before, after) => {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((key) => before[key] !== after[key]);
};

/** Act on one interactive element through real pointer and key events. A slider is dragged
 * towards `toward` (0 left, 1 right) of its track. */
async function act(page, frame, target, toward = 0.85) {
  const offset = await (await frame.frameElement()).boundingBox();
  const x = offset.x + target.rect.x + target.rect.width / 2;
  const y = offset.y + target.rect.y + target.rect.height / 2;
  const mouse = page.mouse;
  switch (target.kind) {
    case 'slider': {
      const from = offset.x + target.rect.x + target.rect.width * (1 - toward);
      const to = offset.x + target.rect.x + target.rect.width * toward;
      await mouse.move(from, y);
      await mouse.down();
      await mouse.move(to, y, {steps: 6});
      await mouse.up();
      return `drag slider to ${Math.round(toward * 100)}%`;
    }
    case 'checkbox':
    case 'input': {
      // A checkbox or radio button is toggled, not typed into.
      const toggled = await inFrame(frame, (id) => {
        const element = document.querySelector(`[data-lp-id="${id}"]`);
        if (!element || !['checkbox', 'radio'].includes(element.type)) return false;
        element.click();
        return true;
      }, target.id).catch(() => false);
      if (toggled) return 'toggle';
      await mouse.click(x, y);
      await page.keyboard.press('ControlOrMeta+A');
      await page.keyboard.type('7');
      await page.keyboard.press('Tab');
      return 'type 7';
    }
    case 'select':
      await mouse.click(x, y);
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      return 'choose next option';
    case 'button':
      await mouse.click(x, y);
      return 'click';
    default: {
      // Pointer events dispatched in the frame: page.mouse does not reach a WebGL canvas in a
      // background tab. A target that follows movement is dragged 40 by 20 CSS pixels; one that
      // only takes clicks is tapped in place (a 3D object gets its click only when the press
      // and the release land on it).
      const rect = target.rect;
      const drags = (target.events ?? []).some((name) => /move|down|drag|touchstart/i.test(name));
      await inFrame(frame, ({cx, cy, drag, id, kind}) => {
        // The inspected element itself when the page names it; a 3D object is reached through
        // its scene canvas at its projected place.
        const named = kind !== 'object3d' ? document.querySelector(`[data-lp-id="${id}"]`) : null;
        const element = named ?? document.elementFromPoint(cx, cy);
        if (!element) return false;
        const fire = (type, dx, dy, buttons) => element.dispatchEvent(new PointerEvent(type, {
          bubbles: true, cancelable: true, composed: true, pointerId: 1, pointerType: 'mouse', isPrimary: true,
          clientX: cx + dx, clientY: cy + dy, buttons,
        }));
        const [ex, ey] = drag ? [40, 20] : [0, 0];
        fire('pointerdown', 0, 0, 1);
        if (drag) for (let step = 1; step <= 6; step++) fire('pointermove', (40 * step) / 6, (20 * step) / 6, 1);
        fire('pointerup', ex, ey, 0);
        element.dispatchEvent(new MouseEvent('click', {bubbles: true, clientX: cx + ex, clientY: cy + ey}));
        return true;
      }, {cx: rect.x + rect.width / 2, cy: rect.y + rect.height / 2, drag: drags, id: target.id, kind: target.kind});
      return drags ? 'drag (in frame)' : 'tap (in frame)';
    }
  }
}

/** Try up to three actions, in kind order, until something that was still before changes:
 * a control can be at its limit (a budget slider with nothing left to give), so one action
 * that changes nothing is not yet a program that ignores input. */
async function probe(page, frame, inspected, capabilities, animated) {
  const candidates = [...inspected]
    .filter((item) => item.rect && item.rect.width > 0 && item.rect.height > 0)
    .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
  const plan = [];
  if (candidates[0]) plan.push([candidates[0], 0.85]);
  if (candidates[0]?.kind === 'slider') plan.push([candidates[0], 0.15]);
  const second = candidates.find((item) => item !== candidates[0]);
  if (second) plan.push([second, 0.85]);
  const tried = [];
  for (const [target, toward] of plan.slice(0, 3)) {
    const before = await inFrame(frame, snapshotInFrame);
    tried.push({kind: target.kind, events: target.events, action: await act(page, frame, target, toward)});
    await page.waitForTimeout(AFTER_MS);
    const fresh = changedKeys(before, await inFrame(frame, snapshotInFrame)).filter((key) => !animated.has(key));
    if (fresh.length) return {tried, changed: fresh.length};
  }
  if (!plan.length && capabilities.includes('keyboard')) {
    const before = await inFrame(frame, snapshotInFrame);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Space');
    tried.push({kind: 'keyboard', action: 'keys ArrowRight Space'});
    await page.waitForTimeout(AFTER_MS);
    const fresh = changedKeys(before, await inFrame(frame, snapshotInFrame)).filter((key) => !animated.has(key));
    return {tried, changed: fresh.length};
  }
  return {tried, changed: 0};
}

const CONFIRM = /^(Confirm|确认)$/, CANCEL = /^(Cancel|取消)$/;

/** For a program whose Host action needs confirmation: find the program control that asks for
 * it, cancel once (the Host must not run the action), ask again and confirm (it must run once).
 * The SDK's bar sits outside the program frame and arms only after 500 ms. */
async function confirmLoop(page, frame, inspected) {
  const offset = await (await frame.frameElement()).boundingBox();
  const calls = () => page.evaluate(() => globalThis.__lpRun?.calls?.length ?? 0);
  const bar = (label) => page.locator('button').filter({hasText: label}).first();
  const press = (target) => page.mouse.click(offset.x + target.rect.x + target.rect.width / 2, offset.y + target.rect.y + target.rect.height / 2);
  const buttons = inspected.filter((item) => item.kind === 'button' && item.rect?.width > 0).slice(0, 6);
  for (const button of buttons) {
    await press(button);
    await page.waitForTimeout(700);
    if (!(await bar(CONFIRM).isVisible().catch(() => false))) continue;
    const before = await calls();
    await bar(CANCEL).click();
    await page.waitForTimeout(500);
    const afterCancel = await calls();
    // The program may move the button after a cancellation (a notice above it, say).
    const moved = (await inFrame(frame, () => globalThis.__lpInspect())).find((item) => item.id === button.id && item.rect?.width > 0);
    await press(moved ?? button);
    await page.waitForTimeout(700);
    if (!(await bar(CONFIRM).isVisible().catch(() => false))) return {asked: true, cancel_ran_action: afterCancel !== before, confirm_ran_action: false, note: 'no bar the second time'};
    await bar(CONFIRM).click();
    await page.waitForTimeout(800);
    return {asked: true, cancel_ran_action: afterCancel !== before, confirm_ran_action: (await calls()) === before + 1};
  }
  return {asked: false};
}

let suffix = '';

const resultFile = (run, outcome) => path.join(run, slug(outcome.model), outcome.scenario, `r${outcome.repeat}`,
  `${outcome.round}${suffix ? `.${suffix}` : ''}.browser.json`);

/** The scenarios this run's models were given, from the run directory. */
function loadScenarios(run, override) {
  const file = override ?? path.join(run, 'scenarios.json');
  if (!fs.existsSync(file)) {
    throw new Error(`${file} does not exist. Runs written before the benchmark kept scenarios.json need --scenarios <the scenario file the run used>.`);
  }
  return JSON.parse(fs.readFileSync(file, 'utf8')).scenarios;
}

/** `job.abandoned` is set when the main loop gave up on this program (time out): from then
 * on this check must not write its result, which the main loop has already recorded. */
async function checkProgram(browser, context, attached, run, site, base, outcome, scenario, job) {
  const folder = path.join(run, slug(outcome.model), outcome.scenario, `r${outcome.repeat}`);
  const result = {model: outcome.model, scenario: outcome.scenario, repeat: outcome.repeat, round: outcome.round, completed: false};
  const address = stageProgram(run, site, outcome);
  result.play = address;
  const shots = path.join(site, 'shots');
  fs.mkdirSync(shots, {recursive: true});
  const shot = (kind) => path.join(shots, `${programName(outcome)}-${kind}.png`);
  const page = await openPage(browser, context, attached);
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error.message || error).slice(0, 500)));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) errors.push(message.text().slice(0, 500));
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && !response.url().endsWith('/favicon.ico')) errors.push(`HTTP ${response.status()} ${response.url().slice(0, 300)}`);
  });
  try {
    // A launched browser gets the phone-sized viewport from its context. An attached one keeps
    // its window: overriding the viewport there leaves the sandboxed program frame, which runs
    // in its own process, laid out at another width than its box.
    const card = page.locator('main');
    const started = Date.now();
    await page.goto(new URL(address, base).href, {waitUntil: 'load'});
    await page.waitForFunction(
      () => ['ready', 'failed', 'stopped'].includes(globalThis.__lpRun?.status),
      null, {timeout: READY_TIMEOUT_MS},
    ).catch(() => {});
    const run0 = await page.evaluate(() => globalThis.__lpRun ?? null);
    result.status = run0?.status ?? 'no_status';
    result.ready_ms = Date.now() - started;
    result.statuses = run0?.statuses ?? [];
    if (result.status !== 'ready') {
      await card.screenshot({path: shot('initial')});
      result.screenshots = [`shots/${programName(outcome)}-initial.png`];
      result.completed = true;
      return result;
    }
    const frame = await programFrame(page);
    await page.waitForTimeout(SETTLE_MS);
    await card.screenshot({path: shot('initial')});
    if (!frame) {
      result.probe = {error: 'no program frame with __lpInspect'};
      result.screenshots = [`shots/${programName(outcome)}-initial.png`];
      result.completed = true;
      return result;
    }
    const idleA = await inFrame(frame, snapshotInFrame);
    await page.waitForTimeout(IDLE_MS);
    const idleB = await inFrame(frame, snapshotInFrame);
    const animated = new Set(changedKeys(idleA, idleB));
    const inspected = await inFrame(frame, () => globalThis.__lpInspect());
    const reportsBefore = await page.evaluate(() => globalThis.__lpRun?.reports?.length ?? 0);
    const acted = await probe(page, frame, inspected, scenario?.capabilities ?? [], animated);
    await card.screenshot({path: shot('after')});
    // A program may answer with a report only (a score shown at the end, say).
    const reported = (await page.evaluate(() => globalThis.__lpRun?.reports?.length ?? 0)) > reportsBefore;
    // Orbiting a 3D view never reaches the program, so a program whose only interactive part is
    // its scene cannot show a change to the page; anything else that changed nothing did not react.
    const onlyWebgl = acted.changed === 0 && !reported && inspected.length > 0 && inspected.every((item) => item.kind === 'scene3d');
    result.probe = {
      tried: acted.tried,
      interactive: inspected.map((item) => item.kind),
      animated_keys: animated.size,
      changed_keys: acted.changed,
      // yes: something that was still before an action changed after it. unknown: the only
      // moving thing is a 3D view, which this probe cannot read.
      reported,
      interacted: acted.changed > 0 || reported ? 'yes' : onlyWebgl ? 'unknown' : 'no',
    };
    // A program bound to Host inputs must follow a change the Host makes.
    const meta = outcome.host_meta_file
      ? JSON.parse(fs.readFileSync(path.join(folder, outcome.host_meta_file), 'utf8')) : null;
    if (Object.values(meta?.actions ?? {}).includes('confirm')) {
      result.confirmation = await confirmLoop(page, frame, await inFrame(frame, () => globalThis.__lpInspect()));
    }
    const numeric = Object.entries(meta?.state?.inputs ?? {}).find(([, value]) => typeof value === 'number');
    if (numeric) {
      const before = await inFrame(frame, snapshotInFrame);
      await page.evaluate(([name, value]) => globalThis.__lpSetInput(name, value), [numeric[0], numeric[1] * 1.5]);
      await page.waitForTimeout(AFTER_MS);
      const followed = changedKeys(before, await inFrame(frame, snapshotInFrame)).filter((key) => !animated.has(key));
      result.host_input = {name: numeric[0], to: numeric[1] * 1.5, followed: followed.length > 0};
    }
    const stats = await inFrame(frame, () => globalThis.__lpStats ?? null);
    if (stats) {
      result.stats = {
        first_paint_ms: stats.firstPaintMs ?? null,
        turns: stats.turns ?? null,
        turn_ms_median: round(median(stats.turnMs ?? [])),
        turn_ms_p95: round(percentile(stats.turnMs ?? [], 95)),
        paint_ms_median: round(median(stats.paintMs ?? [])),
        paint_ms_p95: round(percentile(stats.paintMs ?? [], 95)),
      };
    }
    const run1 = await page.evaluate(() => globalThis.__lpRun ?? null);
    result.final_status = run1?.status ?? null;
    result.reports = (run1?.reports ?? []).slice(0, 20);
    result.action_calls = (run1?.calls ?? []).slice(0, 20);
    result.outputs = (run1?.outputs ?? []).slice(-5);
    result.screenshots = ['initial', 'after'].map((kind) => `shots/${programName(outcome)}-${kind}.png`);
    result.completed = true;
    return result;
  } finally {
    result.errors = errors.slice(0, 20);
    // A check that threw keeps completed: false, so --resume checks the program again.
    if (!job.abandoned) fs.writeFileSync(resultFile(run, outcome), `${JSON.stringify(result, null, 2)}\n`);
    await page.close().catch(() => {});
  }
}

/** The review page: per scenario, each model's runs with screenshots, facts and the
 * must-have checklist (ticks stay in this browser; "export" downloads them). */
function galleryHtml(plan, rows, scenarios, {playable}) {
  const byScenario = new Map(scenarios.map((item) => [item.id, item]));
  const cell = (row) => {
    const shots = (row.browser?.screenshots ?? []).map((name) => `<img loading="lazy" src="${escapeHtml(name)}" alt="">`).join('');
    const stats = row.browser?.stats;
    const facts = [
      `first try ${row.first_status}`,
      row.repaired ? `repair → ${row.final_status}` : '',
      row.browser ? `browser ${row.browser.status}` : 'not rendered',
      row.browser?.probe?.interacted ? `interaction ${row.browser.probe.interacted}` : '',
      stats?.turn_ms_p95 != null ? `turn p95 ${stats.turn_ms_p95} ms` : '',
      `${row.output_tokens} tokens`,
    ].filter(Boolean).map(escapeHtml).join(' · ');
    const play = playable && row.browser?.play ? ` <a href="${escapeHtml(row.browser.play)}" target="_blank">Open</a>` : '';
    const must = (byScenario.get(row.scenario)?.must_have ?? [])
      .map((item, index) => `<label><input type="checkbox" data-key="${escapeHtml(`${row.model}|${row.scenario}|${row.repeat}|${row.round}|${index}`)}"> ${escapeHtml(item)}</label>`).join('');
    return `<div class="run" id="${escapeHtml(`${slug(row.model)}-${row.scenario}-r${row.repeat}-${row.round}`)}"><div class="shots">${shots}</div><p>r${row.repeat}${row.round === 'change' ? ' (change)' : ''}: ${facts}${play}</p><div class="must">${must}</div></div>`;
  };
  const sections = scenarios.map((scenario) => {
    const columns = plan.models.map((model) => {
      const runs = rows.filter((row) => row.model === model && row.scenario === scenario.id);
      return `<td>${runs.map(cell).join('') || '—'}</td>`;
    }).join('');
    return `<tr id="${escapeHtml(scenario.id)}"><th>${scenario.number}. ${escapeHtml(scenario.title)}<br><small>${escapeHtml(scenario.prompt)}</small></th>${columns}</tr>`;
  }).join('\n');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Aegis UI Benchmark ${escapeHtml(plan.run_id)}</title>
<style>body{font:14px system-ui;margin:16px}.wrap{overflow-x:auto}table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:8px;vertical-align:top}th{width:220px;text-align:left}
.shots img{width:180px;margin-right:4px;border:1px solid #eee}.run{margin-bottom:12px}.must label{display:block}small{color:#666;font-weight:normal}</style>
<h1>Aegis UI Benchmark <code>${escapeHtml(plan.run_id)}</code></h1>
<p><button id="export" type="button">Export checked results</button></p>
<div class="wrap"><table><tr><th>Scenario</th>${plan.models.map((model) => `<th>${escapeHtml(model)}</th>`).join('')}</tr>
${sections}</table></div>
<script>
const key='aegis-review-${escapeHtml(plan.run_id)}';let saved={};try{saved=JSON.parse(localStorage.getItem(key)||'{}');}catch{}
document.querySelectorAll('input[data-key]').forEach(box=>{box.checked=!!saved[box.dataset.key];box.addEventListener('change',()=>{saved[box.dataset.key]=box.checked;try{localStorage.setItem(key,JSON.stringify(saved));}catch{}});});
document.getElementById('export').onclick=()=>{const blob=new Blob([JSON.stringify(saved,null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='review.json';a.click();};
</script></html>`;
}

/** site/index.html (playable, served locally) and review/ (one screenshot per run, so a
 * 160-run review stays a small static folder). */
function writeGalleries(run, site, rows, scenarios, tag) {
  const plan = JSON.parse(fs.readFileSync(path.join(run, 'plan.json'), 'utf8'));
  fs.writeFileSync(path.join(site, 'index.html'), galleryHtml(plan, rows, scenarios, {playable: true}));
  const review = path.join(run, tag ? `review-${tag}` : 'review');
  fs.rmSync(review, {recursive: true, force: true});
  fs.mkdirSync(path.join(review, 'shots'), {recursive: true});
  const reviewRows = rows.map((row) => {
    const shots = row.browser?.screenshots ?? [];
    const last = shots.length ? [shots[shots.length - 1]] : [];
    for (const name of last) fs.copyFileSync(path.join(site, name), path.join(review, name));
    return row.browser ? {...row, browser: {...row.browser, screenshots: last}} : row;
  });
  fs.writeFileSync(path.join(review, 'index.html'), galleryHtml(plan, reviewRows, scenarios, {playable: false}));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  suffix = args.tag;
  const named = (base) => (args.tag ? `${base}-${args.tag}` : base);
  if (args.serve) {
    const site = path.join(args.serve, named('site'));
    const server = await serveFolder(site, args.port);
    console.log(`${server.base}  (Ctrl-C to stop)`);
    return;
  }
  const outcomes = JSON.parse(fs.readFileSync(path.join(args.run, `${named('outcomes')}.json`), 'utf8'));
  const scenarios = loadScenarios(args.run, args.scenarios);
  const byId = new Map(scenarios.map((item) => [item.id, item]));
  const chosen = outcomes.filter((item) => item.final_status === 'ok' && item.final_compiled_file)
    .filter((item) => !args.only.length || args.only.some((only) => `${slug(item.model)}/${item.scenario}`.startsWith(only)));
  const site = path.join(args.run, named('site'));
  if (!(args.resume && fs.existsSync(path.join(site, 'run.html')))) exportSite(site);
  const server = await serveFolder(site, args.port);
  const attached = Boolean(args.cdp);
  const browser = attached ? await chromium.connectOverCDP(args.cdp) : await chromium.launch({headless: true});
  const context = attached ? browser.contexts()[0] : await browser.newContext({viewport: VIEWPORT});
  const rows = outcomes.map((item) => ({...item}));
  try {
    for (const outcome of chosen) {
      let browserResult;
      const saved = resultFile(args.run, outcome);
      const previous = args.resume && fs.existsSync(saved) ? JSON.parse(fs.readFileSync(saved, 'utf8')) : null;
      // Only a finished check is kept; a partial one (time out, harness error) is redone.
      if (previous?.completed === true) {
        browserResult = previous;
      } else {
        let timer;
        const job = {abandoned: false};
        try {
          // One program that stops answering must not stop the run.
          browserResult = await Promise.race([
            checkProgram(browser, context, attached, args.run, site, server.base, outcome, byId.get(outcome.scenario), job),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('program_check_timeout')), 90_000); }),
          ]);
        } catch (error) {
          job.abandoned = true;
          browserResult = {model: outcome.model, scenario: outcome.scenario, repeat: outcome.repeat, round: outcome.round,
            status: 'harness_error', error: String(error.message || error).slice(0, 500), completed: false};
          fs.writeFileSync(saved, `${JSON.stringify(browserResult, null, 2)}\n`);
          for (const open of context.pages()) if (open.url().startsWith(server.base)) await open.close().catch(() => {});
        } finally {
          clearTimeout(timer);
        }
      }
      const row = rows.find((item) => item.model === outcome.model && item.scenario === outcome.scenario
        && item.repeat === outcome.repeat && item.round === outcome.round);
      row.browser = browserResult;
      console.log(`${outcome.model} ${outcome.scenario} r${outcome.repeat} ${outcome.round}: ${browserResult.status}`
        + (browserResult.probe ? ` · interaction ${browserResult.probe.interacted}` : ''));
    }
  } finally {
    // An attached browser is not ours: only the tabs this run opened were closed, one by one.
    if (!attached) await browser.close().catch(() => {});
    server.close();
  }
  fs.writeFileSync(path.join(args.run, `${named('browser')}.json`), `${JSON.stringify(rows.filter((row) => row.browser), null, 2)}\n`);
  writeGalleries(args.run, site, rows, scenarios, args.tag);
  const rendered = rows.filter((row) => row.browser);
  const ready = rendered.filter((row) => row.browser.status === 'ready').length;
  const interacted = rendered.filter((row) => row.browser.probe?.interacted === 'yes').length;
  console.log(`Rendered ${rendered.length}: ready ${ready}, interaction seen ${interacted}.`);
  console.log(`Gallery (playable): node scripts/benchmark-browser.mjs --serve ${args.run}${args.tag ? ` --tag ${args.tag}` : ''}; for an Artifact: ${path.join(args.run, named('review'))}`);
  // The CDP connection of an attached browser would keep the process alive.
  if (attached) process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
