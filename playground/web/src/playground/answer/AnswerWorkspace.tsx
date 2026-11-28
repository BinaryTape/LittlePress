import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createSurfaceStream, type SurfaceStream } from "@littlepress/renderer-web";
import { A2uiSurface } from "@littlepress/renderer-web/react";
import { BookOpen, Check, Copy, Play, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useAppearance } from "../../shared/appearance";
import { resolvesDark } from "../../shared/workspacePreferences";
import { useInterfaceLanguage, useUiText } from "../../shared/useInterfaceLanguage";
import { WorkspaceRail } from "../../shared/WorkspaceChrome";
import { SegmentedControl } from "../../shared/SegmentedControl";
import { IsolatedPreview } from "../../shared/preview/IsolatedPreview";
import { PlaygroundNavigation } from "../PlaygroundNavigation";
import { PresetEntry } from "../PlaygroundLibrary";
import { widgetSurfaceSheets } from "../surfacePreview";
import { answerSamples, type AnswerSample } from "./answerSamples";
import { createPlaygroundAegisRenderer, createPlaygroundAnswerActionHandler } from "./answerAegis";
import {
  emptyCounts,
  fetchAuthoringGuide,
  playAnswer,
  settleStoppedAegisBlocks,
  type PlaybackCounts,
  type PlaybackOutcome,
} from "./answerPlayback";

type Width = "phone" | "tablet" | "desktop";
const widths: Record<Width, number> = { phone: 375, tablet: 600, desktop: 760 };

type GuideState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; guide: string; sha256: string }
  | { status: "error"; message: string };

const lpMdxSamples = answerSamples.filter((entry) => entry.format === "lp-mdx");
const markdownSamples = answerSamples.filter((entry) => entry.format === "markdown");

/**
 * LP-MDX: an assistant's streaming LP-MDX reply drawn by LittlePress as it is written.
 *
 * Pick an example or paste an answer, toggle LP-MDX on or off, and play it. The Playground service
 * stands in for a chat app's backend (the Host): it writes the answer at a model's pace and compiles
 * it as it grows; the first result (and any snapshot bringing a compiled `<script-block>`) reaches
 * this page as a snapshot and every later one as an update, applied to the same surface.
 */
export function AnswerWorkspace() {
  const t = useUiText();
  const language = useInterfaceLanguage();
  const appearance = useAppearance();
  const zh = language === "zh";
  const initialSample = answerSamples[0];
  const [sampleId, setSampleId] = useState<string | null>(initialSample.id);
  const [contextSampleId, setContextSampleId] = useState<string | null>(initialSample.id);
  const [answer, setAnswer] = useState(() => initialSample.answer[zh ? "zh" : "en"]);
  const [lpMdx, setLpMdx] = useState(() => initialSample.format === "lp-mdx");
  const [width, setWidth] = useState<Width>("tablet");
  // A new stream, and a new surface, for every play.
  const [playback, setPlayback] = useState<{ id: number; stream: SurfaceStream } | null>(null);
  const [scripts, setScripts] = useState<Record<string, string>>({});
  const [playbackImages, setPlaybackImages] = useState<Readonly<Record<string, string>>>({});
  const [counts, setCounts] = useState<PlaybackCounts>(emptyCounts);
  const [outcome, setOutcome] = useState<PlaybackOutcome | null>(null);
  const [playing, setPlaying] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideState, setGuideState] = useState<GuideState>({ status: "idle" });
  const [guideCopyState, setGuideCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const controller = useRef<AbortController | null>(null);
  const activeStream = useRef<SurfaceStream | null>(null);
  const guideController = useRef<AbortController | null>(null);
  const copyTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      controller.current?.abort();
      guideController.current?.abort();
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    },
    [],
  );

  // A sample follows the interface language; a pasted answer stays as it is.
  useEffect(() => {
    const sample = answerSamples.find((entry) => entry.id === sampleId);
    if (sample) setAnswer(sample.answer[zh ? "zh" : "en"]);
  }, [sampleId, zh]);

  const loadGuide = useCallback(async () => {
    guideController.current?.abort();
    const abort = new AbortController();
    guideController.current = abort;
    setGuideState({ status: "loading" });
    try {
      const result = await fetchAuthoringGuide(t, abort.signal);
      if (abort.signal.aborted) return;
      if (result.kind === "ok") {
        setGuideState({ status: "ready", guide: result.guide, sha256: result.sha256 });
      } else {
        setGuideState({ status: "error", message: result.message });
      }
    } catch {
      // Closed or superseded by a newer request.
    } finally {
      if (guideController.current === abort) guideController.current = null;
    }
  }, [t]);

  function openGuide() {
    setGuideCopyState("idle");
    setGuideOpen(true);
    void loadGuide();
  }

  function copyGuide() {
    if (guideState.status !== "ready") return;
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    const writeText = navigator.clipboard?.writeText;
    if (!writeText) {
      setGuideCopyState("failed");
      return;
    }
    void Promise.resolve()
      .then(() => writeText.call(navigator.clipboard, guideState.guide))
      .then(
        () => {
          setGuideCopyState("copied");
          copyTimer.current = window.setTimeout(() => setGuideCopyState("idle"), 1800);
        },
        () => {
          setGuideCopyState("failed");
        },
      );
  }

  function selectSample(sample: AnswerSample) {
    setSampleId(sample.id);
    setContextSampleId(sample.id);
    setLpMdx(sample.format === "lp-mdx");
    setAnswer(sample.answer[zh ? "zh" : "en"]);
  }

  function stop(markStopped = true) {
    const wasActive = controller.current !== null;
    controller.current?.abort();
    controller.current = null;
    if (wasActive && markStopped && activeStream.current) {
      settleStoppedAegisBlocks(activeStream.current);
      setPlaybackImages({});
      setOutcome({ kind: "stopped" });
    }
    setPlaying(false);
  }

  async function play() {
    stop(false);
    const next = createSurfaceStream();
    const abort = new AbortController();
    controller.current = abort;
    activeStream.current = next;
    const contextSample = answerSamples.find((entry) => entry.id === contextSampleId);
    setPlayback((current) => ({ id: (current?.id ?? 0) + 1, stream: next }));
    setScripts({});
    setPlaybackImages(lpMdx && contextSample?.images ? contextSample.images : {});
    setCounts(emptyCounts());
    setOutcome(null);
    setPlaying(true);
    const lang = zh ? "zh" : "en";
    try {
      const result = await playAnswer(
        {
          answer,
          locale: zh ? "zh-Hans" : "en-US",
          format: lpMdx ? "lp-mdx" : "markdown",
          ...(lpMdx && contextSample?.actions ? { actions: contextSample.actions } : {}),
          ...(lpMdx && contextSample?.data ? { data: contextSample.data[lang] } : {}),
        },
        next,
        setCounts,
        t,
        abort.signal,
        undefined,
        (incoming) => {
          if (!abort.signal.aborted) {
            setScripts((current) => ({ ...current, ...incoming }));
          }
        },
      );
      if (!abort.signal.aborted) {
        if (result.kind === "failed") settleStoppedAegisBlocks(next);
        setOutcome(result);
      }
    } catch {
      if (!abort.signal.aborted) {
        settleStoppedAegisBlocks(next);
        setOutcome({ kind: "failed", message: t("The answer stream ended before the answer was done.", "回答还没完成，连接就断了。") });
      }
      // Stopped by the reader or by a newer play; what was drawn stays.
    } finally {
      if (controller.current === abort) {
        controller.current = null;
        setPlaying(false);
      }
    }
  }

  const resolvedTheme: "light" | "dark" =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? resolvesDark(appearance, window.matchMedia("(prefers-color-scheme: dark)").matches)
        ? "dark"
        : "light"
      : "light";

  const aegisReady = outcome?.kind === "done";
  const locale = zh ? "zh-Hans" : "en-US";

  const renderAegisBlock = useMemo(
    () => createPlaygroundAegisRenderer(scripts, aegisReady, resolvedTheme, locale, playbackImages),
    [aegisReady, locale, playbackImages, resolvedTheme, scripts],
  );

  const actionHandler = useMemo(() => createPlaygroundAnswerActionHandler(t), [t]);

  const status = useMemo(() => {
    if (outcome?.kind === "failed") return outcome.message;
    if (counts.revision === null) return playing ? t("Waiting for the first part…", "等第一段…") : "";
    const parts = [
      t(`Revision ${counts.revision}`, `第 ${counts.revision} 版`),
      t(`${counts.snapshots} snapshot${counts.snapshots === 1 ? "" : "s"}`, `${counts.snapshots} 次快照`),
      t(`${counts.updates} update${counts.updates === 1 ? "" : "s"}`, `${counts.updates} 次差量`),
    ];
    if (counts.refused.length) {
      parts.push(
        t(
          `${counts.refused.length} refused (${counts.refused.join(", ")})`,
          `${counts.refused.length} 次被拒（${counts.refused.join("、")}）`,
        ),
      );
    }
    if (outcome?.kind === "done") parts.push(t("done", "已完成"));
    else if (outcome?.kind === "stopped") parts.push(t("stopped", "已停止"));
    return parts.join(" · ");
  }, [counts, outcome, playing, t]);

  return (
    <div className="grid min-h-workspace grid-cols-[260px_minmax(0,1fr)] narrow:grid-cols-1">
      <WorkspaceRail label={t("Playground sections", "Playground 分类")} className="flex flex-col border-r border-border bg-rail wide:min-h-dvh">
        <PlaygroundNavigation current="answer" />
        <section className="px-2 pt-3" aria-label={t("LP-MDX examples", "LP-MDX 示例")}>
          <h2 className="px-3 pb-2 text-xs font-medium text-muted-foreground">LP-MDX</h2>
          {lpMdxSamples.map((sample) => (
            <PresetEntry
              key={sample.id}
              title={sample.title[zh ? "zh" : "en"]}
              active={sampleId === sample.id}
              onSelect={() => selectSample(sample)}
            />
          ))}
        </section>
        <section className="px-2 pt-3" aria-label={t("Markdown examples", "Markdown 示例")}>
          <h2 className="px-3 pb-2 text-xs font-medium text-muted-foreground">Markdown</h2>
          {markdownSamples.map((sample) => (
            <PresetEntry
              key={sample.id}
              title={sample.title[zh ? "zh" : "en"]}
              active={sampleId === sample.id}
              onSelect={() => selectSample(sample)}
            />
          ))}
        </section>
      </WorkspaceRail>
      <main className="flex min-w-0 flex-col items-center gap-6 px-6 py-10 narrow:px-4 narrow:py-6">
        <h1 className="sr-only">LP-MDX</h1>
        <section className="grid w-full max-w-[760px] gap-3" aria-label="LP-MDX">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label htmlFor="answer-source" className="text-sm font-medium">
              {t("Assistant answer", "助手回答")}
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                role="switch"
                aria-checked={lpMdx}
                aria-label={t("LP-MDX mode", "LP-MDX 模式")}
                onClick={() => setLpMdx((value) => !value)}
                className="inline-flex items-center gap-2 text-xs font-medium text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                <span
                  aria-hidden="true"
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${lpMdx ? "border-transparent bg-primary" : "border-border bg-muted"}`}
                >
                  <span
                    className={`pointer-events-none block size-4 rounded-full bg-background shadow-xs transition-transform ${lpMdx ? "translate-x-4" : "translate-x-0.5"}`}
                  />
                </span>
                <span>LP-MDX</span>
              </button>
              <Button variant="outline" size="sm" onClick={openGuide}>
                <BookOpen aria-hidden="true" />
                {t("Authoring guide", "写法说明")}
              </Button>
            </div>
          </div>
          <Textarea
            id="answer-source"
            value={answer}
            onChange={(event) => {
              setAnswer(event.target.value);
              setSampleId(null);
            }}
            className="max-h-72 font-mono text-xs leading-relaxed"
            spellCheck={false}
          />
          <div className="flex flex-wrap items-center gap-3">
            {playing
              ? <Button variant="outline" onClick={() => stop()}><Square aria-hidden="true" />{t("Stop", "停止")}</Button>
              : <Button onClick={() => { void play(); }} disabled={!answer.trim()}><Play aria-hidden="true" />{t("Play", "播放")}</Button>}
            <SegmentedControl
              look="wrap"
              label={t("Width", "宽度")}
              value={width}
              onChange={setWidth}
              segments={[
                { value: "phone", label: t("Phone", "手机") },
                { value: "tablet", label: t("Tablet", "平板") },
                { value: "desktop", label: t("Desktop", "桌面") },
              ]}
            />
          </div>
        </section>
        <section
          className="w-full rounded-lg border border-border bg-background p-4"
          style={{ maxWidth: widths[width] + 34 }}
          aria-label={t("Answer as drawn", "画出来的回答")}
          aria-busy={playing}
        >
          {playback
            ? (
              <IsolatedPreview key={playback.id} sheets={widgetSurfaceSheets()}>
                <A2uiSurface
                  stream={playback.stream}
                  layout="flow"
                  actionHandler={actionHandler}
                  renderAegisBlock={renderAegisBlock}
                />
              </IsolatedPreview>
            )
            : (
              <p className="py-10 text-center text-sm text-muted-foreground">
                {t("Press Play to see the answer drawn as it is written.", "点“播放”，看回答边写边画出来。")}
              </p>
            )}
        </section>
        <p className="min-h-4 text-xs text-muted-foreground" role="status">{status}</p>
      </main>
      <Dialog open={guideOpen} onOpenChange={setGuideOpen}>
        <DialogContent className="max-h-[85vh] overflow-hidden sm:max-w-2xl">
          <DialogHeader>
            <div className="flex flex-wrap items-center justify-between gap-2 pr-8">
              <DialogTitle>{t("LP-MDX authoring guide", "LP-MDX 写法说明")}</DialogTitle>
              {guideState.status === "ready" ? (
                <div className="flex items-center gap-2">
                  <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                    {guideState.sha256.slice(0, 12)}
                  </code>
                  <Button variant="outline" size="sm" onClick={copyGuide}>
                    {guideCopyState === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                    {guideCopyState === "copied" ? t("Copied", "已复制") : t("Copy", "复制")}
                  </Button>
                </div>
              ) : null}
            </div>
            {guideCopyState === "failed" ? (
              <p className="text-xs text-destructive" role="alert">
                {t("Could not copy automatically. Select the text below to copy manually.", "无法自动复制，请选中下方文本手动复制。")}
              </p>
            ) : null}
          </DialogHeader>
          {guideState.status === "loading" ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {t("Loading authoring guide…", "正在读取写法说明…")}
            </p>
          ) : guideState.status === "error" ? (
            <div className="flex flex-col items-start gap-3 py-4">
              <p className="text-sm text-destructive" role="alert">{guideState.message}</p>
              <Button variant="outline" size="sm" onClick={() => { void loadGuide(); }}>
                {t("Retry", "重试")}
              </Button>
            </div>
          ) : guideState.status === "ready" ? (
            <pre className="max-h-[65vh] overflow-auto rounded-md border border-border bg-muted/40 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap">
              {guideState.guide}
            </pre>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
