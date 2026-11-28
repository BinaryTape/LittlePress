import { fork, type ChildProcess } from "node:child_process";
import { performance } from "node:perf_hooks";
import { AEGIS_CHECK_SOURCE_BYTES, incomplete, type AegisCheckRequest, type AegisCheckResult, type AegisCheckStage, type AegisWorkerMetrics } from "./types.js";

/**
 * The clock and timer that enforce request deadlines. Transport metrics keep using the real
 * `performance.now()`. Internal test seam only: it is not re-exported from the package entry
 * points, so service callers cannot reach it. Tests replace these functions to make a deadline
 * pass exactly when they choose (or never), so asserted verdicts do not depend on machine speed.
 */
export const deadlineClock = {
  now: (): number => performance.now(),
  setTimer: (callback: () => void, delayMs: number): unknown => setTimeout(callback, delayMs),
  clearTimer: (timer: unknown): void => { clearTimeout(timer as ReturnType<typeof setTimeout>); },
};

type Job = {
  id: number; request: AegisCheckRequest; enqueued: number; deadline: number; sent: number; startupMs: number;
  resolve: (result: AegisCheckResult) => void; timer: unknown;
  progress?: { timings: AegisCheckResult["timings"]; stage: AegisCheckStage };
  metrics?: AegisWorkerMetrics; slot?: Slot; ending?: boolean; settled?: boolean;
};
type Slot = { worker?: ChildProcess; workerStart: number; ready: boolean; active?: Job; retiring: Promise<unknown>;
  stopped?: { done: boolean; wait: Promise<void> } };

/** Up to two lazy private processes, eight total admitted requests, no shared user VM. */
export class AegisChecker {
  private slots: Slot[] = Array.from({ length: 2 }, () => ({ workerStart: 0, ready: false, retiring: Promise.resolve() }));
  private queue: Job[] = [];
  private sequence = 0;
  private closed = false;

  /** Deadline includes queue, worker startup, IPC and compilation. Timed-out work is terminated. */
  check(request: AegisCheckRequest, { timeoutMs = 1000 }: { timeoutMs?: number } = {}): Promise<AegisCheckResult> {
    const enqueued = performance.now(), started = deadlineClock.now();
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10_000) throw new RangeError("timeoutMs must be 1 through 10000");
    if (this.closed) return Promise.resolve(incomplete(request, "CHECKER_CLOSED", "The checker is closed."));
    if (this.queue.length + this.slots.filter(slot => slot.active).length >= 8) return Promise.resolve(incomplete(request, "CHECK_QUEUE_FULL", "The checker already has eight admitted requests."));
    // Do not duplicate arbitrarily large strings through IPC.
    if (request.source.length > AEGIS_CHECK_SOURCE_BYTES) {
      const result = incomplete(request, "SOURCE_BUDGET", "Source exceeds the fixed 1 MiB budget.");
      result.status = "invalid"; result.diagnostics = result.unchecked; result.unchecked = [];
      return Promise.resolve(result);
    }
    const snapshot = structuredClone(request);
    return new Promise(resolve => {
      const deadline = started + timeoutMs;
      const job: Job = { id: ++this.sequence, request: snapshot, enqueued, deadline, sent: 0, startupMs: 0, resolve,
        timer: deadlineClock.setTimer(() => { void this.expire(job); }, Math.max(0, deadline - deadlineClock.now())) };
      this.queue.push(job);
      this.dispatch();
    });
  }

  private finish(job: Job, result: AegisCheckResult): void {
    if (job.settled) return;
    job.settled = true;
    deadlineClock.clearTimer(job.timer);
    const totalMs = performance.now() - job.enqueued;
    const queueMs = (job.sent || performance.now()) - job.enqueued;
    const interrupted = result.unchecked.some(d => ["VALIDATION_TIMEOUT", "CHECK_PROCESS_FAILED", "CHECKER_CLOSED"].includes(d.code));
    if (interrupted && job.progress) { result.timings = job.progress.timings; result.interruptedStage = job.progress.stage; }
    result.transport = { totalMs, queueMs, processStartupMs: job.startupMs,
      ipcMs: interrupted ? null : Math.max(0, totalMs - queueMs - job.startupMs - result.timings.totalMs),
      workerPid: job.metrics?.pid, workerRssBytes: job.metrics?.rssBytes, workerPeakRssBytes: job.metrics?.peakRssBytes,
      workerMetricStage: job.metrics?.stage, processes: this.slots.filter(slot => slot.worker).length };
    job.resolve(result);
  }

  private async expire(job: Job): Promise<void> {
    if (job.settled || job.ending) return;
    job.ending = true;
    const slot = job.slot;
    if (slot?.active === job) {
      // Occupy this slot until actual termination; another slot may keep serving requests.
      await this.stopWorker(slot);
      if (slot.active !== job) return;
      slot.active = undefined;
    } else {
      const index = this.queue.indexOf(job);
      if (index === -1) return;
      this.queue.splice(index, 1);
    }
    this.finish(job, incomplete(job.request, "VALIDATION_TIMEOUT", "Static checking exceeded its deadline; no pass or syntax conclusion is available."));
    this.dispatch();
  }

  private async stopWorker(slot: Slot): Promise<void> {
    const worker = slot.worker;
    slot.worker = undefined; slot.ready = false;
    if (worker) {
      // Failed spawn has no PID and need not emit exit. For a live child, error alone
      // is not proof of termination: wait for exit or close before reusing the slot.
      if (worker.pid === undefined || worker.exitCode !== null || worker.signalCode !== null || slot.stopped?.done) {
        slot.retiring = Promise.resolve();
      } else {
        slot.retiring = slot.stopped!.wait;
        worker.kill("SIGKILL");
      }
    }
    await slot.retiring;
  }

  private async failWorker(slot: Slot, worker: ChildProcess): Promise<void> {
    if (slot.worker !== worker) return;
    const active = slot.active;
    if (active) active.ending = true;
    await this.stopWorker(slot);
    if (active && slot.active === active) {
      slot.active = undefined;
      this.finish(active, incomplete(active.request, "CHECK_PROCESS_FAILED", "The isolated checker stopped before returning a result."));
    }
    this.dispatch();
  }

  private dispatch(): void {
    for (const slot of this.slots) void this.dispatchSlot(slot);
  }

  private async dispatchSlot(slot: Slot): Promise<void> {
    await slot.retiring;
    if (this.closed || slot.active || !this.queue.length) return;
    const job = this.queue.shift()!;
    if (deadlineClock.now() >= job.deadline) {
      this.finish(job, incomplete(job.request, "VALIDATION_TIMEOUT", "Static checking exceeded its deadline while queued."));
      this.dispatch(); return;
    }
    slot.active = job; job.slot = slot;
    job.sent = performance.now();
    if (!slot.worker) {
      slot.workerStart = performance.now();
      let worker: ChildProcess;
      try {
        worker = fork(new URL("./worker.js", import.meta.url), [], { execArgv: ["--max-old-space-size=128"], serialization: "advanced", stdio: ["ignore", "ignore", "ignore", "ipc"] });
      } catch {
        slot.active = undefined;
        this.finish(job, incomplete(job.request, "CHECK_PROCESS_FAILED", "The isolated checker process could not be created."));
        this.dispatch(); return;
      }
      slot.worker = worker;
      // Subscribe at creation, before any failure handler can start retirement.
      const stopped = { done: false, wait: Promise.resolve() };
      stopped.wait = new Promise<void>(resolve => {
        const end = () => {
          stopped.done = true;
          worker.off("exit", end); worker.off("close", end);
          resolve();
        };
        worker.once("exit", end); worker.once("close", end);
      });
      slot.stopped = stopped;
      worker.on("message", (message: { ready?: boolean; id?: number; result?: AegisCheckResult; progress?: Job["progress"]; metrics?: AegisWorkerMetrics }) => {
        if (slot.worker !== worker) return;
        const active = slot.active;
        if (active && (message.ready || message.id === active.id) && message.metrics) active.metrics = message.metrics;
        if (message.ready) {
          slot.ready = true;
          if (active) active.startupMs = performance.now() - slot.workerStart;
        } else if (active && message.id === active.id && message.progress) {
          active.progress = message.progress;
        } else if (active && !active.ending && message.id === active.id && message.result) {
          if (deadlineClock.now() >= active.deadline) { void this.expire(active); return; }
          slot.active = undefined;
          this.finish(active, message.result); this.dispatch();
        }
      });
      const failed = () => { void this.failWorker(slot, worker); };
      worker.on("error", failed);
      worker.on("exit", failed);
      worker.on("close", failed);
    }
    if (!slot.ready) job.startupMs = performance.now() - slot.workerStart;
    const worker = slot.worker;
    try {
      worker.send({ id: job.id, request: job.request }, error => { if (error) void this.failWorker(slot, worker); });
    } catch { void this.failWorker(slot, worker); }
  }

  async close(): Promise<void> {
    this.closed = true;
    const jobs = [...this.queue, ...this.slots.flatMap(slot => slot.active ? [slot.active] : [])];
    this.queue = [];
    for (const slot of this.slots) slot.active = undefined;
    for (const job of jobs) this.finish(job, incomplete(job.request, "CHECKER_CLOSED", "The checker closed before this request completed."));
    await Promise.all(this.slots.map(slot => this.stopWorker(slot)));
  }
}
