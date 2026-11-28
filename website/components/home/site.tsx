"use client";

import { useEffect, useState } from "react";
import type { HomeCopy } from "./copy";
import { LanguageMenu } from "./language-menu";
import { publicEnv } from "../../lib/env";

/*
 * The home page's frame: the top bar, the footer and the primary link. Kept apart from the
 * page's scenes.
 */

export function Arrow() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3 8h9.5M8.5 4l4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Nav({ copy, lang }: { copy: HomeCopy; lang: string }) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const update = () => setScrolled(window.scrollY > 8);
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);
  return (
    <header
      className={`sticky top-0 z-30 transition-[background-color,box-shadow] duration-300 ${scrolled ? "bg-[var(--page)] shadow-[0_1px_0_var(--rule)]" : ""}`}
    >
      <nav className="mx-auto flex h-16 max-w-[1240px] items-center gap-3 px-6 max-md:px-4 max-sm:gap-2 max-sm:px-3">
        <a href={`/${lang}`} aria-label="LittlePress" className="shrink-0">
          <img src="/brand/logo-lockup.svg" alt="LittlePress" width={116} height={28} className="h-6 w-auto max-sm:h-5" />
        </a>
        <div className="flex min-w-0 flex-1 items-center justify-between gap-3 pl-8 text-[14px] max-md:pl-3 max-md:text-[13px] max-sm:gap-2 max-sm:pl-0">
          <div className="flex items-center gap-7 max-md:gap-4 max-sm:gap-2">
            <a href={docsHref(lang)} className="text-[var(--ink-soft)] transition-colors hover:text-[var(--ink)]">{copy.docs}</a>
            <a href={playgroundHref(lang)} className="text-[var(--ink-soft)] transition-colors hover:text-[var(--ink)]">{copy.playground}</a>
          </div>
          <div className="flex shrink-0 items-center">
            <LanguageMenu lang={lang} label={copy.language} />
          </div>
        </div>
      </nav>
    </header>
  );
}

// The docs are in the LittlePress app (playground/web, /docs), which opens them in the language a
// link names. PUBLIC_LITTLEPRESS_APP_URL is the app's address, written into the page at build
// time; left unset, the app is taken to be on this site's own domain.
const appUrl = (publicEnv.PUBLIC_LITTLEPRESS_APP_URL ?? "").replace(/\/$/, "");
export const docsHref = (lang: string) => `${appUrl}/docs?lang=${lang}`;
export const playgroundHref = (lang: string) => `${appUrl}/playground?lang=${lang}`;

export function PrimaryLink({ href, children }: { href: string; children: string }) {
  return (
    <a
      href={href}
      className="group inline-flex h-11 items-center gap-2 rounded-full bg-[var(--ink)] pr-5 pl-6 text-[15px] text-white transition-transform duration-300 hover:-translate-y-px"
    >
      {children}
      <span className="transition-transform duration-300 group-hover:translate-x-0.5"><Arrow /></span>
    </a>
  );
}

export function Footer({ copy, lang }: { copy: HomeCopy; lang: string }) {
  return (
    <footer className="mx-auto flex w-full max-w-[1240px] items-center justify-between gap-6 px-6 py-8 text-[13px] text-[var(--ink-muted)] max-md:flex-col max-md:items-start max-md:px-4">
      <img src="/brand/logo-lockup.svg" alt="LittlePress" width={100} height={24} className="h-5 w-auto opacity-80" />
      <div className="flex items-center gap-6">
        <a href={docsHref(lang)} className="transition-colors hover:text-[var(--ink)]">{copy.docs}</a>
        <a href={playgroundHref(lang)} className="transition-colors hover:text-[var(--ink)]">{copy.playground}</a>
        <span>{copy.footer.copyright}</span>
      </div>
    </footer>
  );
}
