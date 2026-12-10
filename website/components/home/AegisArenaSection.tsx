"use client";

import { useEffect, useRef, useState } from "react";
import type { HomeCopy, HomeLanguage } from "./copy";

interface AegisArenaSectionProps {
  copy: HomeCopy["aegis"];
  language: HomeLanguage;
}

export function AegisArenaSection({ copy, language }: AegisArenaSectionProps) {
  const sectionRef = useRef<HTMLElement>(null);
  const [selectedId, setSelectedId] = useState(copy.demos[0]!.id);
  const [mounted, setMounted] = useState(false);
  const [resetCount, setResetCount] = useState(0);

  const activeDemo = copy.demos.find((d) => d.id === selectedId) ?? copy.demos[0]!;

  useEffect(() => {
    const el = sectionRef.current;
    if (!el || mounted) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setMounted(true);
          observer.disconnect();
        }
      },
      { rootMargin: "260px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [mounted]);

  const locale = language === "zh" ? "zh" : "en";
  const iframeSrc = `/aegis/run.html?program=programs/${activeDemo.id}.js&meta=programs/${activeDemo.id}.json&theme=${activeDemo.theme}&locale=${locale}&r=${resetCount}`;

  return (
    <section
      id="aegis"
      ref={sectionRef}
      className="relative py-24 sm:py-28"
    >
      <div className="mx-auto max-w-7xl px-6">
        <div className="max-w-3xl">
          <h2 className="text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl lg:text-[42px] lg:leading-[1.15]">
            {copy.heading}
          </h2>
          <p className="mt-4 text-lg leading-relaxed text-slate-600">
            {copy.lead}
          </p>
        </div>

        {/* Program selector bar */}
        <div
          role="tablist"
          aria-label={copy.tabsAria}
          className="mt-10 flex flex-wrap gap-2.5"
        >
          {copy.demos.map((demo) => {
            const active = demo.id === activeDemo.id;
            return (
              <button
                key={demo.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setSelectedId(demo.id);
                  setMounted(true);
                }}
                className={`lp-spring-btn min-h-[44px] rounded-full px-5 py-2.5 text-base font-medium transition-colors ${
                  active
                    ? "bg-slate-950 text-white shadow-[0_10px_28px_-10px_rgba(15,23,42,0.55)]"
                    : "border border-slate-300 bg-white text-slate-800 hover:border-slate-500 hover:bg-slate-50"
                }`}
              >
                {demo.label}
              </button>
            );
          })}
        </div>

        {/* Single active Aegis 2.2.0 QuickJS + WebGL sandbox stage */}
        <div className="lp-glass-panel mt-6 overflow-hidden rounded-3xl p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200/80 pb-4">
            <div className="min-w-0">
              <p className="text-base font-semibold text-slate-950">
                {activeDemo.prompt}
              </p>
              <p className="mt-1 text-sm text-slate-600">
                {activeDemo.hint}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setMounted(true);
                setResetCount((n) => n + 1);
              }}
              className="lp-spring-btn min-h-[42px] shrink-0 rounded-full border border-slate-400 bg-white px-4 text-sm font-medium text-slate-900 hover:border-slate-700 hover:bg-slate-50"
            >
              {copy.resetBtn}
            </button>
          </div>

          <div
            className={`relative mt-5 overflow-hidden rounded-2xl border ${
              activeDemo.theme === "dark"
                ? "border-slate-800 bg-[#0b1016]"
                : "border-slate-200 bg-white"
            }`}
            style={{ minHeight: activeDemo.height }}
          >
            {mounted ? (
              <iframe
                key={`${activeDemo.id}-${locale}-${resetCount}`}
                src={iframeSrc}
                title={`${copy.promptPrefix}: ${activeDemo.label}`}
                className="block w-full border-0"
                style={{ height: activeDemo.height }}
                sandbox="allow-scripts allow-same-origin"
              />
            ) : (
              <div className="flex h-full min-h-[420px] flex-col items-center justify-center gap-4 p-8 text-center">
                <p className="text-base text-slate-300">{copy.loadingText}</p>
                <button
                  type="button"
                  onClick={() => setMounted(true)}
                  className="lp-spring-btn min-h-[44px] rounded-full bg-blue-600 px-6 text-base font-medium text-white hover:bg-blue-700"
                >
                  {copy.launchBtn}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
