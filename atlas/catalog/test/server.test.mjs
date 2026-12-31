import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createLabServer, isLoopback, parsePublicOrigins, unquoteCookie } from '../server/server.mjs';
import { catalogRoot, loadSourceManifest } from '../tools/source-catalog.mjs';

// Every registered component is listed.
const ALL = 69;
// The components generation produces: the Chat Widget list, which holds the 24 Report ones,
// and the LP-MDX list.
const USED = 40;

async function start(t, root = catalogRoot, options = {}) {
  const errors = [];
  const server = createLabServer({ root, ...options, onError: error => errors.push(error) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base, errors, get: route => fetch(base + route) };
}
function sourceFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-lab-api-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manifest = loadSourceManifest();
  const files = new Set(['sources.json', ...manifest.sourceManifests, ...manifest.browseSourceFiles, 'assets/manifest.json',
    manifest.navigation, manifest.widget, ...manifest.components]);
  for (const file of manifest.components) for (const example of JSON.parse(fs.readFileSync(path.join(catalogRoot, file))).examples) {
    files.add(example.htmlFile); if (example.previewHtmlFile) files.add(example.previewHtmlFile);
  }
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.copyFileSync(path.join(catalogRoot, file), path.join(root, file));
  }
  return { root, manifest };
}

// Use real HTTP requests so routing, headers and serialization are covered together.
test('bootstrap is metadata only; component details load separately', async t => {
  const { get } = await start(t);
  const response = await get('/api/lab/bootstrap');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const data = await response.json();
  // Layouts, samples, patterns, page formats, styles and assets left the Lab on 2026-09-19.
  // The Widget primitive groups were retired on 2026-09-30; the list groups by componentType or cluster.
  assert.deepEqual(Object.keys(data).sort(), ['clusters', 'components', 'navigation', 'schemaVersion']);
  assert.equal(data.schemaVersion, 'atlas-lab-v2');
  assert.equal(data.components.length, ALL);
  const types = data.navigation.componentTypes.map(type => type.id);
  assert.deepEqual(types, ['controls', 'layout', 'typography', 'content', 'blocks']);
  assert.ok(data.components.every(item => types.includes(item.componentType)));
  assert.ok(data.clusters.every(cluster => cluster.label.zh && cluster.label.en && !('title' in cluster)));
  // Each destination's list rides along, so the page can mark where a component is available.
  assert.ok(data.navigation.destinations.every(item => item.componentRefs.length > 0));
  assert.ok(data.components.every(item => !('demos' in item) && !('contract' in item)));
  const component = await (await get('/api/lab/components/S14')).json();
  const iconExample = await (await get('/api/lab/components/S26')).json();
  assert.ok(iconExample.demos[0].html.includes('<svg'));
  assert.ok(!iconExample.demos[0].html.includes('<!-- atlas-icon'));
  assert.equal(component.id, 'S14');
  assert.ok(component.contract.properties);
  const components = await (await get('/api/lab/components')).json();
  assert.equal(components.length, ALL);
  assert.ok(components.every(item => item.demos.length === 1));
  assert.equal(components.find(item => item.id === 'S14').id, component.id);
});

test('the service has no page of its own; demo stylesheets, live CSS and assets keep their URLs', async t => {
  const { get } = await start(t);
  // The pages are the Playground's /atlas/; the old Lab page and its scripts are gone.
  for (const route of ['/', '/index.html', '/lab/', '/lab/index.html']) {
    const response = await get(route);
    assert.equal(response.status, 404, route);
    const body = await response.json();
    assert.equal(body.error.code, 'no_page');
    assert.match(body.error.message, /\/atlas\//);
  }
  for (const route of ['/lab/app.js', '/lab/shell.css', '/lab/locale.mjs', '/lab/browse-navigation.mjs', '/lab/browse-navigation.ts', '/lab/package.json', '/generated/icons.js', '/generated/tokens.css']) {
    assert.equal((await get(route)).status, 404, route);
  }
  for (const [file, type] of [['/assets/favicon.svg', 'image/svg'], ['/assets/phone-system-bar.svg', 'image/svg'], ['/assets/android-pixel-10-pro-system-bar.svg', 'image/svg'], ['/lab/fonts.css', 'text/css'], ['/lab/demo.css', 'text/css'], ['/generated/packs.css', 'text/css']]) {
    const response = await get(file);
    assert.equal(response.status, 200, file);
    assert.ok(response.headers.get('content-type').startsWith(type));
  }
  assert.equal((await (await get('/api/lab/health')).json()).service, 'atlas-lab');
  for (const cssPath of ['/lab/demo.css', '/lab/fonts.css']) {
    const css = await (await get(cssPath)).text();
    for (const match of css.matchAll(/url\(['"]?([^'"()]+)['"]?\)/g)) {
      if (match[1].startsWith('data:')) continue;
      const assetPath = new URL(match[1], 'http://localhost' + cssPath).pathname;
      assert.equal((await get(assetPath)).status, 200, `${cssPath}: ${assetPath}`);
    }
  }
});

test('the style endpoint serves the checked-in Foundation artifact', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-foundation-style-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const generatedCss = path.join(root, 'packs.css');
  fs.writeFileSync(generatedCss, '/* generated Foundation artifact */\n:root { --lp-test: 1; }\n');
  const { get } = await start(t, catalogRoot, { foundationPacksCss: generatedCss });

  const response = await get('/generated/packs.css');
  assert.equal(response.status, 200);
  assert.equal(await response.text(), fs.readFileSync(generatedCss, 'utf8'));
});

test('unknown resources, private source files and writes have explicit HTTP errors', async t => {
  const { get, base } = await start(t);
  for (const route of ['/api/lab/components/S999', '/api/lab/layouts', '/api/lab/layouts/MAG-01', '/lab/sample-runtime.js', '/api/missing', '/sources.json', '/server/server.mjs', '/tools/source-catalog.mjs', '/generated/catalog-extension.json', '/assets/', '/.env']) {
    const response = await get(route);
    assert.equal(response.status, 404, route);
    assert.equal((await response.json()).error.code, 'not_found');
  }
  const post = await fetch(base + '/api/lab/components', { method: 'POST', body: '{}' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET, HEAD');
  const head = await fetch(base + '/api/lab/bootstrap', { method: 'HEAD' });
  assert.equal(head.status, 200); assert.equal(await head.text(), '');
  assert.ok(Number(head.headers.get('content-length')) > 0);
  const foreign = await fetch(base + '/api/lab/bootstrap', { headers: { Origin: 'https://example.com' } });
  assert.equal(foreign.status, 403);
});

test('reference docs and the Foundation props schema load only with a component detail', async t => {
  const { get } = await start(t);
  const bootstrap = await (await get('/api/lab/bootstrap')).json();
  const list = await (await get('/api/lab/components')).json();
  assert.ok([...bootstrap.components, ...list].every(item => !('docs' in item) && !('foundationSchema' in item)));
  const chip = await (await get('/api/lab/components/M7')).json();
  assert.ok(chip.docs.usage.components.length);
  // Foundation owns these; the page reads types, values and required from them as served.
  assert.deepEqual(chip.foundationSchema.required, ['label', 'tone']);
  assert.ok(chip.foundationSchema.properties.tone.anyOf[0].enum.includes('default'));
  const table = await (await get('/api/lab/components/S19')).json();
  assert.ok(table.docs && table.contract && !('foundationSchema' in table));
});

test('a missing Foundation catalog is a source error, not a page without types', async t => {
  const errors = [];
  const server = createLabServer({ foundationCatalog: '/nonexistent/base-catalog.json', onError: error => errors.push(error) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/lab/components/M7`);
  assert.equal(response.status, 500);
  assert.equal(errors.length, 1);
});

test('raw traversal and foreign Host cannot read local files', async t => {
  const { base } = await start(t);
  async function raw(route, headers = {}) {
    return new Promise((resolve, reject) => {
      const request = http.get(base, { path: route, headers }, response => {
        response.resume(); response.on('end', () => resolve(response.statusCode));
      }); request.on('error', reject);
    });
  }
  assert.equal(await raw('/assets/%2e%2e/sources.json'), 404);
  assert.equal(await raw('/assets/%2eenv'), 404);
  assert.equal(await raw('/api/lab/health', { Host: 'example.com' }), 403);
});

test('source edits and malformed-source recovery need neither export nor restart', async t => {
  const { root, manifest } = sourceFixture(t);
  const { get, errors } = await start(t, root);
  const file = path.join(root, manifest.components.find(file => file.includes('MetricStrip')));
  const original = fs.readFileSync(file, 'utf8');
  const value = JSON.parse(original);
  value.desc = 'Changed in the business source';
  fs.writeFileSync(file, JSON.stringify(value));
  assert.equal((await (await get('/api/lab/components/S14')).json()).desc, value.desc);
  fs.writeFileSync(file, '{invalid JSON');
  const failed = await get('/api/lab/bootstrap');
  assert.equal(failed.status, 500);
  assert.equal((await failed.json()).error.code, 'source_unavailable');
  assert.equal(errors.length, 1);
  fs.writeFileSync(file, original);
  assert.equal((await get('/api/lab/bootstrap')).status, 200);
  const exampleFile = path.join(root, value.examples[0].htmlFile);
  fs.appendFileSync(exampleFile, '\n<p>Live example edit</p>');
  assert.match((await (await get('/api/lab/components/S14')).json()).demos[0].html, /Live example edit/);
});

test('registered symlinks cannot expose files outside the catalog', async t => {
  const { root } = sourceFixture(t);
  const outside = path.join(path.dirname(root), path.basename(root) + '-private.txt');
  fs.writeFileSync(outside, 'not public'); t.after(() => fs.rmSync(outside));
  fs.symlinkSync(outside, path.join(root, 'assets/escape.txt'));
  const file = path.join(root, 'assets/manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file));
  manifest.assets.push({ path: 'assets/escape.txt' }); fs.writeFileSync(file, JSON.stringify(manifest));
  const { get } = await start(t, root);
  assert.equal((await get('/assets/escape.txt')).status, 404);
});

test('workspace document navigation is allowed without opening cross-origin API reads', async t => {
  const { base } = await start(t);
  const headers = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', Referer: 'http://127.0.0.1:5175/playground' };
  // A document request never opens the API either; there is no page to navigate to.
  for (const route of ['/', '/atlas-lab/']) {
    const response = await fetch(base + route, { headers });
    assert.equal(response.status, 404);
  }
  for (const route of ['/api/lab/bootstrap', '/atlas-lab/api/lab/bootstrap']) {
    const response = await fetch(base + route, { headers: { 'Sec-Fetch-Site': 'cross-site', Origin: 'http://127.0.0.1:5175' } });
    assert.equal(response.status, 403);
  }
});

test('the /atlas-lab mount preserves API, stylesheet and nested asset URLs behind the workspace proxy', async t => {
  const { base, get } = await start(t);
  for (const route of ['/atlas-lab/lab/demo.css', '/atlas-lab/lab/fonts.css', '/atlas-lab/generated/packs.css', '/atlas-lab/assets/favicon.svg', '/atlas-lab/assets/phone-frame.svg']) {
    assert.equal((await get(route)).status, 200, route);
  }
  // Vite preserves the browser-facing Host so same-origin POST/GET semantics do not change.
  const forwarded = await new Promise((resolve, reject) => {
    http.get(base + '/atlas-lab/api/lab/bootstrap', { headers: { Host: 'localhost:5175', Origin: 'http://localhost:5175' } }, response => {
      let body = ''; response.setEncoding('utf8'); response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, data: JSON.parse(body) }));
    }).on('error', reject);
  });
  assert.equal(forwarded.status, 200);
  assert.equal(forwarded.data.components.length, ALL);
});

test('a hosted deployment serves its configured public origin and nothing else', async t => {
  const { base } = await start(t, catalogRoot, { publicOrigins: parsePublicOrigins('https://app.example.com') });
  async function read(route, headers) {
    return new Promise((resolve, reject) => {
      http.get(base + route, { headers }, response => {
        response.resume(); response.on('end', () => resolve(response.statusCode));
      }).on('error', reject);
    });
  }
  // The proxy forwards the browser-facing Host; the page reads with the matching https Origin.
  assert.equal(await read('/atlas-lab/api/lab/bootstrap', { Host: 'app.example.com' }), 200);
  assert.equal(await read('/atlas-lab/api/lab/bootstrap', { Host: 'app.example.com', Origin: 'https://app.example.com', 'Sec-Fetch-Site': 'same-origin' }), 200);
  assert.equal(await read('/atlas-lab/lab/demo.css', { Host: 'app.example.com' }), 200);
  // Same host over plain http, another site, or a host nobody configured stay refused.
  assert.equal(await read('/atlas-lab/api/lab/bootstrap', { Host: 'app.example.com', Origin: 'http://app.example.com' }), 403);
  assert.equal(await read('/atlas-lab/api/lab/bootstrap', { Host: 'app.example.com', Origin: 'https://evil.example' }), 403);
  assert.equal(await read('/api/lab/health', { Host: 'atlas.example.com' }), 403);
  // Loopback keeps working for local development and container health checks.
  assert.equal(await read('/api/lab/health', { Host: '127.0.0.1:8123' }), 200);
});

test('public origins must be bare https origins', () => {
  assert.deepEqual([...parsePublicOrigins(' https://app.example.com , https://b.example.com:8443/ ')],
    [['app.example.com', 'https://app.example.com'], ['b.example.com:8443', 'https://b.example.com:8443']]);
  assert.equal(parsePublicOrigins('').size, 0);
  for (const bad of ['http://app.example.com', 'https://app.example.com/atlas', 'app.example.com']) {
    assert.throws(() => parsePublicOrigins(bad), bad);
  }
});

const usedIdsOf = data => new Set(data.navigation.destinations.filter(item => item.id !== 'all').flatMap(item => item.componentRefs));
// Every catalogue read the page makes, plus an unknown one.
const DATA_ROUTES = ['/api/lab/bootstrap', '/api/lab/components', '/api/lab/components/M1', '/api/lab/components/S999', '/api/lab/layouts', '/atlas-lab/api/lab/bootstrap'];
// The demo styles and assets; the Playground's native previews load the status bars and the phone frame.
const ASSET_ROUTES = ['/assets/phone-system-bar.svg', '/atlas-lab/assets/android-pixel-10-pro-system-bar.svg', '/atlas-lab/assets/phone-frame.svg', '/generated/packs.css', '/lab/demo.css', '/lab/fonts.css'];
const SERVER = fileURLToPath(new URL('../server/server.mjs', import.meta.url));

/** Asserts that `response` is the service's refusal with this status and code. */
async function refused(response, status, code, label) {
  assert.equal(response.status, status, label);
  const body = await response.json();
  assert.deepEqual(Object.keys(body), ['error'], label);
  assert.equal(body.error.code, code, label);
  assert.ok(body.error.message, label);
}

test('every component is listed, the ones generation never produces marked used: false', async t => {
  const { get } = await start(t);
  const data = await (await get('/api/lab/bootstrap')).json();
  const used = usedIdsOf(data);
  assert.equal(used.size, USED);
  assert.equal(data.components.length, ALL);
  for (const item of data.components) assert.equal(item.used, used.has(item.id) ? undefined : false, item.id);
  assert.equal(data.components.filter(item => item.used === false).length, ALL - USED);
  assert.equal(data.navigation.destinations.find(item => item.id === 'all').componentRefs.length, ALL);
  assert.equal(data.clusters.length, 6);
  const list = await (await get('/api/lab/components')).json();
  assert.equal(list.length, ALL);
  assert.equal(list.find(item => item.id === 'S33').used, false);
  assert.equal(list.find(item => item.id === 'S33').deprecated, true);
  const pager = await (await get('/api/lab/components/M11')).json();
  assert.equal(pager.used, false);
  assert.ok(!('deprecated' in pager));
  assert.ok(pager.foundationSchema);
  assert.ok(!('used' in await (await get('/api/lab/components/M1')).json()));
});

test('with a token, every read but the health check needs it as a Bearer header or the studio cookie', async t => {
  const { base } = await start(t, catalogRoot, { token: 'studio-secret' });
  const as = headers => route => fetch(base + route, { headers });
  // Missing, wrong, a prefix of it, or in another cookie: all refused alike, before routing.
  const strangers = [{}, { Authorization: 'Bearer wrong' }, { Authorization: 'Bearer studio-secre' }, { Authorization: 'studio-secret' },
    { Cookie: 'lp_studio_token=wrong' }, { Cookie: 'lp_console_session=studio-secret' }];
  for (const headers of strangers) {
    for (const route of [...DATA_ROUTES, ...ASSET_ROUTES]) await refused(await as(headers)(route), 401, 'token_required', `${JSON.stringify(headers)} ${route}`);
  }
  const head = await fetch(base + '/api/lab/bootstrap', { method: 'HEAD' });
  assert.equal(head.status, 401);
  assert.equal(await head.text(), '');
  // The health check stays open for container probes.
  assert.equal((await as({})('/api/lab/health')).status, 200);
  for (const headers of [{ Authorization: 'Bearer studio-secret' }, { Authorization: 'bearer  studio-secret ' }, { Cookie: 'theme=dark; lp_studio_token=studio-secret' }]) {
    const data = await (await as(headers)('/api/lab/bootstrap')).json();
    assert.equal(data.components.length, ALL, JSON.stringify(headers));
    for (const route of ASSET_ROUTES) assert.equal((await as(headers)(route)).status, 200, `${JSON.stringify(headers)} ${route}`);
  }
});

test('the studio cookie is read as the Playground service writes it, quoted by SimpleCookie', async t => {
  // Starlette sets the cookie through Python's http.cookies: `/`, `=` and `,` make it quote the
  // value and write `,` as `\054` (python3 -c "from http.cookies import SimpleCookie; ...").
  const token = 'abc/def=,x';
  const { base } = await start(t, catalogRoot, { token });
  const as = cookie => fetch(base + '/api/lab/bootstrap', { headers: { Cookie: cookie } });
  for (const cookie of ['lp_studio_token="abc/def=\\054x"', 'theme=dark; lp_studio_token="abc/def=\\054x"', 'lp_studio_token=abc/def=,x']) {
    assert.equal((await as(cookie)).status, 200, cookie);
  }
  for (const cookie of ['lp_studio_token="abc/def=\\054y"', 'lp_studio_token="abc/def=\\054x', 'lp_studio_token=abc/def=\\054x']) {
    await refused(await as(cookie), 401, 'token_required', cookie);
  }
});

test('cookie values are unquoted the way SimpleCookie reads them', () => {
  assert.equal(unquoteCookie('"abc/def=\\054x"'), 'abc/def=,x');
  assert.equal(unquoteCookie('"a b\\"c\\\\d\\073e"'), 'a b"c\\d;e');
  assert.equal(unquoteCookie('"x\\351"'), 'xé');
  for (const raw of ['plain-token_1.2', '"', '"half', 'half"', 'a\\054b']) assert.equal(unquoteCookie(raw), raw, raw);
});

test('without a token, loopback reads need nothing', async t => {
  const { get } = await start(t);
  assert.equal((await get('/api/lab/bootstrap')).status, 200);
  for (const route of ASSET_ROUTES) assert.equal((await get(route)).status, 200, route);
});

test('only loopback listen addresses count as this machine', () => {
  for (const host of ['127.0.0.1', '127.0.1.1', 'localhost', '::1', '[::1]', 'LOCALHOST']) assert.equal(isLoopback(host), true, host);
  for (const host of ['0.0.0.0', '::', '192.168.1.20', '10.0.0.2', 'atlas.example.com', '127.example.com', '']) assert.equal(isLoopback(host), false, host);
});

test('listening beyond loopback without LITTLEPRESS_TOKEN refuses to start', async () => {
  const env = { ...process.env, LITTLEPRESS_ATLAS_LAB_LISTEN_HOST: '0.0.0.0' };
  delete env.LITTLEPRESS_TOKEN;
  for (const token of [undefined, '  ']) {
    if (token !== undefined) env.LITTLEPRESS_TOKEN = token;
    const error = await promisify(execFile)(process.execPath, [SERVER, '8123'], { env, timeout: 10_000 }).then(() => null, failure => failure);
    assert.ok(error, 'the server started');
    assert.equal(error.code, 1);
    assert.match(error.stderr, /LITTLEPRESS_TOKEN/);
  }
});

test('started through a symlinked path, the server still runs its checks instead of exiting quietly', async t => {
  // macOS /tmp is /private/tmp: the path on the command line need not be the module's real path.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-lab-link-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const link = path.join(dir, 'server.mjs');
  fs.symlinkSync(SERVER, link);
  const env = { ...process.env, LITTLEPRESS_ATLAS_LAB_LISTEN_HOST: '0.0.0.0' };
  delete env.LITTLEPRESS_TOKEN;
  const error = await promisify(execFile)(process.execPath, [link, '8123'], { env, timeout: 10_000 }).then(() => null, failure => failure);
  assert.ok(error, 'the server exited 0 without starting');
  assert.equal(error.code, 1);
  assert.match(error.stderr, /LITTLEPRESS_TOKEN/);
});
