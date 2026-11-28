/**
 * Read-only Atlas Lab HTTP adapter over business-owned sources. It serves data and the
 * stylesheets component demos need; the pages that show them are the Playground's /atlas/ page
 * (playground/web/src/atlas), which reads this service through /atlas-lab/. By default it
 * listens on and answers loopback hosts only; a deployment names its public origins explicitly.
 * Bound to any other address it requires the studio token (LITTLEPRESS_TOKEN) on every request
 * but the health check.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogRoot, loadBusinessSources } from '../tools/source-catalog.mjs';

// The stylesheets a component demo needs besides packs.css: the demo vocabulary (lp-*) and the
// embedded fonts. Their url()s point at registered assets.
const WEB_FILES = new Set(['lab/demo.css', 'lab/fonts.css']);
// Foundation owns the base component schemas; the detail page reads a foundation record's
// property types, allowed values and required list from this versioned contract, never
// from a copy in Atlas.
const FOUNDATION_CATALOG = fileURLToPath(new URL('../../../ui-foundation/surface/contracts/catalog/base-catalog.json', import.meta.url));
const FOUNDATION_ICON_ASSETS = fileURLToPath(new URL('../../../ui-foundation/surface/contracts/catalog/generated/icon-assets.json', import.meta.url));
const FOUNDATION_PACKS_CSS = fileURLToPath(new URL('../../../ui-foundation/surface/contracts/catalog/generated/packs.css', import.meta.url));
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
};

class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const notFound = () => new HttpError(404, 'not_found', 'Entry not found; choose another item from navigation.');
const noPage = () => new HttpError(404, 'no_page', 'This service only serves Atlas data. Open /atlas/ in Playground for the UI.');

/** The cookie the Playground service sets after `POST /api/studio/unlock`; same name, same token. */
export const TOKEN_COOKIE = 'lp_studio_token';

/** Whether a listen address is this machine only; anything else needs the token. */
export function isLoopback(host) {
  const name = String(host ?? '').replace(/^\[|\]$/g, '').toLowerCase();
  if (name === 'localhost' || name === '::1') return true;
  return net.isIPv4(name) && name.startsWith('127.');
}

/**
 * A cookie value as Python's `http.cookies` (which Starlette uses) wrote it, unquoted the same way
 * `SimpleCookie` reads it back: a value with characters such as `/`, `=`, `,` or a space is sent
 * in double quotes, with `\ooo` octal escapes and `\"`, `\\` inside.
 */
export function unquoteCookie(value) {
  if (value.length < 2 || !value.startsWith('"') || !value.endsWith('"')) return value;
  return value.slice(1, -1).replace(/\\(?:([0-3][0-7][0-7])|(.))/gs,
    (_, octal, char) => (octal ? String.fromCharCode(parseInt(octal, 8)) : char));
}

function cookieValue(header, name) {
  for (const part of String(header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return unquoteCookie(part.slice(at + 1).trim());
  }
  return null;
}

/**
 * Whether a request carries the token, as `Authorization: Bearer` or the studio cookie. Both
 * sides are hashed first, so the comparison takes the same time whatever the lengths.
 */
function hasToken(req, token) {
  const digest = value => createHash('sha256').update(value).digest();
  const expected = digest(token);
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '')?.[1]?.trim();
  return [bearer, cookieValue(req.headers.cookie, TOKEN_COOKIE)]
    .some(value => Boolean(value) && timingSafeEqual(digest(value), expected));
}

function readFile(root, relative) {
  if (path.isAbsolute(relative) || relative.split('/').some(part => part === '..' || part.startsWith('.'))) throw notFound();
  const file = fs.realpathSync(path.join(root, relative));
  if (!file.startsWith(fs.realpathSync(root) + path.sep) || !fs.statSync(file).isFile()) throw notFound();
  return fs.readFileSync(file);
}
function readJson(root, relative) { return JSON.parse(readFile(root, relative).toString()); }
function iconRenderer() {
  const assets = JSON.parse(fs.readFileSync(FOUNDATION_ICON_ASSETS, 'utf8'));
  const markup = new Map(assets.icons.map(icon => [icon.name, icon.markup]));
  return (name, options = {}) => {
    const source = markup.get(name);
    if (!source) return '';
    const size = Number(options.size || 16);
    return source.replace('width="16" height="16"', `width="${size}" height="${size}"`);
  };
}
/**
 * The components generation can produce: every one a browse destination lists (the Chat Widget
 * list, which holds every Report one too). It is generation-core's `GENERATED_COMPONENTS`, the
 * set `GET /v1/catalogs` lists; flow/README.md says how the lists are checked against it.
 */
function usedIds(data) {
  return new Set(data.LP_NAVIGATION.destinations.filter(item => item.id !== 'all').flatMap(item => item.componentRefs));
}

/** Every component is listed; the ones generation never produces carry `used: false`. */
function marker(data) {
  const used = usedIds(data);
  return (record) => (used.has(record.id) ? record : { ...record, used: false });
}

function components(data) {
  const mark = marker(data);
  // Lists stay light: the contract and the reference page only matter on the detail page.
  return data.LP_CLUSTERS.flatMap(cluster => data.LP_DATA[cluster.key] || [])
    .map(({ contract, docs, ...record }) => mark(record));
}
function foundationSchema(file, name) {
  const component = JSON.parse(fs.readFileSync(file, 'utf8')).components.find(item => item.wire_name === name);
  return component ? component.props_schema : null;
}
const wireName = (record) => `${record.family || record.name}_${record.family ? record.name : 'Default'}`;

function bootstrap(data) {
  const records = components(data).map(({ demos, ...record }) => record);
  const has = (field, value) => records.some(record => record[field] === value);
  const navigation = data.LP_NAVIGATION;
  return {
    schemaVersion: 'atlas-lab-v2',
    components: records,
    // Groups and types without a component are left out.
    clusters: data.LP_CLUSTERS.filter(cluster => has('cluster', cluster.key)),
    navigation: {
      ...navigation,
      componentTypes: navigation.componentTypes.filter(type => has('componentType', type.id)),
    },
  };
}
/**
 * The public origins a hosted deployment serves the Lab from, keyed by the Host header a
 * reverse proxy forwards for each. Only https origins without a path qualify: a typo should
 * fail at startup, not open the service under an unintended name.
 */
export function parsePublicOrigins(value = '') {
  const origins = new Map();
  for (const entry of value.split(',').map(item => item.trim()).filter(Boolean)) {
    let url;
    try { url = new URL(entry); } catch { throw new Error(`Not a URL: ${entry}`); }
    if (url.protocol !== 'https:' || url.origin !== entry.replace(/\/$/, '')) {
      throw new Error(`Public origins must look like https://host[:port]: ${entry}`);
    }
    origins.set(url.host, url.origin);
  }
  return origins;
}

/** The origin a same-origin read must come from, or null when this Host is not served. */
function servedOrigin(hostHeader, publicOrigins) {
  const host = new URL(`http://${hostHeader || ''}`);
  if (['localhost', '127.0.0.1'].includes(host.hostname)) return host.origin;
  return publicOrigins.get(host.host) ?? null;
}

function registeredFiles(root) {
  return new Set(readJson(root, 'assets/manifest.json').assets.map(asset => asset.path));
}

/**
 * Create an unbound server; tests bind an ephemeral loopback port. With a `token`, every request
 * but the health check must carry it (`hasToken`); the command line passes one whenever it
 * listens beyond loopback.
 */
export function createLabServer({
  root = catalogRoot,
  foundationCatalog = FOUNDATION_CATALOG,
  foundationPacksCss = FOUNDATION_PACKS_CSS,
  publicOrigins = new Map(),
  token = null,
  onError = console.error,
} = {}) {
  return http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, must-revalidate');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const send = (status, value, type = 'application/json; charset=utf-8') => {
      const body = Buffer.isBuffer(value) ? value : Buffer.from(type.startsWith('application/json') ? JSON.stringify(value) : value);
      res.writeHead(status, { 'Content-Type': type, 'Content-Length': body.length });
      res.end(req.method === 'HEAD' ? undefined : body);
    };
    try {
      const origin = servedOrigin(req.headers.host, publicOrigins);
      if (origin === null) throw new HttpError(403, 'local_only', 'Atlas Lab only accepts requests from localhost or configured public origins.');
      const host = new URL(origin);
      if (!['GET', 'HEAD'].includes(req.method)) {
        res.setHeader('Allow', 'GET, HEAD');
        throw new HttpError(405, 'read_only', 'Atlas Lab is read-only.');
      }
      // Check the raw path before URL normalization removes dot segments.
      const rawPath = decodeURIComponent(req.url.split('?')[0]);
      if (!rawPath.startsWith('/') || rawPath.includes('\\') || rawPath.split('/').some(part => part === '..' || part.startsWith('.'))) throw notFound();
      const incomingPath = new URL(req.url, host).pathname;
      const mount = incomingPath.startsWith('/atlas-lab/') ? '/atlas-lab' : '';
      const pathname = incomingPath.slice(mount.length);
      // Document navigation between workspaces is allowed; only API reads require same origin.
      if (pathname.startsWith('/api/') && (
        (req.headers.origin && req.headers.origin !== origin) || req.headers['sec-fetch-site'] === 'cross-site'
      )) throw new HttpError(403, 'same_origin_only', 'Read Atlas API data from the Atlas Lab page.');
      if (pathname === '/api/lab/health') return send(200, { service: 'atlas-lab', apiVersion: 1 });
      // Checked before routing, so a request without the token learns nothing else.
      if (token && !hasToken(req, token)) throw new HttpError(401, 'token_required', 'Provide the Playground token (LITTLEPRESS_TOKEN).');
      if (pathname.startsWith('/api/')) {
        if (!pathname.startsWith('/api/lab/')) throw notFound();
        const match = /^\/api\/lab\/(bootstrap|components)(?:\/([^/]+))?$/.exec(pathname);
        if (!match || (match[1] === 'bootstrap' && match[2])) throw notFound();
        const id = match[2] && decodeURIComponent(match[2]);
        const isComponent = match[1] === 'components';
        const data = loadBusinessSources(root, isComponent ? iconRenderer() : null, {
          exampleMode: isComponent ? (id ? 'all' : 'preview') : 'none', componentId: id,
        });
        if (match[1] === 'bootstrap') return send(200, bootstrap(data));
        if (!id) return send(200, components(data));
        const found = Object.values(data.LP_DATA).flat().find(item => item.id === id);
        if (!found) throw notFound();
        const record = marker(data)(found);
        if (record.role === 'foundation') {
          const schema = foundationSchema(foundationCatalog, wireName(record));
          return send(200, schema ? { ...record, foundationSchema: schema } : record);
        }
        return send(200, record);
      }
      if (['', '/', '/index.html', '/lab/', '/lab/index.html'].includes(pathname)) throw noPage();
      if (pathname === '/generated/packs.css') {
        return send(200, fs.readFileSync(foundationPacksCss), MIME['.css']);
      }
      const relative = decodeURIComponent(pathname).slice(1);
      if (!WEB_FILES.has(relative) && !registeredFiles(root).has(relative)) throw notFound();
      try {
        return send(200, readFile(root, relative), MIME[path.extname(relative)] || 'application/octet-stream');
      } catch (error) {
        if (error.code === 'ENOENT') throw notFound();
        throw error;
      }
    } catch (error) {
      if (error instanceof URIError) error = notFound();
      if (error instanceof HttpError) return send(error.status, { error: { code: error.code, message: error.message } });
      onError(error);
      return send(500, { error: { code: 'source_unavailable', message: 'Atlas data is temporarily unavailable. Check the server logs, fix the source files, and retry.' } });
    }
  });
}

/**
 * Whether this file is the program being run. Both sides are real paths, so a start through a
 * symlinked path (macOS `/tmp` is `/private/tmp`) still runs it instead of exiting quietly.
 */
function isMain() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  const port = Number(process.argv[2] || 8123);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('Port must be an integer from 1 to 65535.'); process.exit(1);
  }
  // A container listens on every interface and names the origins its proxy serves; a local
  // run keeps the loopback defaults.
  const listenHost = process.env.LITTLEPRESS_ATLAS_LAB_LISTEN_HOST || '127.0.0.1';
  let publicOrigins;
  try {
    publicOrigins = parsePublicOrigins(process.env.LITTLEPRESS_ATLAS_LAB_PUBLIC_ORIGINS);
  } catch (error) {
    console.error(`LITTLEPRESS_ATLAS_LAB_PUBLIC_ORIGINS: ${error.message}`); process.exit(1);
  }
  // Other machines can reach a non-loopback address, so it is only served with the token.
  const token = (process.env.LITTLEPRESS_TOKEN ?? '').trim() || null;
  if (!isLoopback(listenHost) && !token) {
    console.error(`Atlas listens on ${listenHost}, which other machines can reach: set LITTLEPRESS_TOKEN, or listen on 127.0.0.1.`);
    process.exit(1);
  }
  // The same floor as the API and the Playground service: a guessable token is no token.
  if (!isLoopback(listenHost) && token.length < 16) {
    console.error('LITTLEPRESS_TOKEN must be at least 16 characters.');
    process.exit(1);
  }
  const server = createLabServer({ publicOrigins, token: isLoopback(listenHost) ? null : token });
  server.on('error', error => { console.error(error.message); process.exitCode = 1; });
  // Data only: the catalogue page itself is the Playground's /atlas/.
  server.listen(port, listenHost, () => console.log(`Atlas data service: http://${listenHost}:${port}/api/lab/health`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
    server.close(); server.closeAllConnections();
  });
}
