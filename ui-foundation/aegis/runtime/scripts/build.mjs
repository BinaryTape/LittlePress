import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';
import { notice, uiNotice } from './licenses.mjs';
import { buildUiRuntime, UI_SCENE_RUNTIME, UI_RUNTIME } from './build-ui.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifactRoot = path.resolve(root, '../spec/runtime/aegis-quickjs-2d/1.0.0');
const assets = path.join(root, 'assets');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const writeArtifacts = process.argv.includes('--write-assets');
function publish(name, bytes) {
  const packaged = path.join(assets, name), registered = path.join(artifactRoot, name);
  fs.mkdirSync(path.dirname(packaged), {recursive:true});
  fs.writeFileSync(packaged, bytes);
  if (writeArtifacts) {
    fs.mkdirSync(path.dirname(registered), {recursive:true});
    fs.writeFileSync(registered, bytes);
  } else if (!fs.existsSync(registered) || !fs.readFileSync(registered).equals(Buffer.from(bytes))) {
    throw new Error(`Registered runtime asset is stale: ${name}. Rebuild owner assets with pnpm run generate:assets.`);
  }
}
// Branch switches can leave generated examples and modules from a newer source tree.
fs.rmSync(assets, { recursive: true, force: true });
fs.rmSync(path.join(root, 'dist'), { recursive: true, force: true });
fs.mkdirSync(assets, { recursive: true });
for (const entry of ['bootstrap', 'display', 'worker']) {
  await build({
    entryPoints: [path.join(root, `src/${entry === 'worker' ? 'worker' : 'runner'}/${entry}.js`)],
    outfile: path.join(assets, `${entry}.js`),
    bundle: true, platform: 'browser', format: 'iife', target: 'es2020',
    minify: true, legalComments: 'inline', charset: 'utf8',
  });
}
const bootstrapBytes = fs.readFileSync(path.join(assets, 'bootstrap.js'));
const bootstrapIntegrity = `sha256-${crypto.createHash('sha256').update(bootstrapBytes).digest('base64')}`;
// The bootstrap is trusted installed Host code. Its declared origin and deployment
// remain trust inputs; a downloaded HTML hash is not iframe SRI.
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' blob: 'wasm-unsafe-eval'; worker-src blob:; style-src 'unsafe-inline'; img-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">
<title>LittlePress program</title></head><body style="margin:0"><main id="program"></main>
<script src="bootstrap.js" integrity="${bootstrapIntegrity}" crossorigin="anonymous"></script></body></html>\n`;
fs.writeFileSync(path.join(assets, 'bootstrap.html'), html);
const roles = { bootstrap_html: 'bootstrap.html', bootstrap_script: 'bootstrap.js', display_script: 'display.js', worker_script: 'worker.js' };
const manifest = { schema_version: '1.0', runtime_id: 'aegis-quickjs-2d', runtime_version: '1.0.0', bridge_version: 1, assets: {} };
for (const [role, name] of Object.entries(roles)) {
  const bytes = fs.readFileSync(path.join(assets, name));
  manifest.assets[role] = { asset_key: name, media_type: name.endsWith('.html') ? 'text/html' : 'text/javascript', size_bytes: bytes.length, sha256: digest(bytes) };
}
const total = Object.values(manifest.assets).reduce((sum, entry) => sum + entry.size_bytes, 0);
if (total > 5 * 1024 * 1024) throw new Error('Runtime assets exceed their delivery budget');
const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
fs.writeFileSync(path.join(assets, 'manifest.json'), manifestBytes);
fs.mkdirSync(artifactRoot, { recursive: true });
for (const name of [...Object.values(roles), 'manifest.json']) publish(name, fs.readFileSync(path.join(assets, name)));
publish('NOTICE', notice);
// Emit the hand-authored example from an owner source, with the current runtime pin.
for (const cityWalk of [false, true]) {
  const sourceName = cityWalk ? 'city-walk.js' : 'relationships.js';
  const exampleSource = path.join(root, 'examples', sourceName);
  const source = fs.readFileSync(exampleSource);
  const artifact = {
    schema_version: '1.0', artifact_id: cityWalk ? 'city-walk' : 'relationships', artifact_revision: 1,
    bridge_version: 1,
    runtime: { id: manifest.runtime_id, version: manifest.runtime_version, manifest_sha256: digest(manifestBytes) },
    source: { asset_key: sourceName, media_type: 'text/javascript', size_bytes: source.length, sha256: digest(source) },
    dependencies: [],
    inputs: cityWalk ? { places: { type: 'json', nullable: false }, selectedPlaceId: { type: 'string', nullable: true }, itinerary: { type: 'json', nullable: false } } : { devices: { type: 'json', nullable: false }, selectedDeviceId: { type: 'string', nullable: true } },
    outputs: cityWalk ? { selectedPlaceId: { type: 'string', nullable: true } } : { selectedDeviceId: { type: 'string', nullable: true } },
    required_actions: [cityWalk ? 'place.plan' : 'device.open'], client_effects: [],
    fallback: { text: cityWalk ? 'The route is unavailable. Your itinerary is still here. / 路线暂不可用，行程仍然保留。' : 'The relationship diagram is unavailable. Use the device list.' },
  };
  publish(`example/${sourceName}`, source);
  publish(cityWalk ? 'example/city-walk-artifact.json' : 'example/artifact.json', `${JSON.stringify(artifact, null, 2)}\n`);
  publish(cityWalk ? 'example/city-walk-state.json' : 'example/state.json', fs.readFileSync(path.join(root, 'examples', cityWalk ? 'city-walk-state.json' : 'state.json')));
}
// Games use the same delivery contract and asset reader as remote programs.
for (const id of ['neon-breaker', 'snake']) {
  const source = fs.readFileSync(path.join(root, 'examples', id+'.js'));
  const artifact = {
    schema_version:'1.0', artifact_id:id, artifact_revision:1, bridge_version:1,
    runtime:{id:manifest.runtime_id,version:manifest.runtime_version,manifest_sha256:digest(manifestBytes)},
    source:{asset_key:id+'.js',media_type:'text/javascript',size_bytes:source.length,sha256:digest(source)},
    dependencies:[], inputs:{title:{type:'string',nullable:false},titleZh:{type:'string',nullable:false},locale:{type:'string',nullable:false},seed:{type:'number',nullable:false}},
    outputs:{},required_actions:[],client_effects:[],fallback:{text:'The game is unavailable. Retry to start a new game. / 游戏暂不可用，请重试。'},
  };
  publish('example/'+id+'.js',source);
  publish('example/'+id+'-artifact.json',JSON.stringify(artifact,null,2)+'\n');
  publish('example/'+id+'-state.json',fs.readFileSync(path.join(root,'examples',id+'-state.json')));
}
// Illustrative local photos are Host content, never executable runtime dependencies.
for (const place of ['coffee', 'garden', 'museum']) {
  publish(`example/media/${place}.png`, fs.readFileSync(path.join(root, `examples/media/${place}.png`)));
}
// The second runtime lives beside the first; neither build changes the other's bytes.
const ui = await buildUiRuntime({ root, writeArtifacts, notice: uiNotice });
const compiled = spawnSync('corepack', ['pnpm', 'exec', 'tsc', '-p', 'tsconfig.json'], { cwd: root, stdio: 'inherit' });
if (compiled.status !== 0) process.exit(compiled.status ?? 1);
fs.writeFileSync(path.join(root, 'dist/trial.js'), ui.trial);
fs.copyFileSync(path.join(root, 'src/ui/trial.d.ts'), path.join(root, 'dist/trial.d.ts'));
console.log(`Built ${ui.total} ${UI_SCENE_RUNTIME.id}@${UI_SCENE_RUNTIME.version} runtime bytes; manifest SHA-256 ${ui.manifestSha256} (2.0.0 frozen ${ui.manifest200Sha256}, 2.1.0 frozen ${ui.manifest210Sha256}, 2.2.0 frozen ${ui.manifest220Sha256})`);
console.log(`Built ${total} runtime bytes; manifest SHA-256 ${digest(manifestBytes)}`);
