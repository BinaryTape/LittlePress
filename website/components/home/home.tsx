"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AegisArenaSection } from "./AegisArenaSection";
import { ArchitectureAndStartSection } from "./ArchitectureAndStartSection";
import { homeCopy } from "./copy";
import { HeroKineticCanvas } from "./HeroKineticCanvas";
import { LiveSurface, type DispatchedAgentAction } from "./LiveSurface";
import { HERO_PRESET_IDS, getPresetItem, promptFor, type PresetId } from "./presets";
import { ShowcaseGallerySection } from "./ShowcaseGallerySection";
import { SpeedProofSection } from "./SpeedProofSection";
import { TiltCard } from "./TiltCard";

const GITHUB_URL = "https://github.com/BinaryTape/LittlePress";

export function Home({ lang }: { lang: string }) {
  const { language, copy } = homeCopy(lang);
  const [heroId, setHeroId] = useState<PresetId>(
    language === "zh" ? "interactive-quote" : HERO_PRESET_IDS[0]!,
  );
  const [burstKey, setBurstKey] = useState(0);
  const [pressKey, setPressKey] = useState(0);
  const [pressing, setPressing] = useState(false);
  const [motionPaused, setMotionPaused] = useState(false);
  const [lastAction, setLastAction] = useState<DispatchedAgentAction | null>(null);
  const pressTimerRef = useRef<number | null>(null);

  const activeHero = getPresetItem(heroId);

  const triggerPress = useCallback(
    (nextId: PresetId) => {
      setHeroId(nextId);
      setBurstKey((k) => k + 1);
      if (pressTimerRef.current !== null) window.clearTimeout(pressTimerRef.current);

      const reduced =
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (reduced || motionPaused) {
        setPressing(false);
        setPressKey((k) => k + 1);
        return;
      }

      setPressing(true);
      pressTimerRef.current = window.setTimeout(() => {
        setPressing(false);
        setPressKey((k) => k + 1);
      }, 360);
    },
    [motionPaused],
  );

  useEffect(() => {
    return () => {
      if (pressTimerRef.current !== null) window.clearTimeout(pressTimerRef.current);
    };
  }, []);

  // Fallback reveal observer for browsers without native CSS scroll-driven view() animations
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (window.CSS?.supports("(animation-timeline: view()) and (animation-range: entry)")) return;

    const cards = Array.from(document.querySelectorAll<HTMLElement>(".lp-reveal-card"));
    if (cards.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const target = entry.target as HTMLElement;
            target.style.opacity = "1";
            target.style.transform = "translate3d(0, 0, 0) scale(1)";
            observer.unobserve(target);
          }
        }
      },
      { threshold: 0.12 },
    );

    for (const card of cards) {
      card.style.opacity = "0";
      card.style.transform = "translate3d(0, 24px, 0) scale(0.97)";
      card.style.transition = "opacity 0.55s cubic-bezier(0.22, 1, 0.36, 1), transform 0.6s cubic-bezier(0.22, 1, 0.36, 1)";
      observer.observe(card);
    }

    return () => observer.disconnect();
  }, []);

  const handleAgentAction = useCallback((action: DispatchedAgentAction) => {
    setLastAction(action);
  }, []);

  return (
    <div className="lp-studio-grid min-h-screen text-slate-950">
      <a
        href="#main-content"
        className="visually-hidden fixed top-4 left-4 z-50 rounded-full bg-slate-950 px-5 py-2.5 text-sm font-semibold text-white shadow-lg"
      >
        {copy.skipToContent}
      </a>

      {/* Sticky Glass Header */}
      <header className="sticky top-0 z-40 border-b border-slate-200/75 bg-white/80 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-6 py-3.5">
          <a href={language === "zh" ? "/zh-Hans" : "/en"} className="flex items-center gap-2.5">
            <img src="/brand/logo.svg" alt="" width={28} height={28} className="h-7 w-7" />
            <span className="text-lg font-bold tracking-tight text-slate-950">LittlePress</span>
          </a>

          <nav aria-label={copy.nav.ariaLabel} className="hidden items-center gap-7 md:flex">
            <a href="#speed" className="text-sm font-medium text-slate-700 hover:text-slate-950">
              {copy.nav.speed}
            </a>
            <a href="#aegis" className="text-sm font-medium text-slate-700 hover:text-slate-950">
              {copy.nav.aegis}
            </a>
            <a href="#showcase" className="text-sm font-medium text-slate-700 hover:text-slate-950">
              {copy.nav.showcase}
            </a>
            <a href="#quick-start" className="text-sm font-medium text-slate-700 hover:text-slate-950">
              {copy.nav.quickStart}
            </a>
            <a href={copy.nav.docsHref} className="text-sm font-semibold text-blue-700 hover:text-blue-900">
              {copy.nav.docs}
            </a>
          </nav>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setMotionPaused((p) => !p)}
              className="hidden min-h-[38px] items-center rounded-full border border-slate-300 bg-white px-3.5 text-xs font-medium text-slate-700 hover:border-slate-500 hover:text-slate-950 sm:inline-flex"
            >
              {motionPaused ? copy.motion.play : copy.motion.pause}
            </button>
            <a
              href={copy.nav.switchLangHref}
              aria-label={copy.nav.switchLangLabel}
              title={copy.nav.switchLangLabel}
              className="lp-spring-btn inline-flex h-10 w-10 items-center justify-center rounded-full border border-slate-300 bg-white text-slate-800 hover:border-slate-500 hover:text-slate-950"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-5 w-5"
              >
                <circle cx="12" cy="12" r="10" />
                <path d="M2 12h20" />
                <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
              </svg>
            </a>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer"
              aria-label="GitHub"
              title="GitHub"
              className="lp-spring-btn inline-flex h-10 w-10 items-center justify-center rounded-full bg-slate-950 text-white hover:bg-slate-800"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 fill-current">
                <path d="M12 2C6.48 2 2 6.58 2 12.26c0 4.54 2.87 8.39 6.84 9.75.5.09.68-.22.68-.49 0-.24-.01-1.05-.01-1.9-2.78.62-3.37-1.21-3.37-1.21-.45-1.18-1.11-1.49-1.11-1.49-.91-.64.07-.63.07-.63 1 .07 1.53 1.06 1.53 1.06.89 1.57 2.34 1.12 2.91.85.09-.66.35-1.12.63-1.38-2.22-.26-4.56-1.14-4.56-5.08 0-1.12.39-2.04 1.03-2.76-.1-.26-.45-1.3.1-2.71 0 0 .84-.28 2.75 1.05A9.38 9.38 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.64 1.03 2.76 0 3.95-2.34 4.82-4.57 5.07.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.59.69.49A10.27 10.27 0 0 0 22 12.26C22 6.58 17.52 2 12 2Z" />
              </svg>
            </a>
          </div>
        </div>
      </header>

      <main id="main-content" tabIndex={-1} className="outline-none">
        {/* HERO: Full-viewport 3D Perspective Lattice + 2D Ink Particle Press + Real Live Widget */}
        <section className="relative overflow-x-clip py-16 sm:py-24 lg:py-28">
          <HeroKineticCanvas burstKey={burstKey} paused={motionPaused} />

          <div className="relative z-10 mx-auto grid max-w-7xl items-center gap-12 px-6 lg:grid-cols-12 lg:gap-10">
            {/* Left headline & actions */}
            <div className="relative lg:col-span-6">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -inset-6 -z-10 rounded-3xl bg-[radial-gradient(ellipse_at_center,rgba(246,248,252,0.82)_0%,rgba(246,248,252,0.42)_55%,transparent_100%)]"
              />
              <h1 className="text-4xl font-extrabold tracking-tight text-slate-950 sm:text-6xl lg:text-[64px] lg:leading-[1.06]">
                <span className="block">{copy.hero.titleLine1}</span>
                <span className="lp-prism-text mt-1 block">{copy.hero.titleAccent}</span>
              </h1>

              <p className="mt-6 max-w-xl text-lg leading-relaxed text-slate-600 sm:text-xl sm:leading-relaxed">
                {copy.hero.lead}
              </p>

              <div className="mt-9 flex flex-wrap items-center gap-4">
                <a
                  href={GITHUB_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="lp-spring-btn inline-flex min-h-[50px] items-center gap-2.5 rounded-full bg-slate-950 px-7 text-base font-semibold text-white shadow-[0_14px_34px_-12px_rgba(15,23,42,0.55)] hover:bg-slate-800"
                >
                  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 fill-current">
                    <path d="M12 2C6.48 2 2 6.58 2 12.26c0 4.54 2.87 8.39 6.84 9.75.5.09.68-.22.68-.49 0-.24-.01-1.05-.01-1.9-2.78.62-3.37-1.21-3.37-1.21-.45-1.18-1.11-1.49-1.11-1.49-.91-.64.07-.63.07-.63 1 .07 1.53 1.06 1.53 1.06.89 1.57 2.34 1.12 2.91.85.09-.66.35-1.12.63-1.38-2.22-.26-4.56-1.14-4.56-5.08 0-1.12.39-2.04 1.03-2.76-.1-.26-.45-1.3.1-2.71 0 0 .84-.28 2.75 1.05A9.38 9.38 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.64 1.03 2.76 0 3.95-2.34 4.82-4.57 5.07.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.59.69.49A10.27 10.27 0 0 0 22 12.26C22 6.58 17.52 2 12 2Z" />
                  </svg>
                  <span>{copy.hero.primaryCta}</span>
                </a>

                <a
                  href={copy.nav.docsHref}
                  className="lp-spring-btn inline-flex min-h-[50px] items-center gap-2 rounded-full border-2 border-slate-500 bg-white/90 px-7 text-base font-semibold text-slate-950 hover:border-slate-900 hover:bg-white"
                >
                  <span>{copy.nav.docs}</span>
                  <span aria-hidden="true">→</span>
                </a>
              </div>
            </div>

            {/* Right interactive 3D glass press stage */}
            <div className="lg:col-span-6">
              <TiltCard maxTilt={3.6} className="lp-glass-panel rounded-[28px] p-4 sm:p-6">
                {/* Scenario switcher tucked directly inside the stage */}
                <div className="flex flex-wrap items-center justify-between gap-2 pb-4">
                  <div
                    role="tablist"
                    aria-label={copy.hero.heroTabsAria}
                    className="flex flex-wrap gap-1.5"
                  >
                    {HERO_PRESET_IDS.map((id) => {
                      const item = getPresetItem(id);
                      const active = id === heroId;
                      return (
                        <button
                          key={id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => triggerPress(id)}
                          className={`min-h-[36px] rounded-full px-3 text-[13px] font-medium transition-colors ${
                            active
                              ? "bg-slate-950 text-white shadow-sm"
                              : "border border-slate-300 bg-white text-slate-800 hover:border-slate-500"
                          }`}
                        >
                          {language === "zh" ? item.shortLabel.zh : item.shortLabel.en}
                        </button>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    onClick={() => triggerPress(heroId)}
                    className="min-h-[36px] rounded-full border border-slate-300 bg-white px-3 text-[13px] font-medium text-slate-800 hover:border-blue-600 hover:text-blue-700"
                  >
                    {copy.hero.replayPress}
                  </button>
                </div>

                {/* User prompt bubble */}
                <div className="rounded-2xl bg-slate-950 px-4 py-3 text-base leading-snug text-white shadow-sm">
                  {promptFor(activeHero, language)}
                </div>

                {/* Live @littlepress/web A2uiSurface stage */}
                <div className="relative mt-4 min-h-[340px] rounded-2xl border border-slate-200/90 bg-white p-3 sm:p-4">
                  {pressing ? (
                    <div className="flex min-h-[310px] flex-col justify-center gap-4 px-3 py-6">
                      <p className="text-sm font-semibold text-blue-700">
                        {copy.hero.pressingStatus}
                      </p>
                      <pre className="overflow-hidden rounded-xl bg-slate-950 p-4 font-mono text-sm leading-relaxed text-cyan-300">
                        <code>{activeHero.rawSnippet}</code>
                      </pre>
                    </div>
                  ) : (
                    <div key={`${heroId}-${pressKey}`} className="lp-press-enter">
                      <LiveSurface
                        state={activeHero.state}
                        sourceLabel={language === "zh" ? activeHero.shortLabel.zh : activeHero.shortLabel.en}
                        onAgentAction={handleAgentAction}
                      />
                    </div>
                  )}
                </div>
              </TiltCard>
            </div>
          </div>
        </section>

        <SpeedProofSection copy={copy.speed} />

        <AegisArenaSection copy={copy.aegis} language={language} />

        <ShowcaseGallerySection
          copy={copy.gallery}
          language={language}
          onAgentAction={handleAgentAction}
        />

        <ArchitectureAndStartSection
          surfaces={copy.surfaces}
          quickStart={copy.quickStart}
          footer={copy.footer}
          docsHref={copy.nav.docsHref}
          docsLabel={copy.nav.docs}
        />
      </main>

      {/* Live Agent Action Inspector Toast */}
      {lastAction && (
        <aside
          aria-live="polite"
          className="fixed right-4 bottom-4 z-50 w-[min(92vw,390px)] rounded-2xl border border-slate-800 bg-slate-950 p-4 text-slate-100 shadow-2xl"
        >
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm font-semibold text-cyan-300">
              {copy.actionToast.title} · {lastAction.source}
            </p>
            <button
              type="button"
              onClick={() => setLastAction(null)}
              className="min-h-[32px] rounded-lg border border-slate-700 px-2.5 text-xs font-medium text-slate-200 hover:border-slate-500"
            >
              {copy.actionToast.dismiss}
            </button>
          </div>
          <pre className="mt-2.5 max-h-36 overflow-auto rounded-xl bg-slate-900 p-3 font-mono text-xs leading-relaxed text-slate-200">
            <code>
              {JSON.stringify(
                { action: lastAction.name, payload: lastAction.context },
                null,
                2,
              )}
            </code>
          </pre>
        </aside>
      )}
    </div>
  );
}
