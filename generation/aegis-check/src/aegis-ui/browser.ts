// Browser entry of the Aegis UI checker, for a Host that runs it in a web view (the iOS
// on-device answer compiler, generation/answer-core/swift). `scripts/build-browser.mjs` bundles
// it with the WASI builds of oxc; the Host calls `globalThis.littlepressAegisCheck(source)`.
//
// The verdict mirrors `aegisRunner` in generation/answer/src/scripts.ts, except that the Host
// pins the runtime: it hashes the `manifest.json` of `runtimeVersion` it ships beside this bundle.
// A Host that writes programs itself (the iOS demo's on-device Aegis) passes the starting values
// of the program's inputs as `state`, and reads `problems` to ask the model for one repair. With
// `sceneScripts` such a program may draw with three.js, when the Host will mount it that way.
//
// `globalThis.littlepressAegisLiveStep(input)` is the whole loop of writing such a program
// (live-writer.ts), one step at a time: `{ request }` first, then `{ state, answer }` with the state
// of the step before and what the model answered. The Host sends each prompt to its own model.
import { checkUiProgram } from "./check.js";
import { advanceLive, startLive, type LiveHost, type LiveNext, type LiveRequest, type LiveState } from "./live-writer.js";
import type { UiCheckRequest, UiDiagnostic } from "./types.js";

const CHECKER_CODE = /^[A-Z][A-Z0-9_]{0,39}$/;

export interface BrowserVerdict {
  status: "ok" | "invalid" | "unavailable";
  /** The first error code for `invalid`, a reason for `unavailable`, empty for `ok`. */
  code: string;
  /** Compiled JavaScript; only for `ok`. */
  compiled?: string;
  /** The `aegis-quickjs-ui` version the program was checked against; only for `ok`. */
  runtimeVersion?: string;
  /** `true` for a program with a `<ThreeScene>`: mount it with `sceneScripts` on. */
  sceneScripts?: boolean;
  /** Up to five errors as a model reads them ("line 3: message (hint)"); only for `invalid`. */
  problems?: string[];
}

export interface BrowserCheckOptions {
  /** Host state the trial run starts from. */
  state?: UiCheckRequest["state"];
  /** The Host mounts the program with `sceneScripts` on; without it a `<ThreeScene>` is `invalid`. */
  sceneScripts?: boolean;
}

const MAX_PROBLEMS = 5;

function describe(item: UiDiagnostic): string {
  const where = item.line ? `line ${item.line}: ` : "";
  const hint = item.hint ? ` (${item.hint})` : "";
  return `${where}${item.message}${hint}`.slice(0, 400);
}

export async function checkForHost(source: string, options: BrowserCheckOptions = {}): Promise<BrowserVerdict> {
  let result;
  try {
    result = await checkUiProgram({ source, ...(options.state === undefined ? {} : { state: options.state }), sceneScripts: options.sceneScripts === true });
  } catch {
    return { status: "unavailable", code: "CHECKER_FAILED" };
  }
  if (result.status === "invalid") {
    const errors = result.diagnostics.filter((item) => item.severity === "error");
    const code = errors[0]?.code;
    return {
      status: "invalid",
      code: typeof code === "string" && CHECKER_CODE.test(code) ? code : "",
      problems: errors.slice(0, MAX_PROBLEMS).map(describe),
    };
  }
  if (result.status !== "ok") return { status: "unavailable", code: "CHECKER_FAILED" };
  if (!result.compiled) return { status: "unavailable", code: "NO_OUTPUT" };
  return { status: "ok", code: "", compiled: result.compiled, runtimeVersion: result.target.runtimeVersion, ...(result.sceneScripts ? { sceneScripts: true } : {}) };
}

// The guide files scripts/build-browser.mjs writes beside the bundle.
async function guideFile(name: string): Promise<string> {
  const response = await fetch(new URL(`./guide/${name}`, import.meta.url));
  if (!response.ok) throw new Error(`guide/${name} is missing beside the checker`);
  return response.text();
}

const liveHost: LiveHost = {
  async texts(sceneScripts) {
    const names = [sceneScripts ? "scene-authoring-guide.md" : "authoring-guide.md", "live-program-rules.md", "live-scene-rule.md"];
    const [guide = "", rules = "", sceneRule = ""] = await Promise.all(names.map(guideFile));
    return { guide, rules, sceneRule };
  },
  check: checkUiProgram,
};

export function liveStep(input: { request: LiveRequest } | { state: LiveState; answer: string }): Promise<LiveNext> {
  return "state" in input ? advanceLive(input.state, input.answer, liveHost) : startLive(input.request, liveHost);
}

Object.assign(globalThis, { littlepressAegisCheck: checkForHost, littlepressAegisLiveStep: liveStep });
