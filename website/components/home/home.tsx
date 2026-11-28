"use client";

import { useCallback, useEffect, useRef } from "react";
import { CompareScene } from "./compare";
import { type HomeCopy, homeCopy } from "./copy";
import { DotField } from "./dot-field";
import { AegisScene } from "./aegis";
import { ByocScene } from "./byoc";
import styles from "./home.module.css";
import { glide, useInView } from "./motion";
import { ProofScene } from "./proof";
import { ReportScene } from "./report";
import { SdkScene } from "./sdk";
import { Arrow, docsHref, Footer, Nav, PrimaryLink } from "./site";

/*
 * The home page: the headline on the left with a field of dots that keeps typesetting itself
 * running off the right edge, then the demonstrations, then a closing line resting on a horizon
 * that spans the page. No labels, badges or captions: the pages themselves show what LittlePress
 * does.
 */

/** Crop marks at the corners of the type area, as on a printer's sheet. */
function Crops() {
  return (
    <div className="pointer-events-none absolute inset-0 hidden lg:block" aria-hidden="true">
      <div className="relative mx-auto h-full max-w-[1240px]">
        <div className={styles.crops}><span /><span /><span /><span /></div>
      </div>
    </div>
  );
}

/**
 * Behind the headline: the page's own 12 columns and a baseline every 40 px, with crop marks at the
 * corners of the type area. Around the pointer the grid comes up a little (chosen
 * 2026-10-21).
 */
function HeroGrid() {
  return (
    <>
      <div className={styles.columns} aria-hidden="true">
        <div className={styles.columnsTrack}>{Array.from({ length: 12 }, (_, i) => <span key={i} />)}</div>
        <div className={styles.baselines} />
      </div>
      <div className={styles.spot} aria-hidden="true" />
      <Crops />
    </>
  );
}

function Hero({ copy, lang }: { copy: HomeCopy; lang: string }) {
  const section = useRef<HTMLElement>(null);
  const onPointerMove = (event: React.PointerEvent<HTMLElement>) => {
    const element = section.current;
    if (!element || event.pointerType !== "mouse") return;
    const box = element.getBoundingClientRect();
    element.style.setProperty("--mx", `${event.clientX - box.left}px`);
    element.style.setProperty("--my", `${event.clientY - box.top}px`);
    element.style.setProperty("--spot", "1");
  };
  const onPointerLeave = () => section.current?.style.setProperty("--spot", "0");
  return (
    <section ref={section} onPointerMove={onPointerMove} onPointerLeave={onPointerLeave} className="relative overflow-hidden lg:min-h-[calc(100svh-64px)]">
      <HeroGrid />
      <div className="relative mx-auto flex max-w-[1240px] flex-col justify-center px-6 lg:min-h-[calc(100svh-64px)] lg:pb-[6vh] max-lg:pt-14 max-lg:pb-6 max-md:px-4">
        <div className="relative z-10 max-w-[500px] max-md:max-w-none">
          <h1 className={`${styles.heading} text-[clamp(44px,5.4vw,80px)] leading-[1.06] font-medium tracking-[-0.035em] max-md:text-[42px]`}>
            {copy.hero.lines.map((line, i) => (
              <span key={line} className={styles.line}>
                <span className={styles.lineInner} style={{ animationDelay: `${0.08 + i * 0.09}s` }}>{line}</span>
              </span>
            ))}
          </h1>
          <p className={`${styles.fadeUp} mt-7 max-w-[30rem] text-[16.5px] leading-[1.8] text-[var(--ink-mid)] max-md:text-[15px]`} style={{ animationDelay: "0.35s" }}>
            {copy.hero.lead}
          </p>
          <div className={`${styles.fadeUp} mt-9 flex flex-wrap items-center gap-2`} style={{ animationDelay: "0.45s" }}>
            <PrimaryLink href={docsHref(lang)}>{copy.readDocs}</PrimaryLink>
          </div>
        </div>
        {/* One field for every width. Beside the text from 1024 px, inside the page's column so its
            right edge lines up with the nav's and it stays level with the text; below the text on
            narrower windows, where beside it would run over the text. It sits on its own sheet of
            paper so the grid behind does not run through the dots. */}
        <div
          className={`${styles.fadeIn} ${styles.fieldPanel} lg:absolute lg:top-0 lg:right-6 lg:bottom-[6vh] lg:my-auto lg:h-[min(46vh,360px)] lg:w-[min(54%,640px)] max-lg:relative max-lg:mt-8 max-lg:h-[320px] max-lg:w-full max-lg:max-w-[640px] max-md:mt-6 max-md:h-[280px]`}
          style={{ animationDelay: "0.3s" }}
        >
          <DotField className={`${styles.field} h-full w-full`} />
        </div>
      </div>
    </section>
  );
}

/** The large version of the primary action, for the foot of the page. */
function LargeLink({ href, children }: { href: string; children: string }) {
  return (
    <a
      href={href}
      className="group inline-flex h-16 items-center gap-3 rounded-full bg-[var(--ink)] pr-8 pl-10 text-[19px] font-medium text-white shadow-[0_18px_40px_-18px_rgb(27_26_23/0.55)] transition-transform duration-300 hover:-translate-y-0.5 max-md:h-14 max-md:pr-6 max-md:pl-8 max-md:text-[17px]"
    >
      {children}
      <span className="transition-transform duration-300 group-hover:translate-x-1"><Arrow /></span>
    </a>
  );
}

function Closing({ copy, lang }: { copy: HomeCopy; lang: string }) {
  const ref = useRef<HTMLElement>(null);
  const shown = useInView(ref, "0px 0px -15% 0px", true);
  const reveal = `${styles.reveal} ${shown ? styles.revealIn : ""}`;
  return (
    <section ref={ref} className="pt-[clamp(120px,24vh,240px)]">
      <div className="mx-auto grid max-w-[1240px] grid-cols-12 items-end gap-x-6 gap-y-12 px-6 pb-14 max-md:grid-cols-1 max-md:px-4">
        <div className="col-span-6 max-md:col-span-1">
          <h2 className={`${styles.heading} ${reveal} ${lang.startsWith("zh") ? "text-[clamp(28px,3.6vw,50px)]" : "text-[clamp(32px,4.2vw,58px)]"} leading-[1.1] font-medium tracking-[-0.03em] text-balance whitespace-pre-line`}>{copy.closing.title}</h2>
          <div className={`${reveal} mt-10 flex flex-wrap items-center gap-3`} style={{ transitionDelay: "200ms" }}>
            <LargeLink href={docsHref(lang)}>{copy.readDocs}</LargeLink>
          </div>
        </div>
      </div>
      <div className={`${styles.horizon} ${shown ? styles.horizonIn : ""}`} aria-hidden="true" />
      <Footer copy={copy} lang={lang} />
    </section>
  );
}

export function Home({ lang }: { lang: string }) {
  const { language, copy } = homeCopy(lang);
  const report = useRef<HTMLElement>(null);
  const stopGlide = useRef<() => void>(() => {});
  useEffect(() => () => stopGlide.current(), []);
  // The widget's action brings the report up, then keeps going at a reading pace while it is written.
  const writeReport = useCallback(() => {
    const element = report.current;
    if (!element) return;
    const top = () => element.getBoundingClientRect().top + window.scrollY;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    stopGlide.current();
    stopGlide.current = glide([
      { to: () => top() - 16, duration: reduced ? 1 : 1200 },
      // It stops a little past the report, so its last lines finish writing.
      { to: () => top() + element.offsetHeight - window.innerHeight + 140, duration: reduced ? 1 : Math.min(11000, Math.max(4500, element.offsetHeight * 3.2)) },
    ]);
  }, []);
  return (
    <div className={`${styles.page} min-h-screen w-full overflow-x-clip`} lang={lang}>
      <Nav copy={copy} lang={lang} />
      <main>
        <Hero copy={copy} lang={lang} />
        <CompareScene copy={copy.compare} onWrite={writeReport} />
        <ReportScene copy={copy.report} money={copy.money} count={copy.count} sectionRef={report} />
        <ProofScene copy={copy.figures} count={copy.count} />
        <AegisScene copy={copy.aegis} />
        <ByocScene copy={copy.byoc} />
        <SdkScene copy={copy} lang={lang} />
      </main>
      <Closing copy={copy} lang={lang} />
    </div>
  );
}
