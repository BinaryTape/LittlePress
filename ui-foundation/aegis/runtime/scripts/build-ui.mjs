// Builds the `aegis-quickjs-ui` runtime: four fixed files, on-demand modules, a manifest,
// hand-written examples and the page-free trial runner used by the service-side checker.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { transform } from 'esbuild';
import { bundleGuest, bundleBrowser, bundleModule, bundleTrial } from './ui-bundle.mjs';

export const UI_RUNTIME = { id: 'aegis-quickjs-ui', version: '2.0.0' };
export const UI_IMAGE_RUNTIME = { id: 'aegis-quickjs-ui', version: '2.1.0' };
export const UI_CINEMATIC_RUNTIME = { id: 'aegis-quickjs-ui', version: '2.2.0' };
export const UI_SCENE_RUNTIME = { id: 'aegis-quickjs-ui', version: '2.3.0' };
export const UI_IMAGE_LIMITS = Object.freeze({
  max_bytes: 2 * 1024 * 1024,
  total_bytes: 6 * 1024 * 1024,
  max_pixels: 4_000_000,
  max_side: 4096,
  max_keys: 8,
  max_nodes: 24,
  media_types: ['image/png', 'image/jpeg', 'image/webp'],
});
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const CSP_210 = "default-src 'none'; script-src 'self' blob: 'wasm-unsafe-eval'; worker-src blob: 'self'; style-src 'unsafe-inline'; img-src blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

/**
 * Turns an example written with JSX into the plain script a Host delivers. Generated programs
 * are compiled by Generation Core; this keeps the hand-written examples in the same shape.
 */
export async function compileExample(source) {
  // The factory is spelled out: a program is free to call its own variable `h`.
  const { code } = await transform(source, { loader: 'jsx', jsxFactory: 'React.createElement', jsxFragment: 'React.Fragment', target: 'es2020', charset: 'utf8' });
  return `${code}\n;globalThis.__lpMount(typeof App === "undefined" ? undefined : App);\n`;
}

function copyDirectory(sourceDir, targetDir) {
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    const src = path.join(sourceDir, entry.name);
    const dst = path.join(targetDir, entry.name);
    if (entry.isDirectory()) copyDirectory(src, dst);
    else {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
  }
}

export async function buildUiRuntime({ root, writeArtifacts, notice }) {
  // 2.0.0 is frozen in `ui-foundation/aegis/spec/runtime/aegis-quickjs-ui/2.0.0`: copy verbatim into both
  // the unversioned legacy package path and the explicit `2.0.0` versioned folder.
  const registered200 = path.resolve(root, `../spec/runtime/${UI_RUNTIME.id}/${UI_RUNTIME.version}`);
  const packagedRoot = path.join(root, 'assets', UI_RUNTIME.id);
  const packaged200 = path.join(packagedRoot, UI_RUNTIME.version);
  if (!fs.existsSync(path.join(registered200, 'manifest.json'))) {
    throw new Error(`Frozen 2.0.0 runtime missing at ${registered200}`);
  }
  copyDirectory(registered200, packagedRoot);
  copyDirectory(registered200, packaged200);
  const manifest200Bytes = fs.readFileSync(path.join(registered200, 'manifest.json'));
  const manifest200Sha256 = digest(manifest200Bytes);

  // 2.1.0 (Host-authorized raster images) is frozen too: copied verbatim beside 2.0.0.
  const registered210 = path.resolve(root, `../spec/runtime/${UI_IMAGE_RUNTIME.id}/${UI_IMAGE_RUNTIME.version}`);
  if (!fs.existsSync(path.join(registered210, 'manifest.json'))) {
    throw new Error(`Frozen 2.1.0 runtime missing at ${registered210}`);
  }
  copyDirectory(registered210, path.join(packagedRoot, UI_IMAGE_RUNTIME.version));
  const manifest210Sha256 = digest(fs.readFileSync(path.join(registered210, 'manifest.json')));

  // 2.2.0 (cinematic 3D scene) shipped in @littlepress/dsh 1.1.0 and is frozen too.
  const registered220 = path.resolve(root, `../spec/runtime/${UI_CINEMATIC_RUNTIME.id}/${UI_CINEMATIC_RUNTIME.version}`);
  if (!fs.existsSync(path.join(registered220, 'manifest.json'))) {
    throw new Error(`Frozen 2.2.0 runtime missing at ${registered220}`);
  }
  copyDirectory(registered220, path.join(packagedRoot, UI_CINEMATIC_RUNTIME.version));
  const manifest220Sha256 = digest(fs.readFileSync(path.join(registered220, 'manifest.json')));

  // 2.3.0 is built from `src/`: the 2.2.0 contract plus instanced meshes and procedural reflections.
  const registered = path.resolve(root, `../spec/runtime/${UI_SCENE_RUNTIME.id}/${UI_SCENE_RUNTIME.version}`);
  const packaged = path.join(packagedRoot, UI_SCENE_RUNTIME.version);
  const publish = (name, bytes) => {
    const target = path.join(packaged, name), owner = path.join(registered, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
    if (writeArtifacts) {
      fs.mkdirSync(path.dirname(owner), { recursive: true });
      fs.writeFileSync(owner, bytes);
    } else if (!fs.existsSync(owner) || !fs.readFileSync(owner).equals(Buffer.from(bytes))) {
      throw new Error(`Registered runtime asset is stale: ${UI_SCENE_RUNTIME.id}/${UI_SCENE_RUNTIME.version}/${name}. Rebuild owner assets with pnpm run generate:assets.`);
    }
  };
  const guest = await bundleGuest();
  const files = {};
  for (const entry of ['display', 'worker']) files[`${entry}.js`] = Buffer.from(await bundleBrowser(entry, guest));
  // Native Hosts serve the display beside the bootstrap, which checks it against this hash.
  const displayIntegrity = `sha256-${crypto.createHash('sha256').update(files['display.js']).digest('base64')}`;
  files['bootstrap.js'] = Buffer.from(await bundleBrowser('bootstrap', guest, { displayIntegrity }));
  // Modules the display asks for on demand. Their bytes are verified like the fixed files.
  const modules = ['scene3d.js', 'three-stage.js'];
  for (const name of modules) files[name] = Buffer.from(await bundleModule(name.slice(0, -3)));
  const integrity = `sha256-${crypto.createHash('sha256').update(files['bootstrap.js']).digest('base64')}`;
  files['bootstrap.html'] = Buffer.from(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${CSP_210}">
<title>LittlePress program</title></head><body style="margin:0"><main id="program"></main>
<script src="bootstrap.js" integrity="${integrity}" crossorigin="anonymous"></script></body></html>\n`);
  const describe = name => ({ asset_key: name, media_type: name.endsWith('.html') ? 'text/html' : 'text/javascript', size_bytes: files[name].length, sha256: digest(files[name]) });
  const manifest = {
    schema_version: '1.0', runtime_id: UI_SCENE_RUNTIME.id, runtime_version: UI_SCENE_RUNTIME.version, bridge_version: 1,
    assets: { bootstrap_html: describe('bootstrap.html'), bootstrap_script: describe('bootstrap.js'), display_script: describe('display.js'), worker_script: describe('worker.js') },
    modules: modules.map(describe),
    image_limits: UI_IMAGE_LIMITS,
  };
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  for (const [name, bytes] of Object.entries(files)) publish(name, bytes);
  publish('manifest.json', manifestBytes);
  publish('NOTICE', notice);
  const runtime = { ...UI_SCENE_RUNTIME, manifest_sha256: digest(manifestBytes) };
  // Hand-written examples use the delivery shape of generated programs.
  const examples = path.join(root, 'examples/ui');
  for (const file of fs.readdirSync(examples).filter(name => name.endsWith('.jsx')).sort()) {
    const id = file.slice(0, -4);
    const meta = JSON.parse(fs.readFileSync(path.join(examples, `${id}.json`), 'utf8'));
    const source = Buffer.from(await compileExample(fs.readFileSync(path.join(examples, file), 'utf8')));
    const artifact = {
      schema_version: '1.0', artifact_id: id, artifact_revision: 1, bridge_version: 1, runtime,
      source: { asset_key: `${id}.js`, media_type: 'text/javascript', size_bytes: source.length, sha256: digest(source) },
      dependencies: [], inputs: meta.inputs ?? {}, outputs: meta.outputs ?? {},
      required_actions: meta.required_actions ?? [], client_effects: [],
      fallback: { text: meta.fallback },
    };
    publish(`example/${id}.js`, source);
    publish(`example/${id}-artifact.json`, `${JSON.stringify(artifact, null, 2)}\n`);
    publish(`example/${id}-state.json`, `${JSON.stringify(meta.state ?? { revision: 0, inputs: {} }, null, 2)}\n`);
  }
  const total = Object.values(files).reduce((sum, bytes) => sum + bytes.length, 0);
  return { guest, manifestSha256: runtime.manifest_sha256, manifest200Sha256, manifest210Sha256, manifest220Sha256, total, trial: await bundleTrial(guest) };
}
