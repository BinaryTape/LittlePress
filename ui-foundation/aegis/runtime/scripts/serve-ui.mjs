// Serves the run page for one compiled program, or exports the page and the runtime as
// static files:
//   node scripts/serve-ui.mjs --program <compiled.js> [--meta <meta.json>] [--port N] [--runtime-version 2.3.0] [--scene-scripts]
//   node scripts/serve-ui.mjs --static-out <dir>
// The first line on stdout is the address to open. Build the package first.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = name => { const index = args.indexOf(name); return index < 0 ? undefined : args[index + 1]; };
// `--runtime-version 2.3.0` serves a versioned runtime folder; without it, the frozen 2.0.0 default.
const runtimeVersion = process.argv.includes('--runtime-version') ? process.argv[process.argv.indexOf('--runtime-version') + 1] : '';
if (runtimeVersion && !/^\d+\.\d+\.\d+$/.test(runtimeVersion)) throw new Error('--runtime-version takes a version such as 2.3.0');
const runtime = path.join(root, 'assets/aegis-quickjs-ui', runtimeVersion);
if (!fs.existsSync(path.join(runtime, 'manifest.json')) || !fs.existsSync(path.join(root, 'dist/index.js'))) {
  console.error('Build the package first: corepack pnpm run build');
  process.exit(2);
}
const page = (await build({
  stdin: { contents: fs.readFileSync(path.join(root, 'scripts/ui-run/run.mjs'), 'utf8'), resolveDir: root, sourcefile: 'run.mjs' },
  bundle: true, platform: 'browser', format: 'esm', target: 'es2022', write: false, minify: true,
  alias: { '@littlepress/aegis': path.join(root, 'dist/index.js') },
})).outputFiles[0].contents;
const html = fs.readFileSync(path.join(root, 'scripts/ui-run/run.html'));
const runtimeFiles = () => fs.readdirSync(runtime).filter(name => fs.statSync(path.join(runtime, name)).isFile());
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.png': 'image/png' };

const out = option('--static-out');
if (out) {
  fs.mkdirSync(path.join(out, 'runtime'), { recursive: true });
  fs.mkdirSync(path.join(out, 'programs'), { recursive: true });
  fs.writeFileSync(path.join(out, 'run.html'), html);
  fs.writeFileSync(path.join(out, 'run.js'), page);
  for (const name of runtimeFiles()) fs.copyFileSync(path.join(runtime, name), path.join(out, 'runtime', name));
  console.log(path.resolve(out, 'run.html'));
  process.exit(0);
}

const program = option('--program'), meta = option('--meta');
const extra = option('--dir');
const server = http.createServer((request, response) => {
  const key = decodeURIComponent(new URL(request.url, 'http://local').pathname);
  let file = null;
  if (key === '/' || key === '/run.html') file = html;
  else if (key === '/run.js') file = page;
  else if (key.startsWith('/runtime/') && runtimeFiles().includes(key.slice(9))) file = fs.readFileSync(path.join(runtime, key.slice(9)));
  else if (key === '/programs/main.js' && program) file = fs.readFileSync(program);
  else if (key === '/programs/main.json' && meta) file = fs.readFileSync(meta);
  else if (extra && /^\/programs\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(key) && fs.existsSync(path.join(extra, key.slice(10)))) file = fs.readFileSync(path.join(extra, key.slice(10)));
  response.setHeader('Content-Type', types[path.extname(key === '/' ? '.html' : key)] ?? 'application/octet-stream');
  response.setHeader('Cache-Control', 'no-store');
  response.statusCode = file ? 200 : 404;
  response.end(file ?? 'Not found');
});
server.listen(Number(option('--port') ?? 0), '127.0.0.1', () => {
  const query = program ? `run.html?program=programs/main.js${meta ? '&meta=programs/main.json' : ''}${args.includes('--scene-scripts') ? '&scripts=1' : ''}` : '';
  console.log(`http://127.0.0.1:${server.address().port}/${query}`);
});
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.close(() => process.exit(0)));
