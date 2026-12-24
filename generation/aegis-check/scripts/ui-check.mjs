// Checks one authored `aegis-quickjs-ui` program: compile, then a trial run in QuickJS.
//   node scripts/ui-check.mjs <program.jsx> [--out <compiled.js>] [--state <state.json>] [--frames N] [--scene-scripts]
// `--scene-scripts` accepts `<ThreeScene>`, for a Host that mounts programs with `sceneScripts: true`.
// Prints the result as JSON. Exit code 0 = ok, 1 = invalid, 2 = incomplete.
// `runtime` in the printed result pins the runtime the program was checked against, as an
// AegisArtifact names it ({ id, version, manifest_sha256 }); it is absent when that runtime's
// manifest cannot be read.
import fs from 'node:fs/promises';
import { checkUiProgram } from '@littlepress/generation-aegis-check/ui';
import { runtimePin } from './runtime-pin.mjs';

const args = process.argv.slice(2);
if (args[0] === '--') args.shift();
function option(name) {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value) throw new Error(`Missing value for ${name}`);
  args.splice(index, 2);
  return value;
}
const flag = args.indexOf('--scene-scripts'), sceneScripts = flag >= 0;
if (sceneScripts) args.splice(flag, 1);
const out = option('--out'), stateFile = option('--state'), frames = option('--frames');
if (args.length !== 1) {
  console.error('Usage: node scripts/ui-check.mjs <program.jsx> [--out compiled.js] [--state state.json] [--frames N] [--scene-scripts]');
  process.exit(2);
}
const source = await fs.readFile(args[0], 'utf8');
const state = stateFile ? JSON.parse(await fs.readFile(stateFile, 'utf8')) : undefined;
const result = await checkUiProgram({ source, state, sceneScripts, ...(frames ? { frames: Number(frames) } : {}) });
// Written only for a program that passed: a failing program must not leave a deliverable file.
if (out && result.status === 'ok' && result.compiled !== undefined) await fs.writeFile(out, result.compiled);
// The compiled text is written with --out; keep the printed result readable.
const { compiled: _compiled, ...printed } = result;
const runtime = await runtimePin(result.target);
console.log(JSON.stringify(runtime ? { ...printed, runtime } : printed, null, 2));
process.exitCode = result.status === 'ok' ? 0 : result.status === 'invalid' ? 1 : 2;
