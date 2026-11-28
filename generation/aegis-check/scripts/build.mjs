// `pnpm run build`: compiles src/ to dist/ and records what it was built from (build-state.mjs).
// The inputs are hashed before tsc starts, so an edit made while it runs reads as stale later.
// A failed build is recorded as failed: tsc still writes dist/ when it reports type errors.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { RECORD, inputsHash, root } from './build-state.mjs';

fs.rmSync(RECORD, { force: true });
const inputs = inputsHash();
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
const result = spawnSync(process.execPath, [tsc, '-p', 'tsconfig.json'], { cwd: root, stdio: 'inherit' });
const ok = result.status === 0;
fs.mkdirSync(path.dirname(RECORD), { recursive: true });
fs.writeFileSync(RECORD, `${JSON.stringify(ok ? { inputs } : { inputs, failed: true })}\n`);
process.exit(ok ? 0 : (result.status ?? 1));
