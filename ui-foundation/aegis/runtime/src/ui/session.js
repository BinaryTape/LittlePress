// One program in one QuickJS runtime. The browser Worker and the service-side trial run
// both use this module, so a program is checked by the same code that later runs it.
import { UI_LIMITS as limits } from './catalog.js';

const encoder = new TextEncoder();
const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);

/**
 * @param module A loaded quickjs-emscripten module.
 * @param options.guestSource The fixed in-realm code (built from `guest/index.js`).
 * @param options.onRequest Called with `{ kind, payload, token }` for Host requests.
 * @param options.onReport Called with `{ name, data }`.
 * @param options.now A monotonic clock in milliseconds.
 */
export function createUiSession(module, options) {
  const now = options.now ?? (() => performance.now());
  const runtime = module.newRuntime();
  runtime.setMemoryLimit(limits.heap_bytes);
  runtime.setMaxStackSize(limits.stack_bytes);
  let deadline = 0, seen = 0, spare = 0, fault = null, requests = 0, disposed = false;
  const reportTimes = [];
  const fail = (code, detail) => { fault ??= { code, ...(detail ? { detail } : {}) }; };
  function allow(budget) { seen = now(); deadline = seen + budget; spare = limits.stalls_ms; }
  // The interrupt handler usually runs every few milliseconds of a program's own steps, so a longer
  // gap is mostly time the thread did not run: a busy device, an app that was suspended. It can also
  // be one slow built-in call, so only so much of it is let off in one turn.
  function overdue() {
    const time = now();
    if (time - seen > limits.stall_ms) { const off = Math.min(spare, time - seen); spare -= off; deadline += off; }
    seen = time;
    return time > deadline;
  }
  runtime.setInterruptHandler(() => {
    if (fault) return true;
    if (overdue()) { fail('cpu_limit'); return true; }
    return false;
  });
  runtime.setModuleLoader(() => { throw new Error('module_denied'); });
  const vm = runtime.newContext();

  // QuickJS reports the error as a value; only its text and position leave the realm.
  function describe(handle) {
    let value;
    try { value = vm.dump(handle); } catch (_) { value = null; }
    handle.dispose();
    if (value && typeof value === 'object') {
      const where = /:(\d+):(\d+)\)?\s*$/m.exec(String(value.stack ?? '').split('\n').find(line => line.includes('program.js')) ?? '');
      return { name: clip(String(value.name ?? 'Error'), 80), message: clip(String(value.message ?? ''), 500), ...(where ? { line: Number(where[1]), column: Number(where[2]) } : {}) };
    }
    return { name: 'Error', message: clip(String(value), 500) };
  }

  function emit(handle) {
    if (fault) throw new Error('program_failed');
    try {
      if (vm.typeof(handle) !== 'string') throw new Error('message_invalid');
      const text = vm.getString(handle);
      if (text.length > limits.turn_bytes) throw new Error('message_too_large');
      const message = JSON.parse(text);
      if (message.kind === 'report') {
        const time = now();
        while (reportTimes.length && time - reportTimes[0] > 10000) reportTimes.shift();
        const payload = message.payload;
        // Reports over the size or rate limit are dropped; they never fail the program.
        if (reportTimes.length >= limits.reports_per_10s || typeof payload?.name !== 'string'
          || !/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(payload.name)
          || encoder.encode(JSON.stringify(payload.data ?? null)).length > limits.report_bytes) return vm.undefined;
        reportTimes.push(time);
        options.onReport?.({ name: payload.name, data: payload.data ?? null });
      } else if (['set_output', 'invoke', 'client_effect'].includes(message.kind)) {
        if (!Number.isSafeInteger(message.token) || message.token < 1) throw new Error('request_invalid');
        if (++requests > limits.requests_per_turn) throw new Error('request_limit');
        options.onRequest?.(message);
      } else throw new Error('message_invalid');
    } catch (error) {
      fail(error?.message === 'request_limit' ? 'message_limit' : 'invalid_program_message');
      throw new Error('invalid_program_message');
    }
    return vm.undefined;
  }

  let receive, flush;
  function call(fn, argument) {
    const value = argument === undefined ? null : vm.newString(argument);
    try { return vm.callFunction(fn, vm.undefined, ...(value ? [value] : [])); }
    finally { value?.dispose(); }
  }

  /** Runs `action`, then promise jobs and queued renders, and returns everything the turn produced. */
  function turn(action, budget) {
    if (disposed) return { ok: false, code: 'disposed' };
    if (fault) return { ok: false, ...fault };
    const started = now();
    allow(budget);
    requests = 0;
    const ops = [], logs = [];
    let wants = { frame: false, timer: -1 }, mounted = false, bytes = 0, jobs = 0;
    try {
      const result = action();
      if (result.error) fail('program_error', describe(result.error)); else result.value.dispose();
      for (let round = 0; !fault && round < limits.flush_rounds; round++) {
        while (!fault && runtime.hasPendingJob()) {
          if (jobs >= limits.promise_jobs || overdue()) { fail('job_limit'); break; }
          const step = runtime.executePendingJobs(Math.min(64, limits.promise_jobs - jobs));
          if (step.error) fail('program_error', describe(step.error)); else jobs += step.value;
        }
        if (fault) break;
        const flushed = call(flush);
        if (flushed.error) { fail('program_error', describe(flushed.error)); break; }
        const text = vm.getString(flushed.value);
        flushed.value.dispose();
        bytes += text.length;
        if (bytes > limits.turn_bytes) { fail('turn_too_large'); break; }
        const out = JSON.parse(text);
        if (!Array.isArray(out.ops)) { fail('invalid_program_message'); break; }
        for (const op of out.ops) ops.push(op);
        if (ops.length > limits.ops_per_turn) { fail('turn_too_large'); break; }
        if (Array.isArray(out.logs)) logs.push(...out.logs);
        wants = out.wants; mounted = out.mounted === true;
        if (!runtime.hasPendingJob()) break;
      }
    } catch (error) { fail('engine_error', { name: 'EngineError', message: clip(String(error?.message ?? error), 200) }); }
    const ms = now() - started;
    if (fault) return { ok: false, ...fault, logs, ms };
    return { ok: true, ops, wants, mounted, logs, ms };
  }

  return {
    /** Evaluates the fixed code and then the program. The first result carries the first tree. */
    boot({ programSource, state, environment, viewport }) {
      const native = vm.newFunction('emit', emit);
      vm.setProp(vm.global, '__lpEmit', native);
      native.dispose();
      const context = vm.newString(JSON.stringify({ state, environment, viewport }));
      vm.setProp(vm.global, '__lpContext', context);
      context.dispose();
      allow(limits.initialization_ms);
      const shim = vm.evalCode(options.guestSource, 'littlepress-ui.js');
      if (shim.error) { shim.error.dispose(); fail('engine_initialization_failed'); return { ok: false, ...fault }; }
      shim.value.dispose();
      const host = vm.getProp(vm.global, '__lpHost');
      receive = vm.getProp(host, 'receive');
      flush = vm.getProp(host, 'flush');
      host.dispose();
      const removed = vm.evalCode('delete globalThis.__lpHost', 'littlepress-ui.js');
      (removed.error ?? removed.value).dispose();
      const result = turn(() => vm.evalCode(programSource, 'program.js', { type: 'global' }), limits.initialization_ms);
      if (result.ok && !result.mounted) { fail('program_error', { name: 'Error', message: 'The program did not render anything. Define a component named App.' }); return { ok: false, ...fault, logs: result.logs, ms: result.ms }; }
      return result;
    },
    /** Delivers one message (`event`, `frame`, `state`, `result`, `layout`, `environment`) and returns the turn. */
    deliver(message) { return turn(() => call(receive, JSON.stringify(message)), limits.turn_ms); },
    get failed() { return fault; },
    memory() { const handle = runtime.computeMemoryUsage(); const usage = vm.dump(handle); handle.dispose(); return usage; },
    dispose() {
      if (disposed) return;
      disposed = true;
      try { receive?.dispose(); flush?.dispose(); vm.dispose(); runtime.dispose(); } catch (_) { /* a failed realm may hold handles */ }
    },
  };
}
