import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('rebuilding after a branch switch removes obsolete packaged assets and modules', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const surface = path.resolve(root, '../../surface');
  const spec = path.resolve(root, '../spec');
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-build-'));
  const copy = path.join(fixture, 'ui-foundation/aegis/runtime');
  try {
    fs.mkdirSync(copy, { recursive: true });
    for (const name of ['src', 'scripts', 'examples', 'package.json', 'tsconfig.json']) {
      fs.cpSync(path.join(root, name), path.join(copy, name), { recursive: true });
    }
    fs.mkdirSync(path.join(fixture, 'ui-foundation/surface'), { recursive: true });
    fs.copyFileSync(path.join(surface, 'LICENSE'), path.join(fixture, 'ui-foundation/surface/LICENSE'));
    fs.cpSync(path.join(spec, 'runtime'), path.join(fixture, 'ui-foundation/aegis/spec/runtime'), { recursive: true });
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(copy, 'node_modules'), 'dir');
    const build = () => {
      const result = spawnSync(process.execPath, ['scripts/build.mjs'], {
        cwd: copy, encoding: 'utf8',
        // The isolated fixture reuses installed dependencies; it is not a new workspace.
        env: { ...process.env, pnpm_config_verify_deps_before_run: 'false' },
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
    };
    const contents = () => Object.fromEntries(['assets', 'dist'].flatMap(directory =>
      fs.readdirSync(path.join(copy, directory), { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => {
          const file = path.join(entry.parentPath, entry.name);
          return [path.relative(copy, file), createHash('sha256').update(fs.readFileSync(file)).digest('hex')];
        })).sort(([a], [b]) => a.localeCompare(b)));
    build();
    const clean = contents();
    fs.writeFileSync(path.join(copy, 'assets/example/removed-game.js'), 'obsolete asset');
    fs.writeFileSync(path.join(copy, 'dist/removed-module.js'), 'obsolete module');
    build();
    assert.deepEqual(contents(), clean, 'a dirty build must package the same files and bytes as a clean build');
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});
