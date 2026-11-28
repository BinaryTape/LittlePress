import { translate, type Language } from "@littlepress/atlas-lab/locale";
import { cn } from "cn";
import { useMemo, type ReactNode } from "react";
import { PREVIEW_BOUNDARY_CLASS } from "../shared/preview/previewStyles";
import { PACKS, type AtlasPreferences, type PackKey, type PreviewMode } from "./atlasPreferences";
import { Panel } from "./AtlasDetail";
import { TokenSample } from "./DemoPreview";

/** Colour roles: [variable, name, message key for what it is for]. The five packs share one flat set. */
const COLOR_ROLES = [
  ["--background", "Background", "colorBackground"], ["--surface", "Surface", "colorSurface"],
  ["--surface-variant", "Surface / Variant", "colorSurfaceVariant"], ["--surface-disabled", "Surface / Disabled", "colorSurfaceDisabled"],
  ["--text", "Text", "colorText"], ["--text-variant", "Text / Variant", "colorTextVariant"],
  ["--text-disabled", "Text / Disabled", "colorTextDisabled"], ["--text-reverse", "Text / Reverse", "colorTextReverse"],
  ["--text-reverse-variant", "Text / Reverse Variant", "colorTextReverseVariant"], ["--hover", "Hover", "colorHover"],
  ["--accent", "Accent", "colorAccent"], ["--accent-container", "Accent / Container", "colorAccentContainer"],
  ["--outline", "Outline", "colorOutline"], ["--pass", "Pass", "colorPass"], ["--caution", "Caution", "colorCaution"],
  ["--error", "Error", "colorError"], ["--extend-blue", "Extend / Blue", "colorExtendBlue"], ["--extend-red", "Extend / Red", "colorExtendRed"],
  ["--series-1", "Series / 1", "colorSeries1"], ["--series-2", "Series / 2", "colorSeries2"],
  ["--series-3", "Series / 3", "colorSeries3"], ["--series-4", "Series / 4", "colorSeries4"],
] as const;
/** Type roles: [variable, name, message key, Chinese sample, English sample]. Samples follow the interface language. */
const TYPE_TOKENS = [
  ["--display", "Display", "typeDisplay", "The Scarcity Machine", "The Scarcity Machine"],
  ["--headline", "Headline", "typeHeadline", "候补名单的静默崛起", "The Quiet Rise of the Waiting List"],
  ["--title-large", "Title · Large", "typeTitleLarge", "上线以后,麻烦才开始", "Once it ships, the real trouble starts"],
  ["--title-small", "Title · Small", "typeTitleSmall", "The Refusal Economy", "The Refusal Economy"],
  ["--body-large", "Body · Large", "typeBodyLarge", "把读者拉进来的第一段,略大于正文。", "The first paragraph that pulls the reader in, slightly larger than body text."],
  ["--body-medium", "Body · Medium", "typeBodyMedium", "正文 45-55 字符行长,中英混排 the product is the queue。", "Body copy runs 45-55 characters per line; the product is the queue."],
  ["--body-small", "Body · Small", "typeBodySmall", "密排次要正文,用于侧栏与注解块。", "Dense secondary body text, used in sidebars and annotation blocks."],
  ["--label-large", "Label · Large", "typeLabelLarge", "SUBSCRIBE", "SUBSCRIBE"],
  ["--label-small", "Label · Small", "typeLabelSmall", "ISSUE 07 · 8 MIN READ", "ISSUE 07 · 8 MIN READ"],
] as const;
const ALIGNMENT_TOKEN = "--alignment";
const SPACE_STEPS = ["--space-2xs", "--space-xs", "--space-sm", "--space-md", "--space-lg", "--space-xl", "--space-2xl"];
const SIZE_ANCHORS = ["--size-control", "--size-row", "--size-avatar", "--size-icon"];
const RADIUS_SCALE = [["--radius-control", "radiusControl"], ["--radius-surface", "radiusSurface"], ["--radius-surface-lg", "radiusLargeSurface"], ["--radius-pill", "radiusPill"]] as const;
const OVERVIEW_ROLES = ["--background", "--surface", "--surface-variant", "--text", "--text-variant", "--outline", "--accent", "--accent-container"];

/**
 * Reads the given variables for a pack and mode from an off-screen probe inside a shadow root
 * with the preview sheets, the same place the previews read them.
 */
export function readPack(sheets: readonly CSSStyleSheet[], probes: { pack: PackKey; mode: PreviewMode }[], names: readonly string[]) {
  const host = document.createElement("div");
  host.style.cssText = "position:absolute;left:-9999px;top:0";
  document.body.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  shadow.adoptedStyleSheets = [...sheets];
  const boundary = document.createElement("div");
  boundary.className = PREVIEW_BOUNDARY_CLASS;
  shadow.append(boundary);
  const values = probes.map(({ pack, mode }) => {
    const probe = document.createElement("div");
    probe.dataset.pack = pack;
    probe.dataset.mode = mode;
    boundary.append(probe);
    const style = getComputedStyle(probe);
    return Object.fromEntries(names.map((name) => [name, style.getPropertyValue(name).trim()]));
  });
  host.remove();
  return values;
}

type Rgba = { r: number; g: number; b: number; a: number };

function parseColor(value: string): Rgba | null {
  const text = value.trim();
  let match = text.match(/^#([0-9a-f]{3,8})$/i);
  if (match) {
    let hex = match[1];
    if (hex.length === 3 || hex.length === 4) hex = hex.split("").map((c) => c + c).join("");
    const a = hex.length >= 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
    return { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16), a };
  }
  match = text.match(/rgba?\(([^)]+)\)/i);
  if (match) {
    const parts = match[1].split(/[,\s/]+/).filter(Boolean).map(parseFloat);
    return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] == null ? 1 : parts[3] };
  }
  return null;
}
const compositeOver = (color: Rgba, base: Rgba) => color.a >= 1 ? color
  : { r: Math.round(color.r * color.a + base.r * (1 - color.a)), g: Math.round(color.g * color.a + base.g * (1 - color.a)), b: Math.round(color.b * color.a + base.b * (1 - color.a)), a: 1 };
const luminance = (color: Rgba) => {
  const channel = (value: number) => { const v = value / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
};
const hex2 = (value: number) => Math.round(value).toString(16).padStart(2, "0").toUpperCase();
const px = (value: string | undefined) => parseFloat(value ?? "") || 0;

/**
 * Every pack's colours at a glance, then the selected pack's colour roles, scale, hierarchy,
 * type roles and alignment tendency, all read from Atlas's own packs.css. Shown in the
 * catalogue's design tokens sheet, which has the title.
 */
export function AtlasTokens({ sheets, preferences, language, onPack }: {
  sheets: readonly CSSStyleSheet[];
  preferences: AtlasPreferences;
  language: Language;
  onPack: (pack: PackKey) => void;
}) {
  const t = (key: string) => translate(language, key);
  const overview = useMemo(() => PACKS.map((pack) => ({
    pack,
    modes: readPack(sheets, [{ pack: pack.key, mode: "light" }, { pack: pack.key, mode: "dark" }], OVERVIEW_ROLES),
  })), [sheets]);
  const current = useMemo(() => readPack(sheets, [{ pack: preferences.pack, mode: preferences.mode }], [
    ...COLOR_ROLES.map((role) => role[0]), ALIGNMENT_TOKEN, ...SPACE_STEPS, ...SIZE_ANCHORS,
    ...RADIUS_SCALE.map((role) => role[0]), ...TYPE_TOKENS.map((role) => role[0]),
  ])[0], [sheets, preferences.pack, preferences.mode]);
  // Translucent roles are shown composited onto the opaque background canvas.
  const base = parseColor(current["--background"] ?? "") ?? { r: 255, g: 255, b: 255, a: 1 };
  const mono = "font-mono text-[10px] text-ink-muted";
  return (
    <div className="grid gap-4 p-6 phone:p-4">
      <Panel id="tokens-overview" title={t("overview")}>
        <div className="grid gap-2">
          {overview.map(({ pack, modes }) => (
            <button
              key={pack.key}
              type="button"
              aria-pressed={pack.key === preferences.pack}
              onClick={() => onPack(pack.key)}
              className="flex items-center gap-4 rounded-lg border border-border px-3 py-[9px] text-left hover:border-ink-label aria-pressed:border-ink-soft aria-pressed:bg-muted @max-[780px]:flex-wrap"
            >
              <b className="min-w-[70px] text-[12.5px] font-[650]">{pack.label}</b>
              {modes.map((values, index) => (
                <span key={index} className="flex items-center gap-[3px]">
                  <span className="mr-[5px] font-mono text-[8.5px] font-semibold text-ink-muted uppercase">{index ? "dark" : "light"}</span>
                  {Object.values(values).map((color, swatch) => <i key={swatch} className="size-5 rounded-[5px] border border-foreground/10" style={{ background: color }} />)}
                </span>
              ))}
            </button>
          ))}
        </div>
      </Panel>
      <Panel id="tokens-colors" title={t("colors")}>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(232px,1fr))] gap-2 @max-[400px]:grid-cols-1">
          {COLOR_ROLES.map(([name, label, key]) => {
            const raw = current[name] ?? "";
            const color = parseColor(raw);
            const description = <div><b className="block text-sm leading-[1.2] font-[650]">{label}</b><small className="mt-[3px] block text-[11px] leading-[1.35] font-medium opacity-[0.74]">{t(key)}</small></div>;
            if (!color) {
              return (
                <div key={name} className="swatch flex min-h-[116px] flex-col justify-between rounded-[10px] border border-dashed border-border bg-paper px-[15px] py-3.5 text-ink-muted">
                  {description}
                  <div><code className="block font-mono text-[11px]">{name}</code><span className="mt-0.5 block font-mono text-[10.5px] opacity-[0.66]">{t("notMigrated")}</span></div>
                </div>
              );
            }
            const shown = compositeOver(color, base);
            const value = color.a === 0 ? t("transparentBackground")
              : `#${hex2(color.r)}${hex2(color.g)}${hex2(color.b)}${color.a < 1 ? ` · ${hex2(color.a * 255)} ${(color.a * 100).toFixed(1)}%` : ""}`;
            return (
              <div key={name} className="swatch flex min-h-[116px] flex-col justify-between overflow-hidden rounded-[10px] border border-ink-muted/30 px-[15px] py-3.5"
                style={{ background: color.a < 1 ? `rgb(${shown.r},${shown.g},${shown.b})` : raw, color: luminance(shown) < 0.42 ? "#ffffff" : "#141414" }}>
                {description}
                <div><code className="block font-mono text-[11px] opacity-[0.92]">{name}</code><span className="mt-0.5 block font-mono text-[10.5px] opacity-[0.66]">{value}</span></div>
              </div>
            );
          })}
        </div>
      </Panel>
      <Panel id="tokens-scale" title={t("scale")}>
        <div className="grid grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-[26px] @max-[780px]:grid-cols-1">
          <div>
            <div className="mb-[11px] font-mono text-[10px] font-[650] tracking-[0.06em] text-ink-muted uppercase">{t("spacing")}</div>
            {SPACE_STEPS.filter((name) => current[name]).map((name) => (
              <div key={name} className="mb-[7px] flex items-center gap-2.5">
                <span className="w-[34px] flex-none font-mono text-[10px] text-ink-label">{name.slice(8)}</span>
                <i className="h-3 flex-none rounded-[2px] bg-ink-soft opacity-55" style={{ width: px(current[name]) }} />
                <span className={mono}>{current[name]}</span>
              </div>
            ))}
          </div>
          <div>
            <div className="mb-[11px] font-mono text-[10px] font-[650] tracking-[0.06em] text-ink-muted uppercase">{t("sizes")}</div>
            <div className="flex flex-wrap items-end gap-3.5">
              {SIZE_ANCHORS.filter((name) => current[name]).map((name) => (
                <div key={name} className="flex flex-col items-center gap-[5px]">
                  <i className="border border-border bg-surface-sunken" style={{ width: px(current[name]), height: px(current[name]) }} />
                  <b className="font-mono text-[9px] font-semibold text-ink-label">{name.slice(7)}</b>
                  <span className="font-mono text-[9px] text-ink-muted">{current[name]}</span>
                </div>
              ))}
            </div>
          </div>
          <div>
            <div className="mb-[11px] font-mono text-[10px] font-[650] tracking-[0.06em] text-ink-muted uppercase">{t("radii")}</div>
            <div className="flex flex-wrap gap-3.5">
              {RADIUS_SCALE.filter(([name]) => current[name]).map(([name, key]) => (
                <div key={name} className="flex flex-col items-center gap-[5px]">
                  <i className="size-[38px] border border-border bg-surface-sunken" style={{ borderRadius: current[name] }} />
                  <b className="font-mono text-[9px] font-semibold text-ink-label">{t(key)}</b>
                  <span className="font-mono text-[9px] text-ink-muted">{current[name]}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </Panel>
      <Panel id="tokens-hierarchy" title={t("hierarchy")}>
        <TokenSample sheets={sheets} preferences={preferences} className="atlas-hierarchy">
          {[1, 2, 3].map((level) => <div key={level} className="lh-cell"><div className={`lh lh-${level}`}><b>L{level}</b></div></div>)}
        </TokenSample>
      </Panel>
      <div className="grid grid-cols-[minmax(0,1fr)_320px] items-start gap-4 @max-[960px]:grid-cols-1">
        <Panel id="tokens-typography" title={t("typography")}>
          {TYPE_TOKENS.map(([name, label, key, sampleZh, sampleEn]) => {
            const match = (current[name] ?? "").match(/^(\d+)\s+([\d.]+px)\s*\/\s*([\d.]+)/);
            const extra = name === "--label-small" ? { letterSpacing: "var(--meta-tracking)", textTransform: "uppercase" as const }
              : name === "--display" ? { fontVariantNumeric: "tabular-nums" } : {};
            return (
              <div key={name} className="grid grid-cols-[152px_minmax(0,1fr)] items-start gap-[22px] border-b border-border py-[15px] last:border-b-0 @max-[400px]:grid-cols-1 @max-[400px]:gap-3">
                <div className="flex flex-col gap-[3px]">
                  <b className="text-xs leading-[1.25] font-[650] text-ink">{label}</b>
                  <span className="text-[10.5px] leading-[1.35] text-ink-muted">{t(key)}</span>
                  <span className="mt-px font-mono text-[10px] tracking-[0.02em] text-ink-muted">{match ? `${match[1]} · ${match[2]}/${match[3]}` : ""}</span>
                </div>
                <TokenSample sheets={sheets} preferences={preferences} className="atlas-type-sample" style={{ font: `var(${name})`, ...extra }}>
                  {language === "en" ? sampleEn : sampleZh}
                </TokenSample>
              </div>
            );
          })}
        </Panel>
        <div className="grid gap-4">
          <Panel id="tokens-tendency" title={t("tendency")}>
            <div className="grid gap-3">
              <div className="flex flex-col gap-[3px]">
                <b className="text-xs font-[650] text-ink">Alignment</b>
                <span className="text-[10.5px] text-ink-muted">{t("alignmentHelp")}</span>
                <span className="font-mono text-[10px] text-ink-muted">{ALIGNMENT_TOKEN} · {current[ALIGNMENT_TOKEN] || "left"}</span>
              </div>
              <TokenSample sheets={sheets} preferences={preferences} className="atlas-alignment-sample" style={{ textAlign: `var(${ALIGNMENT_TOKEN})` as never }}>
                <span><i style={{ width: "82%" }} /></span><span><i style={{ width: "58%" }} /></span><span><i style={{ width: "70%" }} /></span>
              </TokenSample>
            </div>
          </Panel>
          <Panel id="tokens-rules" title={t("rules")}>
            <ul className="grid list-disc gap-1.5 pl-[17px] text-sm text-ink-label">
              {["tokenRule1", "tokenRule2", "tokenRule3", "tokenRule4"].map((key) => <li key={key}>{t(key)}</li>)}
            </ul>
          </Panel>
        </div>
      </div>
    </div>
  );
}
