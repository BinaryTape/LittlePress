// The typesetting worker the answer compiler keeps running (generation's answer/typeset.py).
//   node scripts/worker.mjs
// Reads one JSON request per line on stdin, {"id": 1, "tex": "x^2", "display": false}, and writes
// one JSON line per request on stdout: {"id": 1, "status": "ok", width, height, depth, paths,
// glyphs, items} or {"id": 1, "status": "invalid"|"limit"|"unsupported"|"unavailable", "code"}.
// The first line it writes, {"ready": true, ...}, says it has started. LITTLEPRESS_MATH_CJK_FONT
// names the CJK font (default: fonts/NotoSansCJKsc-Regular.otf beside this package).
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createTypesetter } from '../src/typeset.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cjkFont = process.env.LITTLEPRESS_MATH_CJK_FONT || path.join(root, 'fonts/NotoSansCJKsc-Regular.otf');
const typesetter = await createTypesetter({ cjkFont });

function send(message, then) {
  process.stdout.write(`${JSON.stringify(message)}\n`, then);
}

send({ ready: true, engine: typesetter.engine, cjk: typesetter.cjkAvailable });

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of lines) {
  if (!line.trim()) continue;
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    send({ id: null, status: 'invalid', code: 'BAD_REQUEST' });
    continue;
  }
  const id = Number.isSafeInteger(request?.id) ? request.id : null;
  let result;
  try {
    result = typesetter.typeset(request?.tex, request?.display === true);
  } catch {
    result = { status: 'invalid', code: 'ENGINE_ERROR', fatal: true };
  }
  const { fatal, ...answer } = result;
  if (fatal) {
    // The engine may be left broken: answer, then exit so the next request gets a fresh one.
    send({ id, ...answer }, () => process.exit(70));
    break;
  }
  send({ id, ...answer });
}
