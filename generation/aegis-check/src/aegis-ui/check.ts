import fs from "node:fs";
import { performance } from "node:perf_hooks";
import { parseAegisUiRuntimeManifest, type AegisUiImageLimits } from "@littlepress/contracts/aegis-ui-runtime";
import { largeTextEnvironment, trialRun } from "@littlepress/aegis/trial";
import { compileUiProgram, utf8Bytes } from "./compile.js";
import { movesShapes, sceneReport } from "./scene-report.js";
import { AEGIS_UI_CINEMATIC_TARGET, AEGIS_UI_IMAGE_TARGET, AEGIS_UI_SCENE_TARGET, AEGIS_UI_TARGET, type UiCheckRequest, type UiCheckResult, type UiDiagnostic } from "./types.js";

// The scene review watches 12 seconds of the program at 20 frames a second, long enough for things
// that travel to cross the space a few times.
const SCENE_FRAMES = 240;
const SCENE_FRAME_MS = 50;
const SCENE_TAGS = ["lp-points3d", "lp-ocean3d", "lp-flock3d", "lp-shaft3d"];
const SCENE_SOURCE = /<(Points3D|Ocean3D|Flock3D|Shaft3D)\b|\b(sky|bloom|mirror|pulse|transition|easing)=\{/;
// What 2.3.0 adds to the 2.2.0 scene: instanced meshes, procedural reflections, a scene's `edges`,
// a mesh's `emissiveIntensity`. A runtime before it drops them, so the trial run reports each one it sees
// set (`stats.sceneAttributes`), and the parsed source catches those set only after an event.
const SCENE_V3_TAGS = ["lp-instanced-mesh"];
// The drawn look is drawn by 2.2.0 as well: toon shading, ink lines, brushwork, fog, a neutral
// tone, a followed node, the point a pointer meets. Missing one would hand the program to a
// runtime that ignores it. These names also occur outside 3D (`Badge` has a `tone`, any object
// may have a `point`), so they count only in a program that has a scene.
// A prop reaches a shape in many ways (spread from an object, chosen by a condition, read in a
// handler that destructures its event), so a name counts wherever it stands. A wrong yes costs
// little: the program runs on a newer runtime than it needed.
const DRAWN_SOURCE = /\b(fog|outline|outlineColor|brush|brushSize|dof|ink|inkColor|shadows|follow|point)\b|["'`](toon|neutral)["'`]/;

let cachedImageLimits: AegisUiImageLimits | null | undefined;
function manifestImageLimits(): AegisUiImageLimits | null {
  if (cachedImageLimits !== undefined) return cachedImageLimits;
  try {
    const url = import.meta.resolve("@littlepress/aegis/assets/aegis-quickjs-ui/2.1.0/manifest.json");
    const manifest = parseAegisUiRuntimeManifest(fs.readFileSync(new URL(url), "utf8"));
    cachedImageLimits = manifest.image_limits ?? null;
  } catch {
    cachedImageLimits = null;
  }
  return cachedImageLimits;
}

const FAILURES: Readonly<Record<string, [string, string]>> = {
  cpu_limit: ["CPU_LIMIT", "The program ran too long in one step. Look for a loop that never ends, or do less work per frame."],
  job_limit: ["CPU_LIMIT", "Too many promise callbacks ran in one step."],
  turn_too_large: ["OUTPUT_LIMIT", "The program changed too much in one step. Render fewer elements, draw many objects on one <canvas>, or use a built-in Points3D layout instead of very long positions or Line3D points."],
  node_limit: ["NODE_LIMIT", "The program rendered more than 4000 elements. Draw many objects on one <canvas> instead."],
  depth_limit: ["NODE_LIMIT", "Elements are nested more than 64 levels deep."],
  text_too_large: ["OUTPUT_LIMIT", "One text node is longer than 4096 bytes."],
  attribute_too_large: ["OUTPUT_LIMIT", "One attribute value is too long. For Points3D use a built-in layout, or fewer positions (the rest of count gathers around them)."],
  canvas_limit: ["NODE_LIMIT", "The program uses more than 16 canvases."],
  canvas_command_limit: ["OUTPUT_LIMIT", "More than 20000 drawing commands went to one canvas in one step."],
  listener_limit: ["NODE_LIMIT", "The program registered more than 2000 event listeners."],
  image_limit: ["NODE_LIMIT", "The program exceeded the Host image limits declared in the 2.1.0 runtime manifest."],
  empty_first_frame: ["EMPTY_FIRST_FRAME", "The program rendered nothing visible."],
  scene_limit: ["NODE_LIMIT", "The 3D scenes ask for too much: at most 4 scenes, 1500 scene nodes, 300000 vertices in all and 100000 built or rebuilt in one step. A 128 × 128 surface is 16384 vertices; an InstancedMesh3D costs its shape's vertices once per instance (a box is 24, a default sphere 561). Use fewer or smaller surfaces, and change only position, rotation or scale while animating."],
  content_limit: ["OUTPUT_LIMIT", "The program holds more than 8 MB of attribute, style and text values on the page."],
  trial_time: ["CPU_LIMIT", "The program was too slow: its trial frames took more than 5 seconds together. Do less work per frame."],
};
const UNSUPPORTED_HINTS: Readonly<Record<string, string>> = {
  tag: "The display replaces this tag with an inert container.",
  attribute: "The display leaves this attribute out.",
  style: "The display leaves this style out.",
  event: "The display does not deliver this event.",
  canvas: "The display skips this drawing call.",
  "input type": "The display shows a text input instead.",
  scene: "A scene draws only its first 500 objects. Use fewer objects, or join them: one Line3D through many points, one Surface3D instead of many boxes.",
  surface: "Give a Surface3D exactly rows × cols values. Missing ones are drawn at height 0 and extra ones are ignored.",
};

/**
 * Compiles an authored program and tries it in the same QuickJS runtime and with the same
 * operation checks a Host uses, without a page. A program that passes is tried once more with a
 * Host appearance whose text is twice the usual size, so one that breaks when the Host gives an
 * appearance or large text is caught. It does not prove layout (text that overflows its box),
 * touch behaviour or that the program does what was asked.
 */
export async function checkUiProgram(request: UiCheckRequest): Promise<UiCheckResult> {
  const started = performance.now();
  const source = typeof request?.source === "string" ? request.source : "";
  const diagnostics: UiDiagnostic[] = [];
  const result: UiCheckResult = {
    status: "invalid", target: AEGIS_UI_TARGET, diagnostics, sourceBytes: utf8Bytes(source),
    unsupported: [], timings: { compileMs: 0, trialMs: null, totalMs: 0 },
  };
  let compilation: ReturnType<typeof compileUiProgram>;
  try {
    compilation = compileUiProgram(source, { sceneScripts: request?.sceneScripts === true });
  } catch (error) {
    // A fault in the compiler is not a verdict on the program: no conclusion, nothing to deliver.
    diagnostics.push({ severity: "error", phase: "source", code: "COMPILE_FAILED", line: 1, column: 1, message: `The program could not be compiled: ${String((error as Error)?.message ?? error).slice(0, 200)}` });
    result.status = "incomplete";
    result.timings.compileMs = result.timings.totalMs = performance.now() - started;
    return result;
  }
  result.timings.compileMs = result.timings.totalMs = performance.now() - started;
  diagnostics.push(...compilation.diagnostics);
  if (!compilation.ok || compilation.compiled === undefined) return result;
  result.compiledBytes = utf8Bytes(compilation.compiled);
  if (compilation.usesSceneScripts) result.sceneScripts = true;
  const imageLimits = manifestImageLimits();
  const trialStarted = performance.now();
  let trial: Awaited<ReturnType<typeof trialRun>>;
  try {
    trial = await trialRun(compilation.compiled, { state: request.state, environment: request.environment, frames: request.frames, imageLimits, text: true });
  } catch (error) {
    diagnostics.push({ severity: "error", phase: "run", code: "TRIAL_UNAVAILABLE", line: 1, column: 1, message: `The trial run could not start: ${String((error as Error)?.message ?? error).slice(0, 200)}` });
    result.status = "incomplete";
    result.timings.totalMs = performance.now() - started;
    return result;
  }
  // The same program again with large text. Only a program that passed the first run gets here.
  let largeText: Awaited<ReturnType<typeof trialRun>> | undefined;
  if (trial.status === "ok") {
    try {
      largeText = await trialRun(compilation.compiled, { state: request.state, environment: largeTextEnvironment(request.environment), frames: request.frames, imageLimits });
    } catch (error) {
      diagnostics.push({ severity: "error", phase: "run", code: "TRIAL_UNAVAILABLE", line: 1, column: 1, message: `The large-text trial run could not start: ${String((error as Error)?.message ?? error).slice(0, 200)}` });
      result.status = "incomplete";
      result.timings.totalMs = performance.now() - started;
      return result;
    }
  }
  result.timings.trialMs = performance.now() - trialStarted;
  result.timings.totalMs = performance.now() - started;
  const usesHostImage = Boolean(
    compilation.usesHostImage
    || (trial.stats.tags["lp-image"] ?? 0) > 0
    || (largeText?.stats.tags["lp-image"] ?? 0) > 0,
  );
  const usesCanvasExport = Boolean(
    compilation.usesCanvasExport
    || (trial.stats.tags["lp-canvas-export"] ?? 0) > 0
    || (largeText?.stats.tags["lp-canvas-export"] ?? 0) > 0,
  );
  if (usesHostImage || usesCanvasExport) {
    result.target = AEGIS_UI_IMAGE_TARGET;
    if (usesHostImage) {
      result.imageKeys = [...new Set([...(trial.imageKeys ?? []), ...(largeText?.imageKeys ?? [])])].sort();
    }
  }
  // The cinematic scene needs 2.2.0 (2.3.0 with the pieces above): its nodes seen in a trial run, or its props in the source
  // (a transition or sky only set later is still found). 2.2.0 keeps the 2.1.0 image contract.
  const usesScene = SCENE_TAGS.some(tag => (trial.stats.tags[tag] ?? 0) > 0 || (largeText?.stats.tags[tag] ?? 0) > 0) || SCENE_SOURCE.test(source) || (compilation.scene3dProps ?? []).includes("mirror")
    || (/<Scene3D\b/.test(source) && DRAWN_SOURCE.test(source));
  if (usesScene) result.target = AEGIS_UI_CINEMATIC_TARGET;
  // 2.3.0 (instanced meshes, procedural reflections, edge lines) contains everything 2.2.0 draws.
  const usesSceneV3 = SCENE_V3_TAGS.some(tag => (trial.stats.tags[tag] ?? 0) > 0 || (largeText?.stats.tags[tag] ?? 0) > 0)
    || Object.keys(trial.stats.sceneAttributes ?? {}).length > 0 || Object.keys(largeText?.stats.sceneAttributes ?? {}).length > 0
    || compilation.usesSceneV3 === true || (compilation.scene3dProps ?? []).some(prop => prop === "reflections" || prop === "edges" || prop === "collide");
  if (usesSceneV3) result.target = AEGIS_UI_SCENE_TARGET;
  result.smoke = {
    bootMs: trial.bootMs, firstRenderMs: trial.firstRenderMs, maxTurnMs: trial.maxTurnMs, nodes: trial.nodes, frames: trial.frames,
    wantsFrame: trial.wantsFrame, interacted: trial.interacted !== undefined, reports: trial.reports, requests: trial.requests, logs: trial.logs,
    ...(trial.text === undefined ? {} : { text: trial.text }),
  };
  result.unsupported = trial.unsupported;
  for (const entry of trial.unsupported) {
    const kind = entry.what.slice(0, entry.what.indexOf(":"));
    const name = entry.what.slice(entry.what.indexOf(":") + 1);
    diagnostics.push({ severity: "warning", phase: "run", code: "UNSUPPORTED", line: 1, column: 1, message: `Unsupported ${kind}: ${name}${kind === "scene" ? ` (${entry.count} left out)` : entry.count > 1 ? ` (${entry.count} times)` : ""}.`, hint: UNSUPPORTED_HINTS[kind] });
  }
  // Only a program that passed both trials is handed out for delivery. One with a 3D scene is run
  // once more while its scene is recorded, and what the camera shows, things moving through each
  // other and names covering each other come back as warnings (see scene-report.ts).
  if (trial.status === "ok" && largeText?.status === "ok") {
    if ((trial.stats.tags["lp-scene3d"] ?? 0) > 0) {
      const sceneStarted = performance.now();
      try {
        const traced = await trialRun(compilation.compiled, { state: request.state, environment: request.environment, frames: SCENE_FRAMES, frameMs: SCENE_FRAME_MS, imageLimits, sceneTrace: true });
        if (traced.scene) {
          diagnostics.push(...sceneReport(traced.scene).diagnostics);
          // 2.3.0 steers moving shapes around still ones (the trace shows them steered), so a scene with movers needs it.
          if (movesShapes(traced.scene)) result.target = AEGIS_UI_SCENE_TARGET;
        }
      } catch {
        // The scene review only advises; a program that passed both trials is still delivered.
      }
      result.timings.trialMs = (result.timings.trialMs ?? 0) + performance.now() - sceneStarted;
      result.timings.totalMs = performance.now() - started;
    }
    result.status = "ok"; result.compiled = compilation.compiled; return result;
  }
  const failed = trial.status === "ok" ? largeText! : trial;
  // A failure seen only with large text says so, and how to avoid it.
  const largeTextOnly = failed !== trial;
  const failure = failed.failure ?? { code: "program_error" };
  const at = failure.line ? compilation.locate(failure.line, failure.column ?? 1) : { line: 1, column: 1 };
  const known = FAILURES[failure.code];
  const prefix = largeTextOnly ? "With large text from the app: " : "";
  const largeTextHint = "The app may give lp.environment.appearance (with text sizes up to about twice the usual) or leave it out. Check that it is there before reading it, and do not size text from a fixed number of pixels.";
  if (known) diagnostics.push({ severity: "error", phase: "run", code: known[0], ...at, message: prefix + (failure.message ?? known[1]), ...(failure.message || largeTextOnly ? { hint: largeTextOnly ? largeTextHint : known[1] } : {}) });
  else diagnostics.push({ severity: "error", phase: "run", code: failure.code === "program_error" ? "RUNTIME_ERROR" : failure.code.toUpperCase(), ...at, message: prefix + (failure.message ? `${failure.name ?? "Error"}: ${failure.message}` : `The program stopped: ${failure.code}.`), ...(largeTextOnly ? { hint: largeTextHint } : {}) });
  return result;
}
