"use client";

import { useState } from "react";
import type { HomeCopy } from "./copy";
import { TiltCard } from "./TiltCard";

interface ArchitectureAndStartSectionProps {
  surfaces: HomeCopy["surfaces"];
  quickStart: HomeCopy["quickStart"];
  footer: HomeCopy["footer"];
  docsHref: string;
  docsLabel: string;
}

const QUICK_START_SCRIPT = `git clone https://github.com/BinaryTape/LittlePress.git
cd LittlePress
./scripts/doctor.sh
./scripts/dev.sh --no-native`;

const GITHUB_URL = "https://github.com/BinaryTape/LittlePress";
const RELEASES_URL = "https://github.com/BinaryTape/LittlePress/releases";

export function ArchitectureAndStartSection({
  surfaces,
  quickStart,
  footer,
  docsHref,
  docsLabel,
}: ArchitectureAndStartSectionProps) {
  const [copied, setCopied] = useState(false);

  const copyScript = async () => {
    try {
      await navigator.clipboard.writeText(QUICK_START_SCRIPT);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <>
      {/* Four Surfaces */}
      <section className="relative py-20 sm:py-24">
        <div className="mx-auto max-w-7xl px-6">
          <div className="max-w-3xl">
            <h2 className="text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl lg:text-[42px] lg:leading-[1.15]">
              {surfaces.heading}
            </h2>
            <p className="mt-4 text-lg leading-relaxed text-slate-600">
              {surfaces.lead}
            </p>
          </div>

          <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {surfaces.items.map((item, idx) => {
              const accents = [
                "from-blue-600 to-cyan-500",
                "from-violet-600 to-blue-600",
                "from-pink-600 to-violet-600",
                "from-cyan-600 to-teal-500",
              ];
              return (
                <div key={item.id} className="lp-reveal-card">
                  <TiltCard
                    maxTilt={4}
                    className="flex h-full flex-col rounded-2xl border border-slate-200/90 bg-white p-6 shadow-[0_14px_36px_-22px_rgba(15,23,42,0.16)]"
                  >
                    <div
                      aria-hidden="true"
                      className={`h-1.5 w-12 rounded-full bg-gradient-to-r ${accents[idx % accents.length]}`}
                    />
                    <h3 className="mt-5 text-xl font-bold text-slate-950">
                      {item.name}
                    </h3>
                    <p className="mt-2.5 text-base leading-relaxed text-slate-600">
                      {item.summary}
                    </p>
                  </TiltCard>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Quick Start & Integrations */}
      <section id="quick-start" className="relative py-20 sm:py-28">
        <div className="mx-auto max-w-7xl px-6">
          <div className="overflow-hidden rounded-[32px] border border-slate-200/90 bg-white p-6 shadow-[0_24px_70px_-28px_rgba(15,23,42,0.2)] sm:p-10 lg:p-12">
            <div className="grid items-center gap-10 lg:grid-cols-12">
              <div className="lg:col-span-6">
                <h2 className="text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl">
                  {quickStart.heading}
                </h2>
                <p className="mt-4 text-lg leading-relaxed text-slate-600">
                  {quickStart.lead}
                </p>
                <p className="mt-4 text-sm leading-relaxed text-slate-600">
                  {quickStart.note}
                </p>
              </div>

              <div className="lg:col-span-6">
                <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-950 text-slate-100 shadow-lg">
                  <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
                    <div aria-hidden="true" className="flex gap-2">
                      <span className="h-2.5 w-2.5 rounded-full bg-slate-700" />
                      <span className="h-2.5 w-2.5 rounded-full bg-slate-700" />
                      <span className="h-2.5 w-2.5 rounded-full bg-slate-700" />
                    </div>
                    <button
                      type="button"
                      onClick={copyScript}
                      className="min-h-[36px] rounded-lg border border-slate-700 bg-slate-900 px-3.5 text-sm font-medium text-slate-100 hover:border-slate-500 hover:bg-slate-800"
                    >
                      {copied ? quickStart.copiedBtn : quickStart.copyBtn}
                    </button>
                  </div>
                  <pre className="overflow-x-auto p-5 font-mono text-sm leading-7 text-cyan-200 sm:text-[15px]">
                    <code>{QUICK_START_SCRIPT}</code>
                  </pre>
                </div>
              </div>
            </div>

            <div className="mt-12 border-t border-slate-200 pt-10">
              <h3 className="text-xl font-bold text-slate-950">
                {quickStart.integrationsHeading}
              </h3>
              <div className="mt-6 grid gap-5 md:grid-cols-2">
                {quickStart.integrations.map((card) => (
                  <a
                    key={card.name}
                    href={card.href}
                    target="_blank"
                    rel="noreferrer"
                    className="lp-spring-btn group flex flex-col justify-between rounded-2xl border border-slate-200 bg-slate-50/70 p-6 transition-colors hover:border-blue-500/60 hover:bg-white"
                  >
                    <div>
                      <h4 className="text-lg font-semibold text-slate-950 group-hover:text-blue-700">
                        {card.name}
                      </h4>
                      <p className="mt-2 text-base leading-relaxed text-slate-600">
                        {card.summary}
                      </p>
                    </div>
                    <span className="mt-5 inline-flex items-center gap-1.5 text-sm font-semibold text-blue-700">
                      {card.cta}
                      <span aria-hidden="true">→</span>
                    </span>
                  </a>
                ))}
              </div>

              <div className="mt-8 flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-slate-50 px-5 py-4 text-base text-slate-700">
                <p>{quickStart.sdkLine}</p>
                <a
                  href={RELEASES_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="font-semibold text-blue-700 underline-offset-4 hover:underline"
                >
                  {quickStart.releasesLinkText} →
                </a>
              </div>
            </div>
          </div>
        </div>
      </section>

      <footer className="border-t border-slate-200/80 bg-white/70 py-10">
        <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-4 px-6 sm:flex-row sm:items-center">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-600">
            <span className="font-semibold text-slate-950">BinaryTape</span>
            <span>{footer.license}</span>
          </div>
          <div className="flex items-center gap-6 text-sm font-medium text-slate-700">
            <a href={docsHref} className="hover:text-slate-950">
              {docsLabel}
            </a>
            <a href={GITHUB_URL} target="_blank" rel="noreferrer" className="hover:text-slate-950">
              {footer.github}
            </a>
            <a href={RELEASES_URL} target="_blank" rel="noreferrer" className="hover:text-slate-950">
              {footer.releases}
            </a>
          </div>
        </div>
      </footer>
    </>
  );
}
