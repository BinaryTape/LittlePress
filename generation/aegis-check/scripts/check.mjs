import fs from 'node:fs/promises';
import { AegisChecker, AEGIS_TARGET, AEGIS_CHECK_SOURCE_BYTES } from '@littlepress/generation-aegis-check';

const args = process.argv.slice(2);
if (args[0] === '--') args.shift();
function option(name, fallback) {
  const i = args.indexOf(name);
  if (i < 0) return fallback;
  const value = args[i + 1];
  if (!value) throw new Error(`Missing value for ${name}`);
  args.splice(i, 2); return value;
}
const artifactFile = option('--artifact');
const timeoutMs = Number(option('--timeout-ms', '1000'));
const targetName = option('--target', 'aegis-quickjs-2d@1.0.0');
if (args.length !== 1) throw new Error('Usage: pnpm check <source.js> [--artifact artifact.json] [--target aegis-quickjs-2d@1.0.0] [--timeout-ms 1000]');
const artifact = artifactFile ? JSON.parse(await fs.readFile(artifactFile, 'utf8')) : undefined;
const checker = new AegisChecker();
let result;
const invalid = (code, message) => ({ status: 'invalid', sourceHash: null, sourceBytes: null, target: AEGIS_TARGET,
  diagnostics: [{ phase: 'source', code, line: 1, column: 1, message }], checked: [], unchecked: [] });
try {
  const file = await fs.open(args[0], 'r');
  let bytes;
  try {
    const buffer = new Uint8Array(AEGIS_CHECK_SOURCE_BYTES + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const read = await file.read(buffer, offset, buffer.length - offset, null);
      if (!read.bytesRead) break;
      offset += read.bytesRead;
    }
    bytes = buffer.subarray(0, offset);
  } finally { await file.close(); }
  if (bytes.length > AEGIS_CHECK_SOURCE_BYTES) result = invalid('SOURCE_BUDGET', 'File exceeds 1048576 UTF-8 bytes.');
  else {
    const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const target = targetName === 'aegis-quickjs-2d@1.0.0' ? AEGIS_TARGET : { ...AEGIS_TARGET, runtimeId: targetName };
    result = await checker.check({ source, target, artifact }, { timeoutMs });
  }
} catch (error) {
  if (!(error instanceof TypeError) || error.code !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw error;
  result = invalid('SOURCE_UTF8', 'File is not valid UTF-8; decoded source position is unavailable.');
} finally { await checker.close(); }
console.log(JSON.stringify(result, null, 2));
process.exitCode = result.status === 'invalid' ? 1 : result.status === 'unchecked' ? 2 : 0;
