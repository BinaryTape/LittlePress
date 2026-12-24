/** What a Host passes as `environment.appearance`; see `AegisUiAppearance` in the contracts package. */
export interface UiTrialAppearance {
  color: Record<"bg" | "surface" | "border" | "text" | "muted" | "accent" | "accentText" | "positive" | "danger" | "warning" | "track", string>;
  text: { body: number; title: number; heading: number; caption: number };
  boldText: boolean;
  minTouchTarget: number;
  controlHeight: number;
  radius: { control: number; card: number; pill: number };
  space: { gap: number; cardPadding: number; cardGap: number };
}
export interface UiTrialEnvironment { theme: "light" | "dark"; locale: string; reducedMotion: boolean; appearance?: UiTrialAppearance }
export interface UiTrialOptions {
  state?: { revision: number; inputs: Record<string, unknown> };
  environment?: UiTrialEnvironment;
  viewport?: { width: number; height: number };
  /** Display frames to simulate after the first render. Default 30, at most 240. */
  frames?: number;
  /** Time everything after the first render may take together, in milliseconds. Default 5000; past it the trial fails with `trial_time`. */
  budgetMs?: number;
  /** Milliseconds the clock advances per simulated frame. Default 16, clamped to 1..100. */
  frameMs?: number;
  /** Record the 3D scene tree and every change to it into `result.scene`. Default false. */
  sceneTrace?: boolean;
  /** Put what the page says after the frames, before the click, into `result.text`. Default false. */
  text?: boolean;
  /** Activate the first clickable control once. Default true. */
  interact?: boolean;
  /** What `lp.invoke` resolves with. Default `{ status: "cancelled" }`. */
  actionResult?: unknown;
  /** Verified `image_limits` from the 2.1.0 runtime manifest; omit to check against 2.0.0 without `<HostImage>`. */
  imageLimits?: {
    max_bytes: number;
    total_bytes: number;
    max_pixels: number;
    max_side: number;
    max_keys: number;
    max_nodes: number;
    media_types: readonly ("image/png" | "image/jpeg" | "image/webp")[];
  } | null;
}
export interface UiTrialSceneNode { id: number; tag: string; parent: number | null; attributes: Record<string, string> }
/** `nodes` holds every tracked descendant of this `lp-scene3d`, in insertion order. */
export interface UiTrialScene { id: number; attributes: Record<string, string>; nodes: UiTrialSceneNode[] }
export type UiTrialSceneChange =
  | { frame: number; id: number; name: string; value: string | null }
  | { frame: number; id: number; added: { tag: string; parent: number | null; attributes: Record<string, string> } }
  | { frame: number; id: number; removed: true };
export interface UiTrialSceneTrace {
  frameMs: number;
  /** After the first render and its drained Host replies, before any simulated frame. */
  first: UiTrialScene[];
  /** When the trial finishes, also when it ends early. */
  last: UiTrialScene[];
  /** Every tracked change after `first`; `frame` is `result.frames` at the time. */
  changes: UiTrialSceneChange[];
  /** True when more than 20000 changes happened; recording stops at 20000. */
  truncated: boolean;
}
export interface UiTrialResult {
  status: "ok" | "invalid";
  failure?: { code: string; name?: string; message?: string; line?: number; column?: number; operation?: unknown };
  bootMs: number;
  firstRenderMs: number;
  nodes: number;
  wantsFrame: boolean;
  wantsTimer?: number;
  frames: number;
  maxTurnMs: number;
  interacted?: string;
  requests: { kind: string; name?: string }[];
  reports: { name: string; data: unknown }[];
  logs: [string, string][];
  unsupported: { what: string; count: number }[];
  /** Distinct opaque `imageKey` values rendered by `<HostImage>` during the trial (sorted). */
  imageKeys: string[];
  /** Present when `sceneTrace` is on. */
  scene?: UiTrialSceneTrace;
  /**
   * Present when `text` is on and the frames ran: the text in reading order, elements a space apart, at
   * most 20,000 characters. Text drawn on a canvas is not in it.
   */
  text?: string;
  /** `sceneAttributes` counts the 2.3.0 scene attributes set, by `"<tag> <attribute>"` (`lp-scene3d reflections`, `lp-mesh emissive-intensity`). */
  stats: { elements: number; texts: number; textLength: number; canvasCommands: number; listeners: number; tags: Record<string, number>; sceneAttributes: Record<string, number> };
}
/** Runs a compiled program in QuickJS with the runtime's own checks and no page. */
export function trialRun(programSource: string, options?: UiTrialOptions): Promise<UiTrialResult>;
export const UI_LIMITS: Readonly<Record<string, number>>;
/** `environment` (default light, `en`) with the built-in colours and every text size doubled. */
export function largeTextEnvironment(environment?: UiTrialEnvironment): UiTrialEnvironment & { appearance: UiTrialAppearance };
/** What a program may use, as plain data. */
export const UI_CATALOG: Readonly<{
  htmlTags: string[]; svgTags: string[]; inertTags: string[]; inputTypes: string[]; styleProperties: string[];
  events: string[]; globalEvents: string[]; canvasMethods: string[]; canvasProperties: string[];
  components: string[]; hooks: string[]; sceneComponents: string[];
  /** Names the `draw` function of a `<ThreeScene>` finds ready, besides plain JavaScript: `THREE`, the kit, `values`, `onValues`, `send`. */
  sceneScriptNames: string[];
}>;
