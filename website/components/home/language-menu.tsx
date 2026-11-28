"use client";

import { useEffect, useId, useRef, useState } from "react";
import { languageNames } from "@/lib/languages";
import { usePagePath } from "@/lib/pagePath";

/** The same page in another language: every path starts with its language. */
function inLanguage(pathname: string, lang: string): string {
  const rest = pathname.split("/").slice(2).join("/");
  return rest ? `/${lang}/${rest}` : `/${lang}`;
}

/*
 * The language menu in the top bar: an icon button that opens a list of the site's languages, each
 * linking to the page being read in that language. A click outside it, Escape, or moving focus
 * out of it with Tab closes it.
 */
export function LanguageMenu({ lang, label }: { lang: string; label: string }) {
  const pathname = usePagePath();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useId();

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div
      ref={root}
      className="relative"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={list}
        onClick={() => setOpen((value) => !value)}
        className={`inline-flex size-11 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-[var(--tint)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)] ${open ? "bg-[var(--tint)] text-[var(--ink)]" : "text-[var(--ink-soft)]"}`}
      >
        {/* Lucide's "languages" icon, the one the app's rail uses for its language menu. */}
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m5 8 6 6" />
          <path d="m4 14 6-6 2-3" />
          <path d="M2 5h12" />
          <path d="M7 2h1" />
          <path d="m22 22-5-10-5 10" />
          <path d="M14 18h6" />
        </svg>
      </button>
      <ul
        id={list}
        hidden={!open}
        className="absolute top-[calc(100%+8px)] right-0 z-40 min-w-[168px] rounded-xl border border-[var(--rule)] bg-[var(--paper)] p-1.5 shadow-[0_18px_40px_-20px_rgb(27_26_23/0.35)]"
      >
        {Object.entries(languageNames).map(([code, name]) => (
          <li key={code}>
            <a
              href={inLanguage(pathname, code)}
              lang={code}
              aria-current={code === lang ? "page" : undefined}
              className={`flex items-center justify-between gap-6 rounded-lg px-3 py-2 text-[14px] transition-colors hover:bg-[var(--tint)] hover:text-[var(--ink)] ${code === lang ? "font-medium text-[var(--ink)]" : "text-[var(--ink-soft)]"}`}
            >
              {name}
              {code === lang ? (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M20 6 9 17l-5-5" />
                </svg>
              ) : null}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
