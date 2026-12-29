import { Mic, Square } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { useInterfaceLanguage, useUiText } from "../../../shared/useInterfaceLanguage";
import { Composer, ComposerExample, composerText, exampleShown, putExample, takesExample } from "../../Composer";
import { MenuSelect } from "../../MenuSelect";
import { OptionsPanel, useOptionsPanel } from "../../flow/options/OptionsPanel";
import {
  LiveError, artifactUrl, listProfiles, openEvents, readKnowledge, saveKnowledge, sendTurn, sendUiEvent, setSources, setThinking,
  startSession, voiceToken, type LiveEvent, type LiveProfile, type Thinking, type UiInput
} from "./liveApi";
import { type Build, BuildCard } from "./BuildCard";
import { createSurface, type Surface, type SurfaceEvent } from "./surface";
import { VoiceBar } from "./VoiceBar";
import { providerNames, providers } from "./voice";
import type { ToolCall, VoiceProvider, VoiceSession, VoiceState } from "./voice/types";

declare const __LP_UI_PROGRAM_MANIFEST_SHA256__: string;
declare const __LP_UI_PROGRAM_MANIFEST_210_SHA256__: string;
declare const __LP_UI_PROGRAM_MANIFEST_220_SHA256__: string;
declare const __LP_UI_PROGRAM_MANIFEST_230_SHA256__: string;

// A "build" line shows the build of program `job` (see BuildCard) instead of text.
type Line = { id: number; role: "user" | "assistant" | "agent" | "error" | "note" | "build"; text: string; open: boolean; job?: string };
type Sources = { local: boolean; web: boolean };
type Reply = (result: Record<string, unknown>) => void;

/**
 * The value the voice model means. It is told the exact names, but it often says what the user
 * said instead ("pendulum length", "length" for `length_m`), so a name that points at exactly one declared
 * value is accepted: same letters ignoring case and separators, part of the name, or the
 * value's description.
 */
function findInput(inputs: readonly UiInput[], given: string): UiInput | undefined {
  const plain = (text: string) => text.toLowerCase().replace(/[\s_\-()（）]/g, "");
  const want = plain(given);
  if (!want) return undefined;
  const only = (test: (item: UiInput) => boolean) => {
    const found = inputs.filter(test);
    return found.length === 1 ? found[0] : undefined;
  };
  return inputs.find((item) => item.name === given)
    ?? only((item) => plain(item.name) === want)
    ?? only((item) => plain(item.description ?? "") === want)
    ?? only((item) => plain(item.name).includes(want) || want.includes(plain(item.name)))
    ?? only((item) => {
      const about = plain(item.description ?? "");
      return about !== "" && (about.includes(want) || want.includes(about));
    });
}

/** Refused only because too many requests of this conversation are still waiting; nothing is used up. */
const busy = (error: unknown) => error instanceof LiveError && error.status === 429 && error.code === "busy";
/** Not an answer of the service: the page itself did not send, or dropped what came back. */
const unsentCode = (error: unknown) => (error instanceof LiveError && error.status === 0 ? error.code : undefined);

/** How a program that was announced as ready ended up: running, not running, or overtaken before it ran. */
type Mounted = "mounted" | "failed" | "replaced";
const THINKING_KEY = "littlepress.aegisLive.thinking";
function readThinking(): Thinking {
  try {
    const kept = localStorage.getItem(THINKING_KEY);
    return kept === "none" || kept === "low" || kept === "high" ? kept : null;
  } catch { return null; }
}
/** Whether new screens may draw 3D with their own three.js code; sent with every request. */
const SCENE_SCRIPTS_KEY = "littlepress.aegisLive.sceneScripts";
function readSceneScripts(): boolean {
  try { return localStorage.getItem(SCENE_SCRIPTS_KEY) === "on"; } catch { return false; }
}
// When the browser has given up on the event stream, the page opens it again this long after
// each failure, then stops until the next request.
const REOPEN_AFTER_MS = [1000, 2000, 5000, 10000];
// A request whose answer has not come, with no event at all for this long, is no longer waited for.
const SILENCE_LIMIT_MS = 120_000;
// A program that neither runs nor fails within this time is not announced.
const MOUNT_LIMIT_MS = 20_000;

/**
 * Calls `done` once the page has been in view for `ms` in total. A page that is hidden (a tab in
 * the background, a minimised window) gets no frames from the browser, so a program cannot start
 * there: that time says nothing about whether it will.
 */
function afterInView(ms: number, done: () => void): void {
  let left = ms, since = 0, timer: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    if (document.visibilityState === "hidden") {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = undefined;
      left -= performance.now() - since;
    } else if (timer === undefined) {
      since = performance.now();
      timer = setTimeout(() => { document.removeEventListener("visibilitychange", check); done(); }, Math.max(0, left));
    }
  };
  document.addEventListener("visibilitychange", check);
  check();
}

/**
 * The assistant on the Aegis page: the conversation and the composer on the left, the program
 * the assistant wrote on the right, half and half. Typing and talking do the same thing: the
 * request goes to the text agent, which may look things up and have a program written; the
 * program then runs in the sandboxed runtime, and what the user does in it goes back to the
 * agent as text. "Change the length to two metres" changes the running program at once.
 */
export function AegisLive() {
  const t = useUiText();
  const language = useInterfaceLanguage();
  const languageRef = useRef(language);
  languageRef.current = language;
  const options = useOptionsPanel();
  const noteId = useId();
  const knowledgeId = useId();
  const [shell, setShell] = useState<HTMLDivElement | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const surface = useRef<Surface | null>(null);

  const [profiles, setProfiles] = useState<LiveProfile[]>([]);
  const [profileId, setProfileId] = useState<string | null>(null);
  const [session, setSession] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [text, setText] = useState("");
  const [waiting, setWaiting] = useState(0);
  const [banner, setBanner] = useState<{ text: string; bad: boolean } | null>(null);
  // A request is with the agent and nothing about its interface has come back yet: the stage says
  // so at once (the agent may first think or look something up for a few seconds).
  const [handedOff, setHandedOff] = useState(false);
  const [hasProgram, setHasProgram] = useState(false);
  // Every interface written or changed in this conversation, and the one on the stage.
  const [builds, setBuilds] = useState<Record<string, Build>>({});
  const [onStage, setOnStage] = useState<{ title: string; version: number } | null>(null);
  // How much the model thinks before writing a screen; kept for the next visit.
  const [thinking, setThinkingState] = useState<Thinking>(() => readThinking());
  const thinkingRef = useRef(thinking);
  const [sceneScripts, setSceneScriptsState] = useState(readSceneScripts);
  const sceneScriptsRef = useRef(sceneScripts);
  // One choice at a time, so a quick Off then High cannot arrive High then Off.
  const thinkingQueue = useRef<Promise<void>>(Promise.resolve());
  const [sources, setSourceState] = useState<Sources>({ local: false, web: true });
  const [knowledge, setKnowledge] = useState("");
  const [knowledgeNote, setKnowledgeNote] = useState("");
  const [isRenewing, setIsRenewing] = useState(false);
  const [provider, setProvider] = useState<VoiceProvider>(() => (Object.keys(providers)[0] as VoiceProvider | undefined) ?? "openai");
  const [voiceState, setVoiceState] = useState<VoiceState>("idle");
  const [voiceDetail, setVoiceDetail] = useState("");
  const [muted, setMuted] = useState(false);

  // What event handlers need without re-subscribing: the conversation, the declared values of
  // the program on screen, the live voice session and what the person chose by hand.
  const live = useRef({ session: "", inputs: [] as UiInput[], voice: null as VoiceSession | null, voiceState: "idle" as VoiceState, nextLine: 1, lastUserTranscript: "", heardAt: 0 });
  const chosen = useRef({ local: false, web: false });
  // Counts the conversations of this page. What started in an earlier one (a slow start, a slow
  // read, a program that mounts late, a notice for the voice) is dropped when it comes back,
  // instead of landing in the conversation that is on screen now.
  const conversation = useRef(0);
  const knowledgeTouched = useRef(false);
  const hasActivity = useRef(false);
  const drawn = useRef(new Map<string, { mounted: Promise<Mounted>; settle: (how: Mounted) => void }>());
  // The programs of this conversation in the order they were asked for, and the place of the one
  // shown last. Two can be in the making at once and the earlier one may finish later: it must
  // not take the place of the newer one.
  const order = useRef({ jobs: [] as string[], shown: -1 });
  // What a replacement conversation is started with: what the page shows now.
  const shown = useRef({ profileId: null as string | null, sources: { local: false, web: true } as Sources, knowledge: "" });
  shown.current = { profileId, sources, knowledge };
  const stream = useRef<{ session: string; open: Promise<void>; opened: () => void; isOpen: boolean } | null>(null);
  const streamLost = useRef(false);
  const lastEvent = useRef(0);
  const [streamTry, setStreamTry] = useState(0);
  const renewing = useRef<{ session: string; done: Promise<void> } | null>(null);
  const quiet = useRef(new Map<string, { timer: ReturnType<typeof setTimeout>; latest: (() => void) | null }>());
  // What happens on a program the service does not know (its conversation was replaced) is no
  // longer sent.
  const unsent = useRef({ jobs: new Set<string>() });

  const stillWorking = t(
    "The assistant is still working on what you asked before, so this was not sent. Send it again when it has answered.",
    "上一句还在处理，这一句没有发出去。等助手答完再发一次。",
  );
  const waitingNow = useRef(0);
  waitingNow.current = waiting;
  const words = useRef({ connectionLost: "", notShown: "", noResult: "" });
  words.current = {
    noResult: t("no result arrived before the connection was lost", "连接断开前没有等到结果"),
    connectionLost: t(
      "The connection to the assistant was lost, so the answer to your last request cannot arrive. Ask again to reconnect.",
      "和助手的连接断了，上一句的回答收不到了。再问一次会重新连接。",
    ),
    // For the voice model, like the service's own notices.
    notShown: "[UI] The interface could not be shown on this device. Tell the user briefly; they can ask again.",
  };
  const noAnswer = t(
    "No answer has arrived for two minutes, so the page stopped waiting. Ask again.",
    "两分钟没有等到回答，页面不再等了。可以再问一次。",
  );
  const notConnected = t(
    "The connection to the assistant is down, so this was not sent. Try again in a moment.",
    "和助手的连接还没恢复，这一句没有发出去。过一会儿再试。",
  );
  const explain = useCallback((error: unknown) => {
    if (busy(error)) return stillWorking;
    if (unsentCode(error) === "offline") return notConnected;
    return error instanceof Error ? error.message : String(error);
  }, [notConnected, stillWorking]);

  const say = useCallback((role: Line["role"], words: string, final = true) => {
    hasActivity.current = true;
    setLines((before) => {
      // A line that is still being spoken grows in place, also when someone else's line was
      // written after it: the text agent can answer before the voice has finished its sentence,
      // and the end of that sentence must not become a second copy of it.
      for (let index = before.length - 1; index >= 0; index--) {
        const line = before[index];
        if (line.open && line.role === role) return [...before.slice(0, index), { ...line, text: words, open: !final }, ...before.slice(index + 1)];
      }
      return [...before, { id: live.current.nextLine++, role, text: words, open: !final }];
    });
  }, []);
  // Nothing more will be heard about the requests in flight (the stream is gone, or the answer
  // never came): the stage stops saying that an interface is on its way.
  const endBuilding = useCallback(() => {
    setHandedOff(false);
    setBanner((now) => (now && !now.bad ? null : now));
    // The stream that would bring their result is gone, and events are not sent again.
    setBuilds((before) => {
      const stopped = Object.entries(before).filter(([, build]) => build.status === "working");
      if (stopped.length === 0) return before;
      const now = performance.now(), next = { ...before };
      for (const [jobId, build] of stopped) next[jobId] = { ...build, status: "failed", ms: now - build.startedAt, reason: words.current.noResult };
      return next;
    });
  }, []);
  // A build card grows as its steps come in: keep the newest words in view.
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [lines, builds]);

  // ---- The program area --------------------------------------------------------------
  // What happens on a program goes to the text agent. A dragged slider reports many times a
  // second and the agent only needs where it ended up, so each name is sent at most every 400 ms.
  const forward = useCallback((jobId: string, event: SurfaceEvent | { kind: "set"; name: string; data: unknown }) => {
    const stopped = () => unsent.current.jobs.has(jobId);
    if (stopped()) return;
    const key = `${event.kind}:${event.name}`;
    const send = () => {
      if (stopped()) return;
      void sendUiEvent(live.current.session, jobId, event.kind, event.name, event.data).catch((error: unknown) => {
        if (error instanceof LiveError && error.status === 404) unsent.current.jobs.add(jobId);
      });
    };
    const slot = quiet.current.get(key);
    if (slot) { slot.latest = send; return; }
    send();
    const entry = { latest: null as (() => void) | null, timer: setTimeout(() => { quiet.current.delete(key); entry.latest?.(); }, 400) };
    quiet.current.set(key, entry);
  }, []);

  useEffect(() => {
    if (!stage.current) return;
    const made = createSurface(stage.current, {
      environment: {
        theme: document.documentElement.classList.contains("dark") ? "dark" : "light",
        locale: language === "zh" ? "zh-CN" : "en",
        reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      },
      runtimeBase: "/program-assets/aegis-quickjs-ui/",
      manifestSha256: __LP_UI_PROGRAM_MANIFEST_SHA256__,
      // A 3D scene the checker ran on a later runtime (InstancedMesh3D, planRoute, shapes kept
      // out of each other) runs on that one here too.
      versions: {
        "2.1.0": __LP_UI_PROGRAM_MANIFEST_210_SHA256__,
        "2.2.0": __LP_UI_PROGRAM_MANIFEST_220_SHA256__,
        "2.3.0": __LP_UI_PROGRAM_MANIFEST_230_SHA256__,
      },
      credentials: "same-origin",
      onEvent: forward,
      onStatus: (jobId, status) => {
        if (status.status === "ready") drawn.current.get(jobId)?.settle("mounted");
        else if (status.status === "failed" || status.status === "fallback") drawn.current.get(jobId)?.settle("failed");
        else if (status.status === "disposed") drawn.current.get(jobId)?.settle("replaced");
        if (status.status === "failed" || status.status === "fallback") {
          setBanner({ text: t("This interface could not start.", "这个界面没能跑起来。"), bad: true });
        }
      },
    });
    surface.current = made;
    return () => { made.clear(); surface.current = null; };
    // The program area is created once; a change of language applies to the next conversation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- Events from the service ---------------------------------------------------------
  const onEvent = useCallback((event: LiveEvent) => {
    const placeOf = (jobId: string) => {
      const at = order.current.jobs.indexOf(jobId);
      return at < 0 ? order.current.jobs.push(jobId) - 1 : at;
    };
    if (event.type === "say") {
      // Notices are written for the voice model, which turns them into speech. Without voice
      // the agent's answer already arrives as a transcript line and a new program is there to see.
      const tell = (text: string) => {
        const state = live.current.voiceState;
        if (live.current.voice && state !== "closed" && state !== "error" && state !== "idle") live.current.voice.say(text);
      };
      const jobId = event.job_id, pending = jobId ? drawn.current.get(jobId) : undefined;
      if (!pending) { tell(event.text); return; }
      // The notice that announces a program says how to use it. It is spoken only when that
      // program really runs, in the conversation it was made for: not after a failed start, not
      // when a newer program took its place, and not in a conversation started since.
      const mine = conversation.current;
      void pending.mounted.then((how) => {
        if (mine !== conversation.current) return;
        if (how === "mounted" && surface.current?.jobId === jobId) tell(event.text);
        else if (how === "failed") tell(words.current.notShown);
      });
    } else if (event.type === "set") {
      // Checked again as a value the voice model set; the program reports it back as set.
      const jobId = event.job_id, mine = conversation.current;
      const apply = () => setValue.current({ id: "", name: "set_ui_value", args: { name: event.name, value: event.value } }, (result) => {
        if (result.status !== "ok") say("note", t(`${event.name} was not changed: ${String(result.reason ?? "")}`, `${event.name} 没有改：${String(result.reason ?? "")}`));
      });
      if (surface.current?.jobId === jobId) apply();
      // Sent right after its program was made, before it runs here: set it once it does, if it
      // is still the program on screen in this conversation.
      else void drawn.current.get(jobId)?.mounted.then((how) => {
        if (how === "mounted" && mine === conversation.current && surface.current?.jobId === jobId) apply();
      });
    } else if (event.type === "transcript") {
      // A follow-up to something done on a screen is not the answer to a request in flight.
      if (!event.follow_up) {
        setWaiting((count) => Math.max(0, count - 1));
        setHandedOff(false);
      }
      say("agent", event.text);
    } else if (event.status === "started") {
      placeOf(event.job_id);
      setHandedOff(false);
      const revising = Boolean(event.base), title = event.title || event.request?.slice(0, 40) || t("Interface", "界面"), jobId = event.job_id;
      setBuilds((before) => ({ ...before, [jobId]: { title, version: event.version ?? 1, revising, steps: [], startedAt: performance.now(), status: "working" } }));
      hasActivity.current = true;
      setLines((before) => [...before, { id: live.current.nextLine++, role: "build", text: "", open: false, job: jobId }]);
      setBanner({
        text: revising ? t(`Changing: ${title} → v${event.version}…`, `正在修改：${title} → v${event.version}……`)
          : event.title ? t(`Building: ${event.title}…`, `正在做：${event.title}……`) : t("Building the interface…", "正在做界面……"),
        bad: false,
      });
    } else if (event.status === "progress") {
      const jobId = event.job_id;
      setBuilds((before) => {
        const build = before[jobId];
        if (!build || build.status !== "working") return before;
        return { ...before, [jobId]: { ...build, steps: [...build.steps, { step: event.step, ms: event.ms }], tokens: event.output_tokens } };
      });
    } else if (event.status === "ready") {
      setHandedOff(false);
      const jobId = event.job_id, next = event.inputs ?? [], mine = conversation.current, at = placeOf(jobId);
      const finished = event.timing?.[event.timing.length - 1]?.ms, version = event.version ?? 1, title = event.title ?? "";
      setBuilds((before) => {
        const build = before[jobId];
        if (!build) return before;
        // A change keeps the name of the program it changed ("Changing <that> to v2").
        return { ...before, [jobId]: { ...build, status: "ready", title: build.revising ? build.title : title || build.title, version, ms: finished, tokens: event.output_tokens ?? build.tokens, changes: event.changes } };
      });
      if (at < order.current.shown) {
        // Asked for before the program on screen and finished after it: it is not shown, and the
        // notice that follows it is not spoken.
        drawn.current.set(jobId, { mounted: Promise.resolve<Mounted>("replaced"), settle: () => {} });
        return;
      }
      order.current.shown = at;
      // One program at a time: this one takes the place of any that has not run yet.
      for (const earlier of drawn.current.values()) earlier.settle("replaced");
      let settle: (how: Mounted) => void = () => {};
      const mounted = new Promise<Mounted>((resolve) => { settle = resolve; });
      drawn.current.set(jobId, { mounted, settle });
      afterInView(MOUNT_LIMIT_MS, () => settle("failed"));
      surface.current?.show(jobId, artifactUrl(live.current.session, jobId)).then(() => {
        // Also resolves, without mounting, when a newer program or a new conversation overtook it.
        if (mine !== conversation.current || surface.current?.jobId !== jobId) return;
        live.current.inputs = next;
        setHasProgram(true);
        setOnStage({ title, version });
        setBanner(null);
      }, (error: unknown) => {
        settle("failed");
        if (mine !== conversation.current) return;
        setBanner({ text: t(`This interface could not be opened: ${explain(error)}`, `这个界面没能打开：${explain(error)}`), bad: true });
      });
    } else if (event.status === "failed") {
      setHandedOff(false);
      const jobId = event.job_id;
      setBuilds((before) => {
        const build = before[jobId];
        if (!build) return before;
        // The service's own time when it says, like the steps; else the page's.
        const ms = event.timing?.[event.timing.length - 1]?.ms ?? performance.now() - build.startedAt;
        return { ...before, [jobId]: { ...build, status: "failed", ms, reason: event.reason } };
      });
      // A newer program is already on screen: the failure of an older one changes nothing there.
      if (placeOf(event.job_id) < order.current.shown) return;
      setBanner({ text: event.reason ? t(`This interface was not built: ${event.reason}`, `这个界面没做出来：${event.reason}`) : t("This interface was not built.", "这个界面没做出来。"), bad: true });
    }
  }, [explain, say, t]);
  // Assigned below, where the fast path is defined.
  const setValue = useRef<(call: ToolCall, reply: Reply) => void>(() => {});
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  // ---- A conversation ----------------------------------------------------------------------
  const begin = useCallback(async (wanted: string | null) => {
    const mine = ++conversation.current;
    live.current.voice?.stop();
    live.current.session = "";
    live.current.inputs = [];
    live.current.lastUserTranscript = "";
    unsent.current = { jobs: new Set() };
    for (const earlier of drawn.current.values()) earlier.settle("replaced");
    drawn.current.clear();
    order.current = { jobs: [], shown: -1 };
    surface.current?.clear();
    knowledgeTouched.current = false;
    hasActivity.current = false;
    setIsRenewing(false);
    setSession(""); setLines([]); setBuilds({}); setOnStage(null); setBanner(null); setHandedOff(false); setHasProgram(false); setWaiting(0); setProblem(null); setKnowledge(""); setKnowledgeNote("");
    try {
      // The switches as the page shows them now (a ref: this function is made once).
      const now = shown.current.sources, sentThinking = thinkingRef.current;
      const started = await startSession({
        ...(wanted ? { profile: wanted } : {}),
        ...(chosen.current.web ? { web: now.web, search: now.web } : {}),
        ...(chosen.current.local ? { local: now.local } : {}),
        language: languageRef.current,
        thinking: sentThinking,
      });
      // Another scenario was chosen while this one was starting: its conversation is the one that counts.
      if (mine !== conversation.current) return;
      live.current.session = started.session;
      setSession(started.session);
      // Chosen while the conversation was starting, when there was no session to tell.
      if (thinkingRef.current !== sentThinking) sendThinking.current(started.session, thinkingRef.current, sentThinking);
      setSourceState((before) => ({ local: started.local ?? before.local, web: started.web ?? started.search ?? before.web }));
      void readKnowledge(started.session).then((found) => {
        // Not over a later scenario's document, and not over what was typed while this was on its way.
        if (mine === conversation.current && !knowledgeTouched.current) setKnowledge(found.text ?? "");
      }, () => undefined);
    } catch (error) {
      if (mine === conversation.current) setProblem(explain(error));
    }
  }, [explain]);

  const profilesLoad = useRef(0);
  const initialized = useRef(false);
  useEffect(() => () => { live.current.voice?.stop(); }, []);

  useEffect(() => {
    const controller = new AbortController();
    const loadId = ++profilesLoad.current;
    const mine = conversation.current;
    const current = () => !controller.signal.aborted && loadId === profilesLoad.current;
    void (async () => {
      let listed: LiveProfile[] = [], preferred = "default";
      try {
        const found = await listProfiles(controller.signal, language);
        if (!current()) return;
        listed = found.profiles ?? [];
        preferred = found.default ?? preferred;
      } catch (error) {
        if (!current()) return;
        if (!initialized.current && error instanceof LiveError && error.status !== 404) {
          setProblem(explain(error));
          return;
        }
        if (initialized.current) return;
      }
      if (!current()) return;
      if (!initialized.current) {
        initialized.current = true;
        const asked = new URLSearchParams(window.location.search).get("profile");
        const first = listed.find((item) => item.id === asked) ?? listed.find((item) => item.id === preferred) ?? listed[0] ?? null;
        setProfiles(listed);
        setProfileId(first?.id ?? null);
        await begin(first?.id ?? null);
        return;
      }
      setProfiles(listed);
      // Re-check live conversation state after the async profile refresh: if the user sent a
      // message, started voice, edited local knowledge, or switched scenarios while `/profiles`
      // was in flight, keep the active session untouched.
      if (
        mine === conversation.current &&
        !hasActivity.current &&
        !knowledgeTouched.current &&
        waitingNow.current === 0 &&
        !live.current.voice &&
        (live.current.voiceState === "idle" || live.current.voiceState === "closed") &&
        shown.current.profileId
      ) {
        await begin(shown.current.profileId);
      }
    })();
    return () => controller.abort();
    // Load profiles on first mount and refresh them (dropping any stale in-flight request) on language change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language]);

  // The service sends events only to streams that are open, so a request waits for the stream
  // of its conversation (briefly: a stream that cannot open must not hold the request for ever).
  const streamOf = useCallback((id: string) => {
    if (stream.current?.session !== id) {
      const entry = { session: id, open: Promise.resolve(), opened: () => {}, isOpen: false };
      entry.open = new Promise<void>((resolve) => { entry.opened = () => { entry.isOpen = true; resolve(); }; });
      stream.current = entry;
    }
    return stream.current;
  }, []);
  const streamOpen = useCallback((id: string) => Promise.race([streamOf(id).open, new Promise<void>((resolve) => { setTimeout(resolve, 3000); })]), [streamOf]);
  // The stream of a conversation. When the browser gives up on it, the page opens it again a few
  // times, further and further apart, and then stops: whoever is waiting for an answer is told,
  // and the next request tries once more (`streamTry`).
  useEffect(() => {
    if (!session) return;
    let close = () => {}, timer: ReturnType<typeof setTimeout> | undefined, over = false, failures = 0;
    const connect = () => {
      close = openEvents(session, (event) => {
        // What a conversation that is no longer on screen still sends is not for this one.
        if (live.current.session !== session) return;
        lastEvent.current = performance.now();
        onEventRef.current(event);
      }, () => {
        failures = 0;
        streamLost.current = false;
        streamOf(session).opened();
      }, (closed) => {
        if (over) return;
        if (stream.current?.session === session) stream.current = null;
        if (!closed) return; // EventSource is reconnecting on its own.
        if (failures < REOPEN_AFTER_MS.length) { timer = setTimeout(connect, REOPEN_AFTER_MS[failures++]); return; }
        streamLost.current = true;
        // An interface being built is not heard of again either, also after its request's answer.
        endBuilding();
        if (waitingNow.current > 0) {
          setWaiting(0);
          say("note", words.current.connectionLost);
        }
      });
    };
    connect();
    return () => { over = true; clearTimeout(timer); close(); };
  }, [endBuilding, say, session, streamOf, streamTry]);
  // A request is waited for as long as events keep coming. Events sent while the stream was
  // down are not sent again, so silence has to end the wait too.
  // An interface said to be on its way whose ready or failed event was lost ends the same way.
  const building = waiting > 0 || handedOff || (banner !== null && !banner.bad);
  useEffect(() => {
    if (!building) return;
    const timer = setInterval(() => {
      if (performance.now() - lastEvent.current < SILENCE_LIMIT_MS) return;
      endBuilding();
      if (waitingNow.current > 0) {
        setWaiting(0);
        say("note", noAnswer);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [building, endBuilding, noAnswer, say]);

  // The service forgets a conversation that sat idle for hours, and every conversation when it
  // restarts. The page then starts another with the same scenario, sources and local knowledge
  // and says so, because the assistant no longer knows what was said before.
  const renew = useCallback((session: string) => {
    if (renewing.current?.session === session) return renewing.current.done;
    if (live.current.session !== session) throw new LiveError(0, "the conversation was replaced", "replaced");
    setIsRenewing(true);
    const done = (async () => {
      const mine = conversation.current;
      const initial = shown.current;
      const requestedSources = initial.sources;
      const requestedLanguage = languageRef.current;
      const sentThinking = thinkingRef.current;
      const started = await startSession({
        ...(initial.profileId ? { profile: initial.profileId } : {}),
        web: requestedSources.web,
        search: requestedSources.web,
        local: requestedSources.local,
        language: requestedLanguage,
        thinking: sentThinking,
      });
      // A scenario chosen meanwhile has started its own conversation; this one is not needed.
      if (mine !== conversation.current || live.current.session !== session) {
        throw new LiveError(0, "the conversation was replaced", "replaced");
      }
      live.current.session = started.session;
      live.current.inputs = [];
      setSession(started.session);
      if (thinkingRef.current !== sentThinking) sendThinking.current(started.session, thinkingRef.current, sentThinking);
      // Read live switches and local knowledge state after `startSession` resolves so any change
      // made while renewal was in flight is preserved accurately on the new session.
      const liveSources = shown.current.sources;
      if (liveSources.local !== requestedSources.local || liveSources.web !== requestedSources.web) {
        await setSources(started.session, liveSources).catch(() => undefined);
        if (mine !== conversation.current || live.current.session !== started.session) {
          throw new LiveError(0, "the conversation was replaced", "replaced");
        }
      }
      const touched = knowledgeTouched.current;
      const freshKnowledge = shown.current.knowledge;
      if (touched) {
        let sent = freshKnowledge;
        while (true) {
          await saveKnowledge(started.session, sent).catch(() => undefined);
          if (mine !== conversation.current || live.current.session !== started.session) {
            throw new LiveError(0, "the conversation was replaced", "replaced");
          }
          const latest = shown.current.knowledge;
          if (!knowledgeTouched.current || latest === sent) break;
          sent = latest;
        }
      } else {
        void readKnowledge(started.session).then((found) => {
          if (mine === conversation.current && live.current.session === started.session && !knowledgeTouched.current) {
            const text = found.text ?? "";
            shown.current.knowledge = text;
            setKnowledge(text);
          }
        }, () => undefined);
      }
      if (mine !== conversation.current || live.current.session !== started.session) {
        throw new LiveError(0, "the conversation was replaced", "replaced");
      }
      say("note", languageRef.current === "zh"
        ? "之前的对话已经过期，现在接着开了一个新的。助手不记得之前说过的内容。"
        : "The earlier conversation had expired, so this continues in a new one. The assistant does not remember what was said before.");
    })().finally(() => {
      if (renewing.current?.session === session) {
        renewing.current = null;
        setIsRenewing(false);
      }
    });
    renewing.current = { session, done };
    return done;
  }, [say]);
  const expired = (error: unknown) => error instanceof LiveError && error.status === 404;

  const profile = useMemo(() => profiles.find((item) => item.id === profileId) ?? null, [profiles, profileId]);
  const keepThinking = (value: Thinking) => {
    thinkingRef.current = value;
    setThinkingState(value);
    try { localStorage.setItem(THINKING_KEY, value ?? "default"); } catch { /* storage off */ }
  };
  /** Tells session `id` the choice; if it is refused, the chip shows again what is in force. */
  const sendThinking = useRef((id: string, value: Thinking, before: Thinking) => {});
  sendThinking.current = (id, value, before) => {
    const mine = conversation.current;
    thinkingQueue.current = thinkingQueue.current.then(() => setThinking(id, value).then(() => undefined, (error: unknown) => {
      // An expired session tells nothing: the renewed one is started with the choice.
      if (error instanceof LiveError && error.status === 404) return;
      if (mine !== conversation.current || live.current.session !== id || thinkingRef.current !== value) return;
      keepThinking(before);
      say("error", t(`Thinking could not be changed: ${explain(error)}`, `思考设置没能改：${explain(error)}`));
    }));
  };
  const chooseSceneScripts = (on: boolean) => {
    sceneScriptsRef.current = on;
    setSceneScriptsState(on);
    try { localStorage.setItem(SCENE_SCRIPTS_KEY, on ? "on" : "off"); } catch { /* storage off */ }
  };
  const chooseThinking = (next: string) => {
    const value: Thinking = next === "none" || next === "low" || next === "high" ? next : null;
    const before = thinkingRef.current;
    if (value === before) return;
    keepThinking(value);
    const id = live.current.session;
    if (id) sendThinking.current(id, value, before);
  };
  const chooseProfile = (next: string) => { shown.current.profileId = next; setProfileId(next); void begin(next); };

  const ask = useCallback(async (request: string, callId: string, transcript?: string) => {
    const words = request.trim();
    if (!words || !live.current.session) throw new Error("empty");
    hasActivity.current = true;
    const heard = transcript?.trim(), mine = conversation.current;
    const send = async (id: string) => {
      // The page had stopped trying to reach the stream: try once more for this request, and do
      // not send when it stays down, because the answer could not come back.
      const retried = streamLost.current;
      if (retried) { streamLost.current = false; setStreamTry((count) => count + 1); }
      await streamOpen(id);
      // The request belongs to the conversation it was made in.
      if (mine !== conversation.current) throw new LiveError(0, "the conversation was replaced", "replaced");
      if (!streamOf(id).isOpen) {
        // EventSource hides HTTP status. This read costs no turn and tells a lost session
        // (404, renew it) apart from a temporarily unreachable event stream.
        try { await readKnowledge(id); }
        catch (error) { if (expired(error)) throw error; }
        throw new LiveError(0, "the event stream is down", "offline");
      }
      lastEvent.current = performance.now();
      return sendTurn(id, callId, words, heard && heard !== words ? heard : undefined, sceneScriptsRef.current);
    };
    setWaiting((count) => count + 1);
    setHandedOff(true);
    // A failure of an earlier request no longer applies to this one.
    setBanner((now) => (now?.bad ? null : now));
    try {
      const id = live.current.session;
      try { return await send(id); }
      catch (error) {
        if (!expired(error)) throw error;
        // Another request of this conversation may have renewed it while this one was on its
        // way: then there is nothing to renew, and this request goes to the conversation in
        // use (`send` refuses when a different scenario was chosen meanwhile).
        if (live.current.session === id || renewing.current?.session === id) await renew(id);
        return await send(live.current.session);
      }
    } catch (error) {
      if (mine !== conversation.current) throw new LiveError(0, "the conversation was replaced", "replaced");
      setWaiting((count) => Math.max(0, count - 1));
      setHandedOff(false);
      throw error;
    }
  }, [renew, streamOf, streamOpen]);

  const sendTyped = () => {
    const words = text.trim();
    if (!words || !session) return;
    setText("");
    say("user", words);
    void ask(words, `typed-${Date.now()}`).catch((error: unknown) => {
      // Asked in a conversation that is gone from the screen: nothing to say in this one.
      if (unsentCode(error) === "replaced") return;
      if (!busy(error) && unsentCode(error) !== "offline") { say("error", explain(error)); return; }
      // Not sent, and nothing is broken: the words go back into the box unless something new was typed.
      say("note", explain(error));
      setText((now) => (now === "" ? words : now));
    });
  };

  // ---- Knowledge sources -----------------------------------------------------------------
  const switchSource = (which: keyof Sources, on: boolean) => {
    if (renewing.current) return;
    const before = sources, next = { ...sources, [which]: on }, mine = conversation.current;
    chosen.current[which] = true;
    shown.current.sources = next;
    setSourceState(next);
    const targetSession = session;
    if (!targetSession) return;
    void setSources(targetSession, next).catch((error: unknown) => {
      if (mine !== conversation.current || live.current.session !== targetSession) return;
      // The service did not take it: show what is really in force for this switch.
      setSourceState((now) => {
        const restored = { ...now, [which]: before[which] };
        shown.current.sources = restored;
        return restored;
      });
      say("error", t(`The knowledge sources could not be changed: ${explain(error)}`, `知识来源没能切换：${explain(error)}`));
    });
  };
  const storeKnowledge = () => {
    const targetSession = session;
    if (!targetSession || renewing.current) return;
    const mine = conversation.current;
    const content = knowledge;
    setKnowledgeNote(t("Saving…", "正在保存……"));
    saveKnowledge(targetSession, content).then(
      () => {
        if (mine === conversation.current && live.current.session === targetSession) {
          setKnowledgeNote(t(`Saved (${content.length.toLocaleString()} characters)`, `已保存（${content.length.toLocaleString()} 字）`));
        }
      },
      (error: unknown) => {
        if (mine === conversation.current && live.current.session === targetSession) {
          setKnowledgeNote(t(`Not saved: ${explain(error)}`, `没存上：${explain(error)}`));
        }
      },
    );
  };

  // ---- Voice ---------------------------------------------------------------------------------
  /** The fast path: check the value against what the program declared, then push it in. */
  const setUiValue = (call: ToolCall, reply: Reply) => {
    const inputs = live.current.inputs, jobId = surface.current?.jobId ?? null;
    const input = findInput(inputs, String(call.args.name ?? ""));
    if (!input || !jobId) {
      reply({
        status: "rejected",
        reason: inputs.length ? "no adjustable value with that name; call again with one of the names in `available`" : "the current screen has no adjustable values",
        available: inputs.map((item) => ({ name: item.name, description: item.description ?? "" })),
      });
      return;
    }
    const raw = call.args.value;
    let value: unknown;
    if (input.type === "number") {
      const number = typeof raw === "number" ? raw : Number.parseFloat(String(raw));
      if (!Number.isFinite(number) || (input.min !== undefined && number < input.min) || (input.max !== undefined && number > input.max)) {
        reply({ status: "rejected", reason: "out of range", min: input.min, max: input.max });
        return;
      }
      value = number;
    } else if (input.type === "boolean") {
      const word = String(raw).trim().toLowerCase();
      if (!["true", "false", "on", "off", "开", "关", "1", "0"].includes(word)) { reply({ status: "rejected", reason: "expected true or false" }); return; }
      value = ["true", "on", "开", "1"].includes(word);
    } else if (input.type === "enum") {
      const match = (input.options ?? []).find((option) => String(option) === String(raw));
      if (match === undefined) { reply({ status: "rejected", reason: "not one of the options", options: input.options }); return; }
      value = match;
    } else value = String(raw);
    if (!surface.current?.setInput(input.name, value)) { reply({ status: "rejected", reason: "the program does not take this value from outside" }); return; }
    input.value = value;
    reply({ status: "ok", name: input.name, value });
    forward(jobId, { kind: "set", name: input.name, data: value });
  };

  setValue.current = setUiValue;

  const voiceLive = voiceState === "connecting" || voiceState === "listening" || voiceState === "speaking";
  const startVoice = () => {
    const create = providers[provider];
    if (!create || !session) return;
    const current = create({
      fetchToken: async (which, extra) => {
        const id = live.current.session;
        try { return await voiceToken(id, which, extra?.resume); }
        catch (error) {
          if (!expired(error)) throw error;
          if (live.current.voice !== current) throw error;
          if (live.current.session === id || renewing.current?.session === id) await renew(id);
          if (live.current.voice !== current) throw error;
          return await voiceToken(live.current.session, which);
        }
      },
      callbacks: {
        onState: (state, detail) => {
          live.current.voiceState = state;
          setVoiceState(state);
          setVoiceDetail(state === "error" ? (detail ?? "") : "");
          if (state === "closed" || state === "error" || state === "idle") {
            live.current.voice = null;
            live.current.lastUserTranscript = "";
          }
        },
        onToolCall: (call) => {
          const reply: Reply = (result) => current.respondTool(call.id, result);
          if (call.name === "ask_agent") {
            // Pass the transcription of what the user just said, if it has arrived (never wait
            // for it). It must be this utterance's: an older one would be taken as the truth about
            // a request it has nothing to do with. An adapter that knows the turn's words hands
            // them with the call (DeepSeek, whose calls may come a minute after the words);
            // otherwise one heard in the last 10 s counts.
            const heard = call.transcript ?? (performance.now() - live.current.heardAt < 10_000 ? live.current.lastUserTranscript : "");
            live.current.lastUserTranscript = "";
            ask(String(call.args.request ?? ""), call.id, heard).then(
              ({ job_id }) => reply({ status: "started", job_id }),
              (error: unknown) => reply({ status: "failed", reason: explain(error) }),
            );
          } else if (call.name === "set_ui_value") setUiValue(call, reply);
          else reply({ status: "rejected", reason: `unknown tool ${call.name}` });
        },
        onTranscript: (role, words, final) => {
          if (role === "user" && words.trim()) {
            live.current.lastUserTranscript = words.trim();
            live.current.heardAt = performance.now();
          } else if (role === "assistant" && final) {
            // The model has answered that utterance; its transcription belongs to no later request.
            live.current.lastUserTranscript = "";
          }
          say(role, words, final);
        },
      },
    });
    hasActivity.current = true;
    live.current.voice = current;
    setMuted(false);
    void current.start();
  };
  const toggleVoice = () => { if (live.current.voice) live.current.voice.stop(); else startVoice(); };
  const muteVoice = (next: boolean) => { live.current.voice?.setMuted(next); setMuted(next); };
  const voiceLevels = useCallback(() => live.current.voice?.levels() ?? null, []);

  // The voice bar says what the voice is doing; the line under the composer says what the text agent is doing.
  const voiceStatus = voiceState === "connecting" ? t("Connecting…", "正在连接……")
    : voiceState === "listening" ? t("Listening", "在听")
    : voiceState === "speaking" ? t("Speaking", "在说") : "";
  const working = waiting > 0 ? t("Working on it…", "正在处理……") : "";
  // The agent has the request: say so on the stage at once, instead of only once it starts drawing
  // (it may first think or look something up for a few seconds).
  // Until the agent starts drawing it may also answer in words only, so this says it is working,
  // not that an interface is on its way ("Building: <title>…" says that once drawing starts).
  const stageBanner = banner ?? (handedOff ? { text: t("Working on it…", "正在处理……"), bad: false } : null);
  const example = profile?.starters?.[0] ?? "";
  const showExample = text === "" && example !== "" && lines.length === 0;
  const roleName = (role: Line["role"]) => role === "user" ? t("You", "你") : role === "assistant" ? t("Voice", "语音") : role === "agent" ? t("Assistant", "助手") : role === "note" ? t("Note", "提示") : t("Problem", "出错");
  const voiceItems = (Object.keys(providerNames) as VoiceProvider[]).filter((name) => providers[name]).map((name) => ({ value: name, label: providerNames[name] }));

  const settings = (
    <>
      <fieldset className="grid gap-3">
        <legend className="mb-2 text-sm font-semibold">{t("Knowledge sources", "知识来源")}</legend>
        <label className="flex items-start gap-2.5 text-sm">
          <Checkbox checked={sources.local} disabled={isRenewing} onCheckedChange={(on) => switchSource("local", on === true)} />
          <span>{t("Local knowledge", "本地知识库")}</span>
        </label>
        <label className="flex items-start gap-2.5 text-sm">
          <Checkbox checked={sources.web} disabled={isRenewing} onCheckedChange={(on) => switchSource("web", on === true)} />
          <span>{t("Web search", "联网搜索")}</span>
        </label>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("Enterprises can plug in their own knowledge base or search service.", "企业可以接入自己的知识库或搜索服务。")}
        </p>
      </fieldset>
      <fieldset className="grid gap-3">
        <legend className="mb-2 text-sm font-semibold">{t("New screens", "新界面")}</legend>
        <label className="flex items-start gap-2.5 text-sm">
          <Checkbox checked={sceneScripts} onCheckedChange={(on) => chooseSceneScripts(on === true)} />
          <span>{t("Draw 3D with three.js", "用 three.js 画三维")}</span>
        </label>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("The model writes the code of the 3D scene itself. It runs in a sandbox without network access.", "三维场景的代码由模型自己写，在没有网络的沙箱里运行。")}
        </p>
      </fieldset>
      <div className="grid gap-2">
        <label htmlFor={knowledgeId} className="text-sm font-semibold">{t("Local knowledge document", "本地知识库文档")}</label>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("The assistant searches this first. It stands in for your own knowledge base.", "助手会先在这里查。它代表你自己的知识库。")}
        </p>
        <Textarea
          id={knowledgeId}
          value={knowledge}
          disabled={isRenewing}
          onChange={(event) => {
            if (renewing.current) return;
            knowledgeTouched.current = true;
            shown.current.knowledge = event.target.value;
            setKnowledge(event.target.value);
            setKnowledgeNote(t("Not saved yet", "还没保存"));
          }}
          rows={10}
          maxLength={50000}
          spellCheck={false}
          className="font-mono text-xs"
        />
        <div className="flex items-center gap-3">
          <Button size="sm" variant="outline" onClick={storeKnowledge} disabled={!session || isRenewing}>{t("Save", "保存")}</Button>
          <span className="text-xs text-muted-foreground" role="status">{knowledgeNote}</span>
        </div>
      </div>
      {voiceItems.length > 1 ? (
        <div className="grid gap-2">
          <span className="text-sm font-semibold">{t("Voice model", "语音模型")}</span>
          <MenuSelect
            label={t("Voice model", "语音模型")}
            value={provider}
            items={voiceItems}
            placeholder={t("Choose a voice model", "选择语音模型")}
            onChange={(next) => setProvider(next as VoiceProvider)}
            disabled={voiceLive}
          />
        </div>
      ) : null}
    </>
  );

  return (
    <div
      ref={setShell}
      className={cn("grid min-h-0 w-full flex-1", options.open && !options.narrow ? "grid-cols-[minmax(0,1fr)_344px]" : "grid-cols-[minmax(0,1fr)]")}
    >
      {/* The program gets most of the row: scenes and dashboards are cramped in half of it. */}
      <div className="grid min-h-0 grid-cols-[min(clamp(20rem,36%,26rem),45%)_minmax(0,1fr)] narrow:grid-cols-1 narrow:grid-rows-[minmax(320px,1fr)_auto]">
        <section className="flex min-h-0 min-w-0 flex-col border-r border-border narrow:border-r-0 narrow:border-b" aria-label={t("Conversation", "对话")}>
          <div ref={log} className="min-h-0 flex-1 overflow-y-auto px-5 pt-5 pb-3" role="log" aria-label={t("What was said", "对话记录")} tabIndex={0}>
            {problem ? <p className="rounded-lg border border-error-border bg-error-surface px-3 py-2 text-sm text-error" role="alert">{problem}</p> : null}
            {lines.length === 0 && !problem ? (
              <div className="grid gap-3 pt-6">
                <p className="text-sm text-muted-foreground">{profile?.description ?? t("Ask for something you want to see. It appears on the right.", "说一句想看的东西，界面会出现在右边。")}</p>
                <ul className="flex flex-wrap gap-2" aria-label={t("Things to try", "可以试试")}>
                  {(profile?.starters ?? []).map((starter) => (
                    <li key={starter}>
                      <Button variant="outline" size="sm" className="h-auto min-h-9 rounded-full px-3.5 py-1.5 text-left whitespace-normal" onClick={() => putExample(box, starter, setText)}>{starter}</Button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {lines.map((line) => line.role === "build" ? (
              line.job && builds[line.job] ? <BuildCard key={line.id} build={builds[line.job]} t={t} /> : null
            ) : (
              <p key={line.id} className="mb-3 grid grid-cols-[4.5em_minmax(0,1fr)] gap-2 text-sm leading-relaxed">
                <b className={cn("font-medium", line.role === "user" ? "text-foreground" : line.role === "error" ? "text-error" : "text-muted-foreground")}>{roleName(line.role)}</b>
                <span className={cn("[overflow-wrap:anywhere]", line.role === "error" && "text-error")}>{line.text}</span>
              </p>
            ))}
          </div>
          {voiceLive ? (
            <VoiceBar
              state={voiceState}
              status={voiceStatus}
              muted={muted}
              levels={voiceLevels}
              onMute={muteVoice}
              onEnd={toggleVoice}
              labels={{
                region: t("Voice conversation", "语音对话"),
                mute: t("Mute the microphone", "关闭麦克风"),
                unmute: t("Unmute the microphone", "打开麦克风"),
                muted: t("Microphone off", "麦克风已关"),
                end: t("End", "结束"),
                hint: t("The conversation stays open until you end it. Speak at any time, also while the assistant is talking.", "对话会一直开着，直到你结束它。随时可以说话，助手正在说的时候也可以。"),
              }}
            />
          ) : voiceState === "error" ? (
            <div className="mx-auto mb-2 flex w-full max-w-[720px] flex-none items-center gap-3 px-4">
              <p className="min-w-0 flex-1 rounded-2xl border border-error-border bg-error-surface px-3 py-2 text-sm text-error [overflow-wrap:anywhere]" role="alert">
                {voiceDetail ? t(`Voice stopped: ${voiceDetail}`, `语音中断：${voiceDetail}`) : t("Voice stopped.", "语音中断了。")}
              </p>
              <Button variant="outline" size="sm" className="h-9 flex-none rounded-full px-3.5 narrow:h-11" onClick={startVoice} disabled={!session}>{t("Try again", "再试一次")}</Button>
            </div>
          ) : null}
          <Composer
            className="mx-auto w-full max-w-[720px] flex-none px-4 pb-4"
            boxLabel={t("Request composer", "请求输入区")}
            options={options}
            optionsAttention={false}
            onOpenSettings={options.openPanel}
            model={
              <>
                {profiles.length > 0 ? (
                  <MenuSelect
                    look="chip"
                    label={t("Scenario", "场景")}
                    value={profileId}
                    items={profiles.map((item) => ({ value: item.id, label: item.name }))}
                    placeholder={t("Scenario", "场景")}
                    onChange={chooseProfile}
                    disabled={voiceLive}
                    title={profile?.description}
                  />
                ) : null}
                <MenuSelect
                  look="chip"
                  label={t("Thinking", "思考")}
                  value={thinking ?? "default"}
                  items={[
                    { value: "default", label: t("Thinking: default", "思考：默认") },
                    { value: "none", label: t("Thinking: off", "思考：关") },
                    { value: "low", label: t("Thinking: low", "思考：低") },
                    { value: "high", label: t("Thinking: high", "思考：高") },
                  ]}
                  placeholder={t("Thinking", "思考")}
                  onChange={chooseThinking}
                  title={t("How much the model thinks before writing a screen. Off is fastest.", "生成界面前模型思考多少。关掉最快。")}
                />
                {voiceItems.length > 0 ? (
                  <Button
                    variant={voiceLive ? "default" : "ghost"}
                    size="icon"
                    className="size-9 flex-none rounded-full narrow:size-11"
                    aria-pressed={voiceLive}
                    aria-label={voiceLive ? t("Stop talking", "结束语音") : t("Talk instead of typing", "用语音说")}
                    title={voiceLive ? t("Stop talking", "结束语音") : t("Talk instead of typing", "用语音说")}
                    onClick={toggleVoice}
                    disabled={!session}
                  >
                    {voiceLive ? <Square className="size-3.5 fill-current" aria-hidden="true" /> : <Mic className="size-4" aria-hidden="true" />}
                  </Button>
                ) : null}
              </>
            }
            running={false}
            onStop={() => undefined}
            send={{ label: t("Send", "发送"), title: t("Send the request", "发送请求"), onClick: sendTyped, disabled: !text.trim() || !session }}
            note={null}
            noteId={noteId}
            status={working}
          >
            <div className="grid min-w-0">
              <textarea
                ref={box}
                className={cn(composerText, "col-start-1 row-start-1", showExample && exampleShown)}
                aria-label={t("Ask the assistant", "向助手提问")}
                placeholder={showExample ? example : t("Ask for something you want to see", "说一句想看的东西")}
                value={text}
                maxLength={2000}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (showExample && takesExample(event, text)) { event.preventDefault(); setText(example); return; }
                  // Enter sends, Shift + Enter makes a new line, and an Enter that picks an input
                  // method's candidate (Chinese, Japanese) sends nothing.
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                    event.preventDefault();
                    sendTyped();
                  }
                }}
              />
              {showExample ? <ComposerExample text={example} onUse={() => putExample(box, example, setText)} /> : null}
            </div>
          </Composer>
        </section>

        <section className="min-h-0 min-w-0 overflow-y-auto bg-page px-5 py-5" aria-label={t("The interface the assistant made", "助手做出来的界面")}>
          {stageBanner ? (
            <p className={cn("mb-3 rounded-lg border px-3 py-2 text-sm", stageBanner.bad ? "border-error-border bg-error-surface text-error" : "border-border bg-background text-foreground")} role="status">{stageBanner.text}</p>
          ) : null}
          {hasProgram && onStage ? (
            <div className="mb-2 flex items-center gap-2">
              <h2 className="min-w-0 truncate text-sm font-medium">{onStage.title}</h2>
              <span className="flex-none rounded-full border border-border bg-background px-2 py-0.5 text-xs text-muted-foreground tabular-nums">v{onStage.version}</span>
            </div>
          ) : null}
          <div ref={stage} className={cn("overflow-hidden rounded-xl bg-background", hasProgram && "border border-border")} />
          {!hasProgram && !stageBanner ? (
            <p className="pt-[22vh] text-center text-sm text-muted-foreground">{t("What the assistant makes appears here.", "助手做出来的界面会出现在这里。")}</p>
          ) : null}
        </section>
      </div>

      <OptionsPanel
        options={options}
        container={shell}
        tab="sources"
        onTabChange={() => undefined}
        tabs={[{ value: "sources", label: t("Sources", "来源"), content: settings }]}
      />
    </div>
  );
}
