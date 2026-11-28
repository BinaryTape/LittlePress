// Reports whether dist/ was built from the current inputs, without importing dist/:
//   node scripts/build-state.mjs           prints {"state": "missing" | "failed" | "stale" | "fresh"}
//   node scripts/build-state.mjs --probe   also loads the built checker and prints "dependencies"
//                                          when one of its modules cannot be found
// scripts/build.mjs (`pnpm run build`) writes the record this compares against. scripts/build.sh
// uses the state to skip an unneeded rebuild; the Playground service uses --probe to report a
// checker that cannot run before it pays for a model call.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const RECORD = path.join(root, 'dist/.build-record.json');
const ENTRY = path.join(root, 'dist/aegis-ui/index.js');
// Workspace packages linked into node_modules whose type declarations tsc compiles against.
const LINKED = ['@littlepress/ui-foundation-contracts', '@littlepress/ui-foundation-aegis'];

function files(directory, keep) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && keep(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

/** A hash of everything tsc's output depends on: contents, not timestamps. */
export function inputsHash() {
  const inputs = [
    ...['tsconfig.json', 'package.json', 'pnpm-lock.yaml'].map((name) => path.join(root, name)),
    ...files(path.join(root, 'src'), (name) => name.endsWith('.ts')),
  ];
  for (const name of LINKED) {
    const linked = path.join(root, 'node_modules', name);
    inputs.push(path.join(linked, 'package.json'), ...files(path.join(linked, 'dist'), (file) => file.endsWith('.d.ts')));
  }
  const hash = createHash('sha256');
  for (const file of inputs.sort()) {
    hash.update(path.relative(root, file)).update('\0');
    try {
      hash.update(fs.readFileSync(file));
    } catch {
      hash.update('(absent)');
    }
    hash.update('\0');
  }
  return hash.digest('hex');
}

export function buildState() {
  let record;
  try {
    record = JSON.parse(fs.readFileSync(RECORD, 'utf8'));
  } catch {
    // No record: never built (no output), or a build that was interrupted before it finished.
    return fs.existsSync(ENTRY) ? 'stale' : 'missing';
  }
  if (record.failed) return 'failed';
  return record.inputs === inputsHash() ? 'fresh' : 'stale';
}

async function probe() {
  const state = buildState();
  if (state === 'missing' || state === 'failed') return state;
  try {
    await import(pathToFileURL(ENTRY).href);
  } catch (error) {
    if (error?.code === 'ERR_MODULE_NOT_FOUND') return 'dependencies';
    throw error;
  }
  return state;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const state = process.argv[2] === '--probe' ? await probe() : buildState();
  console.log(JSON.stringify({ state }));
}
