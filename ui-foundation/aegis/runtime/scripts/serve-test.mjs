import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {createHash} from 'node:crypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = (name, fallback) => {const index = args.indexOf(name); return index < 0 ? fallback : args[index+1];};
const hostPort = Number(option('--port','48511'));
const runtimePort = Number(option('--runtime-port','48512'));
const consumer = path.resolve(option('--consumer',root));
const require = createRequire(path.join(consumer,'package.json'));
const assets = path.dirname(require.resolve('@littlepress/ui-foundation-aegis/assets/manifest.json'));
const runtimeOrigin = `http://localhost:${runtimePort}`;
const observations = [];
const runtimeFiles = new Set(['manifest.json','bootstrap.html','bootstrap.js','display.js','worker.js']);
const bootstrapHash = createHash('sha256').update(fs.readFileSync(path.join(assets,'bootstrap.js'))).digest('base64');
const bundled = await build({stdin:{contents:fs.readFileSync(path.join(root,'test/fixtures/host.mjs'),'utf8'),resolveDir:consumer,sourcefile:'acceptance-host.mjs'},bundle:true,platform:'browser',format:'esm',target:'es2022',write:false,define:{__RUNTIME_ORIGIN__:JSON.stringify(runtimeOrigin)}});
const host = http.createServer((request,response) => {
  const key = new URL(request.url,'http://local').pathname;
  const files = {'/':path.join(root,'test/fixtures/host.html'),'/state.json':path.join(assets,'example/state.json'),'/artifact.json':path.join(assets,'example/artifact.json'),'/relationships.js':path.join(assets,'example/relationships.js')};
  if (key === '/observations') {response.setHeader('Content-Type','application/json');response.end(JSON.stringify(observations));return;}
  if (key === '/opened') observations.push({url:request.url,referrer:request.headers.referer ?? null});
  const runtimeKey = key.startsWith('/runtime/') ? key.slice('/runtime/'.length) : null;
  const content = runtimeFiles.has(runtimeKey) ? fs.readFileSync(path.join(assets,runtimeKey))
    : key === '/opened' ? '<!doctype html><html lang="en"><body>Opened destination<script src="/opened.js"></script></body></html>'
    : key === '/opened.js' ? 'globalThis.openerWasNull=window.opener===null;'
    : key === '/host.js' ? bundled.outputFiles[0].contents : files[key] ? fs.readFileSync(files[key]) : null;
  response.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'self' 'sha256-${bootstrapHash}' blob: 'wasm-unsafe-eval'; worker-src blob:; style-src 'unsafe-inline'; frame-src 'self' ${runtimeOrigin}; connect-src 'self' ${runtimeOrigin}; base-uri 'none'; object-src 'none'`);
  response.setHeader('Content-Type', key.endsWith('.js') ? 'text/javascript' : key.endsWith('.json') ? 'application/json' : 'text/html');
  response.setHeader('Cache-Control','no-store');
  response.statusCode = content ? 200 : 404;
  response.end(content ?? 'Not found');
});
const runtime = http.createServer((request,response) => {
  const key = new URL(request.url,'http://local').pathname.slice(1);
  const allowed = new Set(['manifest.json','bootstrap.html','bootstrap.js','display.js','worker.js']);
  const content = allowed.has(key) ? fs.readFileSync(path.join(assets,key)) : null;
  response.setHeader('Content-Type', key.endsWith('.html') ? 'text/html' : key.endsWith('.js') ? 'text/javascript' : 'application/json');
  response.setHeader('Access-Control-Allow-Origin','*');
  response.setHeader('Cache-Control','no-store');
  response.setHeader('X-Content-Type-Options','nosniff');
  response.statusCode = content ? 200 : 404;
  response.end(content ?? 'Not found');
});
host.listen(hostPort,'127.0.0.1',() => console.log(`Host http://127.0.0.1:${hostPort}`));
runtime.listen(runtimePort,'127.0.0.1',() => console.log(`Runtime ${runtimeOrigin}`));
for (const signal of ['SIGTERM','SIGINT']) process.on(signal,() => {host.close();runtime.close();});
