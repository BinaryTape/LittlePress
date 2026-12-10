"use client";

import { useState } from "react";
import type { HomeCopy, HomeLanguage } from "./copy";
import { LiveSurface, type DispatchedAgentAction } from "./LiveSurface";
import { GALLERY_PRESET_IDS, getPresetItem, promptFor, type ShowcaseCategory } from "./presets";
import { TiltCard } from "./TiltCard";

interface ShowcaseGallerySectionProps {
  copy: HomeCopy["gallery"];
  language: HomeLanguage;
  onAgentAction: (action: DispatchedAgentAction) => void;
}

type FilterKey = "all" | ShowcaseCategory;

const FILTER_ORDER: readonly FilterKey[] = ["all", "analytics", "operations", "booking", "forms"];

export function ShowcaseGallerySection({ copy, language, onAgentAction }: ShowcaseGallerySectionProps) {
  const [filter, setFilter] = useState<FilterKey>("all");

  const items = GALLERY_PRESET_IDS.map((id) => getPresetItem(id)).filter(
    (item) => filter === "all" || item.category === filter,
  );

  return (
    <section id="showcase" className="relative py-24 sm:py-28">
      <div className="mx-auto max-w-7xl px-6">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
          <div className="max-w-3xl">
            <h2 className="text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl lg:text-[42px] lg:leading-[1.15]">
              {copy.heading}
            </h2>
            <p className="mt-4 text-lg leading-relaxed text-slate-600">
              {copy.lead}
            </p>
          </div>

          <div
            role="tablist"
            aria-label={copy.filtersAria}
            className="flex flex-wrap gap-2"
          >
            {FILTER_ORDER.map((key) => {
              const active = filter === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilter(key)}
                  className={`lp-spring-btn min-h-[42px] rounded-full px-4 py-2 text-sm font-medium transition-colors ${
                    active
                      ? "bg-slate-950 text-white shadow-sm"
                      : "border border-slate-300 bg-white text-slate-800 hover:border-slate-500 hover:bg-slate-50"
                  }`}
                >
                  {copy.categories[key]}
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-12 grid items-start gap-8 lg:grid-cols-2">
          {items.map((item) => {
            const label = language === "zh" ? item.shortLabel.zh : item.shortLabel.en;
            return (
              <div key={item.id} className="lp-reveal-card">
                <TiltCard
                  maxTilt={3.2}
                  className="rounded-3xl border border-slate-200/90 bg-white p-5 shadow-[0_18px_50px_-24px_rgba(15,23,42,0.16)] sm:p-6"
                >
                  <div className="mb-5 rounded-2xl bg-slate-950 px-4 py-3 text-base leading-snug text-white">
                    “{promptFor(item, language)}”
                  </div>
                  <div className="rounded-2xl border border-slate-200/80 bg-white p-3 sm:p-4">
                    <LiveSurface
                      state={item.state}
                      sourceLabel={label}
                      onAgentAction={onAgentAction}
                    />
                  </div>
                </TiltCard>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
