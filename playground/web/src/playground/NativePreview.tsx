import { Download, Maximize2, RefreshCw, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { cn } from "cn";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  NativePreviewError,
  nativePreviewEndpoint,
  nativePreviewLabels,
  nativePreviewProfiles,
  pageScreenMargin,
  type NativePreviewImage,
  type NativePreviewLayout,
  type NativePreviewProfile,
  type NativePreviewRenderer,
} from "./nativePreviewApi";
import { nativePreviewCache, nativePreviewKey } from "./nativePreviewCache";
import { useUiText } from "../shared/useInterfaceLanguage";

type Props = {
  renderer: NativePreviewRenderer;
  surface: Record<string, unknown>;
  /** `page`: the whole report in one image at each screen's content width. */
  layout?: NativePreviewLayout;
};

// Screen geometry belongs to the frame artwork. Atlas serves the shared status bars and the
// generic phone frame (see atlas/catalog/README.md); the Pixel frames live here.
type DeviceFrame = {
  src: string; width: number; height: number; x: number; y: number;
  screenWidth: number; screenHeight: number; radius: number; statusHeight: number;
  mask?: string;
  statusBar: { src: string; width: number; height: number; rightInset?: number };
};
const androidStatusBar = { src: "/atlas-lab/assets/android-pixel-10-pro-system-bar.svg", width: 538, height: 83 };
const deviceFrames: Record<string, DeviceFrame> = {
  "pixel-10-pro": {
    src: "/device-frames/pixel-10-pro.svg", width: 1280, height: 2700, x: 55, y: 54, screenWidth: 1160, screenHeight: 2592, radius: 166, statusHeight: 180,
    statusBar: androidStatusBar,
  },
  "pixel-11-pro-fold-folded": {
    src: "/device-frames/pixel-11-pro-fold/closed/back.webp", width: 1195, height: 2460, x: 67, y: 48,
    screenWidth: 1080, screenHeight: 2364, radius: 0, statusHeight: 180,
    mask: "/device-frames/pixel-11-pro-fold/closed/mask.webp",
    statusBar: { ...androidStatusBar, rightInset: 80 },
  },
  "pixel-11-pro-fold-unfolded": {
    src: "/device-frames/pixel-11-pro-fold/default/back.webp", width: 2214, height: 2277, x: 66, y: 62,
    screenWidth: 2076, screenHeight: 2152, radius: 0, statusHeight: 160,
    mask: "/device-frames/pixel-11-pro-fold/default/mask.webp",
    statusBar: { ...androidStatusBar, rightInset: 200 },
  },
  "iphone-17-pro": {
    src: "/atlas-lab/assets/phone-frame.svg", width: 450, height: 920, x: 24, y: 23, screenWidth: 402, screenHeight: 874, radius: 44, statusHeight: 62,
    statusBar: { src: "/atlas-lab/assets/phone-system-bar.svg", width: 402, height: 62 },
  },
};

/** The tallest a device frame is drawn: the window less the page around it, but never under 300 px. */
const frameMaxHeight = "max(300px, 100dvh - 260px)";

/** The line above a preview: its name, then open, download and refresh. */
export const previewToolbar = "compose-preview-toolbar mb-2 grid min-h-20 grid-cols-1 gap-y-1 border-b border-border py-1 text-xs";
const toolbarButton = "size-9 rounded-full text-muted-foreground narrow:size-11";
const notice = "flex min-h-[180px] items-center justify-center gap-2.5 p-6 text-sm leading-relaxed [overflow-wrap:anywhere] [&>svg]:shrink-0";

function profileTitle(profile: NativePreviewProfile, t: ReturnType<typeof useUiText>) {
  if (profile.posture === "folded") return t(`${profile.device} · Folded`, `${profile.device} · 折叠`);
  if (profile.posture === "unfolded") return t(`${profile.device} · Unfolded`, `${profile.device} · 展开`);
  return profile.device;
}

function DeviceImage({ image, profile, renderer, alt }: {
  image: NativePreviewImage & { url: string };
  profile: NativePreviewProfile;
  renderer: NativePreviewRenderer;
  alt: string;
}) {
  const frame = deviceFrames[profile.id];
  if (!frame) {
    return (
      <div
        className="relative mx-auto max-w-full overflow-hidden rounded-[clamp(12px,5%,28px)] bg-white ring-2 ring-ink shadow-device"
        style={{
          width: `min(100%, ${image.width / image.density}px, calc(max(260px, 100dvh - 280px) * ${image.width / image.height}))`,
          aspectRatio: `${image.width} / ${image.height}`,
        }}
      >
        <img className="native-device-screenshot block size-full object-contain object-top" src={image.url} width={image.width} height={image.height} alt={alt} />
      </div>
    );
  }
  return (
    <div className={`relative mx-auto max-w-full drop-shadow-device native-device-${renderer}`} style={{
      width: `min(100%, ${image.width / image.density * frame.width / frame.screenWidth}px, calc(${frameMaxHeight} * ${frame.width / frame.height}))`,
      aspectRatio: `${frame.width} / ${frame.height}`,
    }}>
      <div className="native-device-screen absolute overflow-hidden bg-white" style={{
        left: `${frame.x / frame.width * 100}%`, top: `${frame.y / frame.height * 100}%`,
        width: `${frame.screenWidth / frame.width * 100}%`, height: `${frame.screenHeight / frame.height * 100}%`,
        borderRadius: `${frame.radius / frame.screenWidth * 100}% / ${frame.radius / frame.screenHeight * 100}%`,
      }}>
        <div className="native-device-status-bar pointer-events-none absolute inset-x-0 top-0 flex items-center select-none" style={{ height: `${frame.statusHeight / frame.screenHeight * 100}%` }}>
          {frame.statusBar.rightInset === undefined ? (
            <img className="block h-auto w-full" src={frame.statusBar.src} width={frame.statusBar.width} height={frame.statusBar.height} alt="" aria-hidden="true" draggable={false} />
          ) : (
            <>
              {/* Reuse Atlas paths at the same scale in both postures; leave room for the inner camera. */}
              <svg className="absolute top-1/2 -translate-y-1/2 overflow-hidden" style={{ left: `${80 / frame.screenWidth * 100}%`, width: `${135 / frame.screenWidth * 100}%`, height: `${65 / frame.statusHeight * 100}%` }} viewBox="35 30 54 26" aria-hidden="true" focusable="false">
                <image href={frame.statusBar.src} width={frame.statusBar.width} height={frame.statusBar.height} />
              </svg>
              <svg className="absolute top-1/2 -translate-y-1/2 overflow-hidden" style={{ right: `${frame.statusBar.rightInset / frame.screenWidth * 100}%`, width: `${225 / frame.screenWidth * 100}%`, height: `${65 / frame.statusHeight * 100}%` }} viewBox="410 30 90 26" aria-hidden="true" focusable="false">
                <image href={frame.statusBar.src} width={frame.statusBar.width} height={frame.statusBar.height} />
              </svg>
            </>
          )}
        </div>
        <div className="native-device-content absolute inset-0" style={{ top: `${frame.statusHeight / frame.screenHeight * 100}%` }}>
          <img className="native-device-screenshot block size-full object-contain object-top" src={image.url} width={image.width} height={image.height} alt={alt} />
        </div>
        {frame.mask ? <img className="native-device-mask pointer-events-none absolute inset-0 block size-full select-none" src={frame.mask} alt="" aria-hidden="true" draggable={false} /> : null}
      </div>
      <img className="native-device-art pointer-events-none absolute inset-0 block size-full select-none" src={frame.src} width={frame.width} height={frame.height} alt="" aria-hidden="true" draggable={false} />
    </div>
  );
}

/**
 * A refused connection and a blocked cross-origin request both reach the page as
 * `TypeError: Failed to fetch`. Name the service and say what to check instead of echoing it.
 */
function previewFailure(error: unknown, renderer: NativePreviewRenderer, t: ReturnType<typeof useUiText>) {
  const label = nativePreviewLabels[renderer];
  const endpoint = nativePreviewEndpoint(renderer);
  const detail = error instanceof NativePreviewError
    ? error.detail
    : error instanceof Error ? error.message : String(error);
  if (error instanceof NativePreviewError && error.reason === "blocked") {
    // The service is up; it refused this page's origin. Naming the origin is the only way the
    // reader can tell this apart from a stopped service.
    const origin = typeof window === "undefined" ? null : window.location.origin;
    return {
      title: t("This page's address is not allowed", "此页面地址未被允许"),
      hint: t(
        "The service is running; it does not accept requests from this address. Open the Playground from ./scripts/dev.sh or the service overview page, or list this address in LITTLEPRESS_PLAYGROUND_ORIGINS.",
        "服务在运行，只是不接受来自这个地址的请求。请从 ./scripts/dev.sh 输出的地址或服务总览页打开，或把它写进服务的 LITTLEPRESS_PLAYGROUND_ORIGINS。",
      ),
      code: origin,
      detail: null,
    };
  }
  if (error instanceof NativePreviewError && error.reason === "androidSdkMissing") {
    return {
      title: t(`${label} preview did not start`, `${label} 预览没有启动`),
      hint: t(
        "No Android SDK was found on this computer. Install Android Studio, or set ANDROID_HOME, then run ./scripts/dev.sh again.",
        "这台电脑上没找到 Android SDK。装上 Android Studio，或设置 ANDROID_HOME，再重新运行 ./scripts/dev.sh。",
      ),
      code: endpoint,
      detail: null,
    };
  }
  if (error instanceof NativePreviewError && error.reason === "notStarted") {
    return {
      title: t(`${label} preview did not start`, `${label} 预览服务未启动`),
      hint: t(
        "The preview service failed to build or start. Check the terminal running ./scripts/dev.sh for the reason.",
        "预览服务没有起来（构建或启动失败）。请查看运行 ./scripts/dev.sh 的启动终端了解原因。",
      ),
      code: endpoint,
      detail: null,
    };
  }
  if (error instanceof NativePreviewError && error.reason === "building") {
    return {
      title: t(`${label} preview is still building`, `${label} 预览服务正在构建`),
      hint: t(
        "The preview service is still building and not ready yet. Retry shortly, or check the terminal running ./scripts/dev.sh.",
        "预览服务还在构建，暂未就绪。稍后重试，或查看运行 ./scripts/dev.sh 的启动终端。",
      ),
      code: endpoint,
      detail: null,
    };
  }
  if (error instanceof NativePreviewError && error.reason === "starting") {
    return {
      title: t(`${label} preview is starting`, `${label} 预览服务正在启动`),
      hint: t(
        "The preview service is starting and not ready yet. Retry shortly.",
        "预览服务正在启动，暂未就绪，请稍后重试。",
      ),
      code: endpoint,
      detail: null,
    };
  }
  if (error instanceof NativePreviewError && error.reason === "unreachable") {
    return {
      title: t(`${label} preview service unreachable`, `${label} 预览服务未就绪`),
      hint: t(
        "Start the local services with ./scripts/dev.sh or check the service overview page, then retry.",
        "请通过 ./scripts/dev.sh 启动本地服务或在服务总览页确认服务状态，然后重试。",
      ),
      code: endpoint,
      // "Failed to fetch" is the browser's whole report for a refused connection and is also
      // what a blocked cross-origin request looks like; the hint above is the actionable part.
      detail: null,
    };
  }
  return {
    title: t(`${label} preview failed`, `${label} 预览失败`),
    hint: null,
    code: endpoint,
    detail,
  };
}

/**
 * The failure to show once for the whole matrix: every screen failed, and for the same reason.
 * One failing screen keeps its own explanation, because the others still show pictures.
 */
function sharedFailure(profiles: readonly NativePreviewProfile[], failures: Record<string, unknown>): unknown {
  const entries = profiles.map((profile) => failures[profile.id]);
  if (entries.some((entry) => entry === undefined || entry === null)) return null;
  const reasons = new Set(entries.map((entry) => (entry instanceof NativePreviewError ? entry.reason : "unreachable")));
  return reasons.size === 1 ? entries[0] : null;
}

function FailureNotice({ error, renderer, compact = false }: { error: unknown; renderer: NativePreviewRenderer; compact?: boolean }) {
  const t = useUiText();
  const failure = previewFailure(error, renderer, t);
  if (compact) {
    return (
      <div className={cn(notice, "bg-error-surface text-error")}>
        <TriangleAlert size={18} aria-hidden="true" />
        <strong className="font-medium">{failure.title}</strong>
      </div>
    );
  }
  return (
    <div className={cn(notice, "bg-error-surface text-error")} role="alert" data-testid="native-preview-failure">
      <TriangleAlert size={18} aria-hidden="true" />
      <span className="flex min-w-0 flex-col gap-1 text-left">
        <strong className="font-medium">{failure.title}</strong>
        {failure.hint ? <small className="text-xs leading-normal text-ink-soft">{failure.hint}</small> : null}
        <code className="text-[11px] leading-normal break-all">
          {failure.detail ? `${failure.code} · ${failure.detail}` : failure.code}
        </code>
      </span>
    </div>
  );
}

function NativePreviewCard({ surface, renderer, layout, profile, compact = false, onFailure }: Props & {
  layout: NativePreviewLayout;
  profile: NativePreviewProfile;
  compact?: boolean;
  /** Reports this screen's outcome so the matrix can tell "all failed" from "one failed". */
  onFailure?: (profileId: string, error: unknown) => void;
}) {
  const t = useUiText();
  const label = nativePreviewLabels[renderer];
  const isMatrix = nativePreviewProfiles[renderer].length > 1;
  const title = profileTitle(profile, t);
  const [attempt, setAttempt] = useState(0);
  const [image, setImage] = useState<(NativePreviewImage & { url: string; key: string }) | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [statusKey, setStatusKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const key = nativePreviewKey(renderer, surface, layout, profile.id);
  const visibleImage = image?.key === key ? image : null;

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setStatusKey(key);
    setError(null);
    setLoading(true);
    setImage(null);
    void Promise.resolve().then(() => controller.signal.aborted ? null : nativePreviewCache.load(renderer, surface, controller.signal, layout, profile.id)).then((result) => {
      if (!result || controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(result.blob);
      setImage({ ...result, url: objectUrl, key });
      setLoading(false);
      onFailure?.(profile.id, null);
    }).catch((reason: unknown) => {
      if (controller.signal.aborted) return;
      setError(reason);
      setLoading(false);
      onFailure?.(profile.id, reason);
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [surface, attempt, renderer, layout, profile.id, label, key, t, onFailure]);

  const fullTitle = layout === "page" ? title : `${title} / ${t(`${label} Preview`, `${label} 预览`)}`;
  const canvasHint = renderer === "compose" ? t(
    "Rendered by Compose Desktop at this screen's size. Android font size and system settings are not applied.",
    "由 Compose Desktop 按这块屏幕的尺寸渲染，不包含 Android 的字体大小和系统设置。",
  ) : t(
    "Mac Catalyst size preview; it does not reproduce an iPhone runtime or current system state.",
    "Mac Catalyst 尺寸预览；不等同于 iPhone 运行环境或当前系统状态。",
  );
  return (
    <section className="compose-preview min-w-0 text-ink-soft" data-testid={isMatrix ? `${renderer}-preview-${profile.id}` : `${renderer}-preview`} aria-label={fullTitle} aria-busy={statusKey !== key || loading}>
      <div className={previewToolbar}>
        <span className="min-w-0 leading-snug" title={canvasHint}>
          <strong className="block min-h-[2.5em] font-medium text-foreground [overflow-wrap:anywhere]">{isMatrix ? title : fullTitle}</strong>
          {renderer === "swiftui" ? <span className="block text-muted-foreground">Mac Catalyst · {profile.density}× PNG</span> : null}
        </span>
        <div className="flex items-center justify-self-end gap-1">
          {visibleImage ? (
            <>
              <a href={visibleImage.url} target="_blank" rel="noreferrer" className={cn(buttonVariants({ variant: "ghost", size: "icon" }), toolbarButton)} aria-label={t(`Open ${title} preview at full size`, `以原始尺寸打开 ${title} 预览`)} title={t("Open full-size PNG", "打开原始尺寸 PNG")}>
                <Maximize2 aria-hidden="true" />
              </a>
              <a href={visibleImage.url} download={isMatrix ? `littlepress-${renderer}-${profile.id}.png` : `littlepress-${renderer}.png`} className={cn(buttonVariants({ variant: "ghost", size: "icon" }), toolbarButton)} aria-label={isMatrix ? t(`Download ${title} preview`, `下载 ${title} 预览`) : t(`Download ${label} preview`, `下载 ${label} 预览`)} title={t("Download PNG", "下载 PNG")}>
                <Download aria-hidden="true" />
              </a>
            </>
          ) : null}
          <Button variant="ghost" size="icon" className={toolbarButton} onClick={() => { nativePreviewCache.invalidate(renderer, surface, layout, profile.id); setAttempt((value) => value + 1); }} disabled={statusKey !== key || loading} aria-label={isMatrix ? t(`Refresh ${title} preview`, `刷新 ${title} 预览`) : t(`Refresh ${label} preview`, `刷新 ${label} 预览`)} title={t("Refresh preview", "刷新预览")}>
            <RefreshCw aria-hidden="true" />
          </Button>
        </div>
      </div>
      {statusKey !== key || loading ? <div className={notice} role="status">{t(`Rendering ${title} preview…`, `正在渲染 ${title} 预览…`)}</div> : null}
      {statusKey === key && error ? <FailureNotice error={error} renderer={renderer} compact={compact} /> : null}
      {visibleImage ? (
        <figure className="compose-preview-image">
          {layout === "page" ? (
            <img className="mx-auto block h-auto max-w-full" src={visibleImage.url} width={visibleImage.width} height={visibleImage.height} style={{ width: visibleImage.width / visibleImage.density }} alt={t(`Read-only ${label} rendering of the whole report on ${title}`, `${title} 上整份报告的只读 ${label} 渲染结果`)} />
          ) : (
            <DeviceImage image={visibleImage} profile={profile} renderer={renderer} alt={t(`Read-only ${label} rendering of the generated widget on ${title}`, `${title} 上生成组件的只读 ${label} 渲染结果`)} />
          )}
          <figcaption className="mt-2 text-right text-xs text-muted-foreground">{t("Screenshot", "截图")} · {visibleImage.width} × {visibleImage.height} px</figcaption>
        </figure>
      ) : null}
      {visibleImage?.diagnostics.length ? (
        <details className="mt-3 border-t border-border pt-3 text-xs leading-relaxed [overflow-wrap:anywhere]" open>
          <summary className="cursor-pointer text-muted-foreground"><TriangleAlert size={14} className="mx-1.5 inline align-middle" aria-hidden="true" />{t(`${visibleImage.diagnostics.length} preview diagnostics`, `${visibleImage.diagnostics.length} 条预览诊断信息`)}</summary>
          <ul className="mt-2 list-disc pl-5">{visibleImage.diagnostics.map((message, index) => <li key={`${index}:${message}`}>{message}</li>)}</ul>
        </details>
      ) : null}
    </section>
  );
}

/**
 * What a card shows for this profile at one CSS pixel per dp: the device frame around the screen,
 * or the whole-report image. A page's height depends on the report, so it has none here.
 */
function naturalSize(profile: NativePreviewProfile, layout: NativePreviewLayout): { width: number; height?: number } {
  if (layout === "page") return { width: profile.screenWidth - 2 * pageScreenMargin };
  const screenWidth = profile.widthPx / profile.density;
  const frame = deviceFrames[profile.id];
  if (!frame) return { width: screenWidth, height: profile.heightPx / profile.density };
  return { width: screenWidth * frame.width / frame.screenWidth, height: screenWidth * frame.height / frame.screenWidth };
}

/** The `gap-5` between cards, in CSS px. */
const matrixGap = 20;

export function NativePreview({ surface, renderer, layout = "device" }: Props) {
  const profiles = nativePreviewProfiles[renderer] as readonly NativePreviewProfile[];
  const [failures, setFailures] = useState<Record<string, unknown>>({});
  const reportFailure = useCallback((profileId: string, error: unknown) => {
    setFailures((previous) => {
      if ((previous[profileId] ?? null) === error) return previous;
      const next = { ...previous };
      if (error === null) delete next[profileId];
      else next[profileId] = error;
      return next;
    });
  }, []);
  if (profiles.length === 1) {
    return <NativePreviewCard renderer={renderer} surface={surface} layout={layout} profile={profiles[0]} />;
  }
  const shared = sharedFailure(profiles, failures);
  // Side by side, every screen is drawn at one scale: each column is as wide as its canvas at that
  // scale. The row is never wider than all of them at 1x, nor, for devices, so wide that the tallest
  // frame no longer fits the window. A narrow container shows one card per row instead.
  const sizes = profiles.map((profile) => naturalSize(profile, layout));
  const total = sizes.reduce((sum, size) => sum + size.width, 0);
  const gaps = matrixGap * (profiles.length - 1);
  const tallest = Math.max(0, ...sizes.map((size) => size.height ?? 0));
  const row = tallest
    ? `min(${total + gaps}px, ${frameMaxHeight} * ${total / tallest} + ${gaps}px)`
    : `${total + gaps}px`;
  return (
    <div className="native-preview-matrix @container/native-preview w-full min-w-0" data-testid={`${renderer}-preview`}>
      {shared !== null ? <FailureNotice error={shared} renderer={renderer} /> : null}
      <div
        className="mx-auto grid grid-cols-1 items-start gap-5 @min-[640px]/native-preview:max-w-(--native-preview-row) @min-[640px]/native-preview:grid-cols-(--native-preview-columns)"
        style={{ "--native-preview-columns": sizes.map((size) => `minmax(0, ${size.width}fr)`).join(" "), "--native-preview-row": row } as CSSProperties}
      >
        {profiles.map((profile) => (
          <NativePreviewCard
            key={profile.id}
            renderer={renderer}
            surface={surface}
            layout={layout}
            profile={profile}
            compact={shared !== null}
            onFailure={reportFailure}
          />
        ))}
      </div>
    </div>
  );
}
