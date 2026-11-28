import { inspectAegisProgram } from "./inspect.js";
import { incomplete, type AegisCheckRequest } from "./types.js";

const metrics = (stage: string) => ({ pid: process.pid, rssBytes: process.memoryUsage().rss,
  peakRssBytes: process.resourceUsage().maxRSS * 1024, stage });

if (!process.send) throw new Error("checker_worker_required");
process.on("message", async (message) => {
  const { id, request } = message as { id: number; request: AegisCheckRequest };
  try {
    const result = await inspectAegisProgram(request.source, { artifact: request.artifact, target: request.target,
      onProgress: progress => process.send!({ id, progress, metrics: metrics(progress.stage) }) });
    process.send!({ id, result, metrics: metrics("result") });
  } catch {
    // Do not expose arbitrary exception text or stacks to the caller or repair model.
    process.send!({ id, result: incomplete(request, "CHECK_INCOMPLETE", "The isolated static checker could not complete this source."), metrics: metrics("result") });
  }
});
process.send!({ ready: true, metrics: metrics("ready") });
