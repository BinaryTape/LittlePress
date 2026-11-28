"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import type { HomeCopy } from "./copy";
import styles from "./home.module.css";
import { Proofs, SectionHeader } from "./margins";
import { useInView, usePageVisible, useReducedMotion } from "./motion";

/*
 * The SDKs: a stage in the colours of the product the widget sits in, with the widget drawn by the
 * real Atlas Web renderer in one style pack after another, and the code that draws it with the
 * Web, iOS and Android SDKs laid on the stage beside it. Each pack draws its own metric strip,
 * chart, note and button. Each change is printed over the last one by a pass from left to right.
 * Below 1280px the code sits above the stage.
 *
 * The renderer draws the five previews at build time (scripts/render-sdk-previews.mjs, into
 * public/sdk-previews/); the page fetches that HTML, so none of the renderer's code ships with it.
 * The renderer's stylesheet is only needed here, so it comes inside the same file as the previews
 * (one response, so always from the same build) when the stage comes within a screen of the window.
 */

type Previews = Record<string, string>;

// The page around the widget in each product: each pack's own `background` token
// (ui-foundation/surface/contracts/catalog/styles/packs/*.json), which the renderer leaves to the host.
const hostBackground: Record<string, string> = {
  neutral: "#f4f4f5",
  editorial: "#faf9f5",
  minimal: "#ffffff",
  system: "#f2f2f7",
  m3: "#f3edf7",
};

const SHOW_MS = 3200;

/** Adds the renderer's stylesheet, which arrives with the previews, once. */
function addRendererStyles(css: string) {
  const id = "lp-renderer-styles";
  if (document.getElementById(id)) return;
  document.head.append(Object.assign(document.createElement("style"), { id, textContent: css }));
}

function Preview({ pack, html }: { pack: string; html: string }) {
  return (
    <div className="absolute inset-0 flex items-center justify-center overflow-hidden p-8 xl:justify-end xl:pr-[7%] max-md:p-3" style={{ background: hostBackground[pack] }}>
      <div className="w-full max-w-[460px]" dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}

type Platform = "Web" | "iOS" | "Android";

/**
 * How an app draws a LittlePress answer on each platform, as the public SDK presents it: one
 * package and one `LittlePressSurface` per platform. The Atlas components are registered inside
 * the SDK, so nothing about them shows here.
 */
const samples: Record<Platform, { file: string; lines: string[][] }> = {
  Web: {
    file: "Answer.tsx",
    lines: [
      ["k:import", " { LittlePressSurface } ", "k:from", " ", "s:\"@littlepress/react\"", ";"],
      [""],
      ["<LittlePressSurface"],
      ["  surface={answer.surface}"],
      ["  style=", "s:\"editorial\""],
      ["  onAction={(action) => agent.send(action)}"],
      ["/>"],
    ],
  },
  iOS: {
    file: "AnswerView.swift",
    lines: [
      ["k:import", " LittlePress"],
      [""],
      ["LittlePressSurface("],
      ["  surface: answer.surface,"],
      ["  onAction: { action ", "k:in", " agent.send(action) }"],
      [")"],
    ],
  },
  Android: {
    file: "Answer.kt",
    lines: [
      ["k:import", " ai.littlepress.LittlePressSurface"],
      [""],
      ["LittlePressSurface("],
      ["  surface = answer.surface,"],
      ["  onAction = { action -> agent.send(action) },"],
      [")"],
    ],
  },
};

function Code() {
  const [platform, setPlatform] = useState<Platform>("Web");
  const sample = samples[platform];
  const part = (text: string, key: number) =>
    text.startsWith("k:") ? <span key={key} className="text-[var(--ink)]">{text.slice(2)}</span>
    : text.startsWith("s:") ? <span key={key} className="text-[var(--ink-mid)]">{text.slice(2)}</span>
    : <Fragment key={key}>{text}</Fragment>;
  return (
    <div className={`${styles.window} flex min-w-0 flex-col`}>
      <div className="flex h-11 items-center justify-between border-b border-[var(--rule-soft)] px-4">
        <div className="flex gap-1" role="tablist">
          {(Object.keys(samples) as Platform[]).map((name) => (
            <button
              key={name}
              type="button"
              role="tab"
              aria-selected={name === platform}
              onClick={() => setPlatform(name)}
              className={`h-7 cursor-pointer rounded-full px-3 text-[12.5px] transition-colors ${name === platform ? "bg-[var(--tint)] text-[var(--ink)]" : "text-[var(--ink-muted)] hover:text-[var(--ink)]"}`}
            >
              {name}
            </button>
          ))}
        </div>
        <span className="font-mono text-[12px] text-[var(--ink-muted)]">{sample.file}</span>
      </div>
      <pre className="flex-1 overflow-x-auto px-5 py-5 font-mono text-[12.5px] leading-[1.8] text-[var(--ink-soft)] max-md:px-4 max-md:text-[11px]" role="tabpanel">
        <code>
          {sample.lines.map((line, i) => (
            <Fragment key={`${platform}-${i}`}>
              {line.map(part)}
              {"\n"}
            </Fragment>
          ))}
        </code>
      </pre>
    </div>
  );
}

export function SdkScene({ copy, lang }: { copy: HomeCopy; lang: string }) {
  const stage = useRef<HTMLDivElement>(null);
  const inView = useInView(stage, "-10% 0px");
  const visible = usePageVisible();
  const reduced = useReducedMotion();
  const [shown, setShown] = useState({ current: 0, previous: 0 });
  const [previews, setPreviews] = useState<Previews | null>(null);
  const names = previews ? Object.keys(previews) : [];

  const near = useInView(stage, "100% 0px", true);

  useEffect(() => {
    if (!near) return;
    let current = true;
    // The previews and their styles come in one response; the styles go in before the previews show.
    fetch(`/sdk-previews/${lang}-with-styles.json`)
      .then((response) => (response.ok ? response.json() : null))
      .then((loaded: { styles: string; previews: Previews } | null) => {
        if (!current || !loaded) return;
        addRendererStyles(loaded.styles);
        setPreviews(loaded.previews);
      })
      // Without the previews the stage stays empty; nothing else on the page depends on them.
      .catch(() => {});
    return () => { current = false; };
  }, [near, lang]);

  useEffect(() => {
    if (!inView || !visible || reduced || names.length < 2) return;
    const id = window.setTimeout(() => setShown(({ current }) => ({ current: (current + 1) % names.length, previous: current })), SHOW_MS);
    return () => window.clearTimeout(id);
  }, [inView, visible, reduced, shown, names.length]);

  const preview = (index: number) => (previews ? <Preview pack={names[index]} html={previews[names[index]]} /> : null);

  return (
    <section className="relative px-6 py-[clamp(96px,16vh,160px)] max-md:px-3">
      <Proofs sheets={[{ side: "right", top: "48%", width: 200, height: 270, rotate: 5, past: 112, drift: 0.16 }]} />
      <SectionHeader heading={copy.sdk.heading} lead={copy.sdk.lead} />
      <div ref={stage} className="relative mx-auto mt-[clamp(40px,7vh,72px)] max-w-[1240px]">
        <div className="relative z-10 xl:absolute xl:top-1/2 xl:left-12 xl:w-[min(44%,520px)] xl:-translate-y-1/2 max-xl:mb-4">
          <Code />
        </div>
        <div className="relative h-[640px] overflow-hidden rounded-[24px] border border-[var(--rule)] bg-[#f4f4f5] max-md:h-[620px] max-md:rounded-[18px]" aria-hidden="true">
          {preview(shown.previous)}
          {shown.current !== shown.previous ? (
            <div key={shown.current} className={`${styles.wipe} absolute inset-0`}>
              {preview(shown.current)}
            </div>
          ) : null}
          {shown.current !== shown.previous ? <span key={`head-${shown.current}`} className={styles.printHead} /> : null}
        </div>
      </div>
    </section>
  );
}
