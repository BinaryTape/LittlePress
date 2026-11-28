import type { ComponentRecord } from "@littlepress/atlas-lab/types";
import { useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { IsolatedPreview } from "../shared/preview/IsolatedPreview";
import type { AtlasPreferences, Device } from "./atlasPreferences";
import { ATLAS_SERVICE } from "./atlasPreviewStyles";
import { AppNavbar, ModalClose, demoContext } from "./demoContext";

const DROP_CAP_PUNCTUATION = /[\s'"“”‘’…—–.,!?，。！？、：:；;（）()［］[\]｛｝{}《》〈〉]/;

function isCjk(char: string) {
  const code = char.codePointAt(0) ?? 0;
  return (code >= 0x3400 && code <= 0x9fff) || (code >= 0x3040 && code <= 0x30ff) || (code >= 0xac00 && code <= 0xd7af);
}

/** A drop cap is sized for CJK or Latin by the first letter in the language on screen. */
function syncDropCaps(root: ParentNode, lang: string) {
  root.querySelectorAll<HTMLElement>(".lp-dropcap").forEach((node) => {
    const localized = node.querySelector(lang);
    const text = (localized ? localized.textContent ?? "" : node.textContent ?? "").trimStart();
    const lead = Array.from(text).find((char) => !DROP_CAP_PUNCTUATION.test(char)) ?? "";
    node.dataset.dropcapScript = isCjk(lead) ? "cjk" : "latin";
  });
}

/** A slider in a control demo shows its value as you drag it. */
function onDemoInput(event: FormEvent<HTMLElement>) {
  const slider = event.target;
  if (!(slider instanceof HTMLInputElement) || !slider.matches(".lp-control-demo .lp-slider")) return;
  const min = Number(slider.min || 0);
  const max = Number(slider.max || 100);
  if (max <= min) return;
  slider.style.setProperty("--lp-range-progress", `${(slider.valueAsNumber - min) / (max - min) * 100}%`);
  const output = slider.closest(".lp-field")?.querySelector("output");
  if (output) output.textContent = `${slider.value} / ${max}`;
}

/**
 * The element that takes the selected style pack, mode and preview language, like
 * `[data-preview-theme]` in Atlas's stylesheets. Renders inside a preview's shadow root.
 * Some components lean toward centred text when the pack says so (`--alignment`).
 */
function Themed({ preferences, className, children }: {
  preferences: AtlasPreferences;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [alignment, setAlignment] = useState<"center" | "start">("start");
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    setAlignment(getComputedStyle(node).getPropertyValue("--alignment").trim() === "center" ? "center" : "start");
    syncDropCaps(node, preferences.lang);
  });
  return (
    <div data-lang={preferences.lang} lang={preferences.lang === "en" ? "en" : "zh-Hans"} onInput={onDemoInput}>
      <div
        ref={ref}
        data-preview-theme=""
        data-pack={preferences.pack}
        data-mode={preferences.mode}
        data-alignment={alignment}
        className={className}
      >
        {children}
      </div>
    </div>
  );
}

function usesAlignmentTendency(record: ComponentRecord) {
  return record.family === "PageHero" || record.family === "CtaBlock" || record.id === "S22" || record.id === "S34";
}

/** A list card's thumbnail: the first demo on the pack's canvas. Decorative; the card's link names it. */
export function CardPreview({ record, sheets, preferences }: { record: ComponentRecord; sheets: readonly CSSStyleSheet[]; preferences: AtlasPreferences }) {
  const demo = record.demos?.[0];
  return (
    <IsolatedPreview sheets={sheets} className="h-full" inert aria-hidden="true">
      <Themed preferences={preferences} className="atlas-card-preview pv">
        <div dangerouslySetInnerHTML={{ __html: demo?.previewHtml || demo?.html || "" }} />
      </Themed>
    </IsolatedPreview>
  );
}

const DEVICE_WIDTH: Record<Device, number> = { phone: 450, tablet: 1320 };
const DEVICE_HEIGHT: Record<Device, number> = { phone: 920, tablet: 940 };
const SYSTEM_BAR: Record<Device, string> = { phone: "phone-system-bar.svg", tablet: "tablet-system-bar.svg" };
const DEVICE_ART: Record<Device, string> = { phone: "phone-frame.svg", tablet: "tablet-frame.svg" };

/**
 * A demo in a generic device frame with a made-up app around it (a modal over a dimmed page on
 * the tablet). The frame keeps its real size and is scaled down to the space it is given.
 */
export function DevicePreview({ record, html, sheets, preferences }: {
  record: ComponentRecord;
  html: string;
  sheets: readonly CSSStyleSheet[];
  preferences: AtlasPreferences;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState<number | null>(null);
  useLayoutEffect(() => {
    const node = stage.current;
    if (!node) return;
    const measure = () => setAvailable(node.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const device = preferences.device;
  const width = DEVICE_WIDTH[device];
  const scale = available ? Math.min(1, available / width) : 1;
  const context = demoContext(record.cluster);
  const demo = (
    <div className={`demo-zone${usesAlignmentTendency(record) ? " lp-align-tendency" : ""}`} dangerouslySetInnerHTML={{ __html: html }} />
  );
  const content = device === "tablet" ? (
    <div className="content pv modal-stage preview-overlay">
      <div className="modal-backdrop-page"><AppNavbar title={context.nav} /><div className="ctx">{context.top}</div></div>
      <div className="modal-dim" />
      <div className="pv-modal preview-scroll" data-preview-scroll="">
        <div className="pv-modal-head"><span>{record.name || "Preview"}</span><ModalClose /></div>
        {demo}
      </div>
    </div>
  ) : (
    <div className="content pv preview-scroll preview-scroll-padded" data-preview-scroll="">
      <AppNavbar title={context.nav} />
      <div className="ctx ctx-top">{context.top}</div>
      {demo}
      <div className="ctx ctx-bottom">{context.bottom}</div>
    </div>
  );
  return (
    <div ref={stage} className="flex min-w-0 justify-center py-2.5">
      <IsolatedPreview
        sheets={sheets}
        className="atlas-device-preview"
        style={{ width: width * scale, height: DEVICE_HEIGHT[device] * scale }}
        data-scale={scale.toFixed(4)}
      >
        <div className="fit" style={{ width: width * scale, height: DEVICE_HEIGHT[device] * scale, ["--atlas-device-scale" as string]: scale }}>
          <div className={`device ${device}`}>
            <Themed preferences={preferences} className="screen preview-viewport">
              {content}
              <img className="system-bar sb-auto" src={`${ATLAS_SERVICE}/assets/${SYSTEM_BAR[device]}`} alt="" aria-hidden="true" draggable={false} />
            </Themed>
            <img className="device-art" src={`${ATLAS_SERVICE}/assets/${DEVICE_ART[device]}`} alt="" aria-hidden="true" draggable={false} />
          </div>
        </div>
      </IsolatedPreview>
    </div>
  );
}

/** A small sample that reads the selected pack's variables, for the tokens page. */
export function TokenSample({ sheets, preferences, className, style, children }: {
  sheets: readonly CSSStyleSheet[];
  preferences: AtlasPreferences;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <IsolatedPreview sheets={sheets} className="min-w-0">
      <Themed preferences={preferences}>
        <div className={className} style={style}>{children}</div>
      </Themed>
    </IsolatedPreview>
  );
}
