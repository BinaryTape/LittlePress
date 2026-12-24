import type { UiTrialEnvironment } from "@littlepress/aegis/trial";

export type UiCheckPhase = "source" | "parse" | "policy" | "run" | "scene";

export interface UiDiagnostic {
  /** An error makes the result `invalid`; a warning is something the runtime left out. */
  severity: "error" | "warning";
  phase: UiCheckPhase;
  code: string;
  /** One-based line and column in the authored source. Whole-program records use 1:1. */
  line: number;
  column: number;
  message: string;
  hint?: string;
}

export interface UiCheckRequest {
  /** The authored program: one file, JSX allowed, `import` of React and `export default` allowed. */
  source: string;
  /** Host inputs for the trial run. Default: revision 0 with no inputs. */
  state?: { revision: number; inputs: Record<string, unknown> };
  /**
   * The Host environment for the trial run. The check also tries the program once more with this
   * environment and a large-text appearance (built-in colours, every text size doubled).
   */
  environment?: UiTrialEnvironment;
  /** Display frames simulated after the first render. Default 30. */
  frames?: number;
  /**
   * Accept `<ThreeScene>`, whose `draw` function draws with three.js. Only for a Host that mounts the
   * program with `sceneScripts: true`; without it such a program is `invalid`. Default false.
   */
  sceneScripts?: boolean;
}

export interface UiCheckResult {
  /**
   * `ok`: compiled, rendered a first frame, ran the simulated frames and one click without an
   * error, also with large text. `invalid`: at least one error diagnostic. `incomplete`: the compiler or the trial failed to run, so there is no conclusion.
   */
  status: "ok" | "invalid" | "incomplete";
  target: { runtimeId: "aegis-quickjs-ui"; runtimeVersion: "2.0.0" | "2.1.0" | "2.2.0" | "2.3.0" };
  diagnostics: UiDiagnostic[];
  /**
   * The script to deliver as the artifact source. Present only when `status` is `ok`: a program
   * that failed or did not finish the trial has nothing to deliver. `compiledBytes` is still
   * reported whenever compilation succeeded.
   */
  compiled?: string;
  sourceBytes: number;
  compiledBytes?: number;
  /** Distinct opaque `imageKey` values referenced via `<HostImage>` (present for `2.1.0` programs). */
  imageKeys?: string[];
  /**
   * `true` for a program with a `<ThreeScene>`: mount it with `sceneScripts: true`. The names its `draw`
   * function uses are checked; the function itself is never run here.
   */
  sceneScripts?: boolean;
  /** What the trial observed. Present when the program was run. */
  smoke?: {
    bootMs: number;
    firstRenderMs: number;
    maxTurnMs: number;
    nodes: number;
    frames: number;
    wantsFrame: boolean;
    interacted: boolean;
    reports: { name: string; data: unknown }[];
    requests: { kind: string; name?: string }[];
    logs: [string, string][];
    /** What the page says at the start, before the click, elements a space apart. Text drawn on a canvas is not in it. */
    text?: string;
  };
  /** Tags, attributes, styles or events the display would leave out, with how often. */
  unsupported: { what: string; count: number }[];
  timings: { compileMs: number; trialMs: number | null; totalMs: number };
}

export const AEGIS_UI_TARGET = Object.freeze({ runtimeId: "aegis-quickjs-ui", runtimeVersion: "2.0.0" } as const);
export const AEGIS_UI_IMAGE_TARGET = Object.freeze({ runtimeId: "aegis-quickjs-ui", runtimeVersion: "2.1.0" } as const);
/** Programs that use the cinematic 3D scene (points, ocean, flock, shafts, sky, bloom, transitions) need 2.2.0, which also keeps the 2.1.0 image contract. */
export const AEGIS_UI_CINEMATIC_TARGET = Object.freeze({ runtimeId: "aegis-quickjs-ui", runtimeVersion: "2.2.0" } as const);
/** Programs with instanced meshes, procedural scene reflections, edge lines, `ThreeScene` or the board components need 2.3.0, which keeps the 2.2.0 scene. */
export const AEGIS_UI_SCENE_TARGET = Object.freeze({ runtimeId: "aegis-quickjs-ui", runtimeVersion: "2.3.0" } as const);
