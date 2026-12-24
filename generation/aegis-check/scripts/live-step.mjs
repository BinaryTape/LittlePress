// One step of writing an Aegis program into a conversation (src/aegis-ui/live-writer.ts):
//   echo '{"request": {"policy": "service", "request": "a tip calculator"}}' | node scripts/live-step.mjs
//   echo '{"state": <state of the last call>, "answer": "<what the model wrote>"}' | node scripts/live-step.mjs
// Prints one JSON object a line. `{"type": "checking"}` before each check and `{"type": "mark", ...}`
// for what was found, as they happen; then, last, `{"type": "next", "next": ...}`: the next prompt to
// send, the finished program (with `runtime`, the pin of the runtime it was checked against), or why
// there is none. Exit code 0 when it printed `next`. It calls no model and reads no key.
import { text } from 'node:stream/consumers';
import { advanceLive, startLive } from '@littlepress/generation-aegis-check/live';
import { liveTexts } from './guide.mjs';
import { runtimePin } from './runtime-pin.mjs';

const print = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);
const input = JSON.parse(await text(process.stdin));
// Loaded only when there is an answer to check, and before it is read: a checker that cannot be
// loaded ends the process, instead of passing for one that failed on this program.
const checkUiProgram = input.state ? (await import('@littlepress/generation-aegis-check/ui')).checkUiProgram : undefined;
const host = {
  texts: liveTexts,
  check: (request) => checkUiProgram(request),
  checking: () => print({ type: 'checking' }),
  mark: (step, fields) => print({ type: 'mark', step, ...fields }),
};

const next = input.state ? await advanceLive(input.state, input.answer, host) : await startLive(input.request, host);
if (next.kind === 'ready') {
  const runtime = await runtimePin({ runtimeId: 'aegis-quickjs-ui', runtimeVersion: next.program.runtimeVersion });
  if (runtime) next.program.runtime = runtime;
}
print({ type: 'next', next });
