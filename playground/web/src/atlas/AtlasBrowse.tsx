import { availability, browseTitle, groupRecords, navigationLabel, recordsForFilters } from "@littlepress/atlas-lab/browse-navigation";
import { translate, type Language } from "@littlepress/atlas-lab/locale";
import type { Bootstrap, ComponentRecord, Navigation } from "@littlepress/atlas-lab/types";
import type { GroupMode } from "@littlepress/atlas-lab/browse-navigation";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import type { AtlasPreferences } from "./atlasPreferences";
import { CardPreview } from "./DemoPreview";

const PLATFORMS = [["web", "Web"], ["compose", "Compose"], ["swiftui", "SwiftUI"]] as const;

/** Text an author wrote in Chinese, with an optional English sibling (`descEn`, `titleEn`…). */
export function localizedField(record: Record<string, unknown>, key: string, language: Language): string {
  const english = record[`${key}En`];
  const chinese = record[key];
  return String((language === "en" && typeof english === "string" && english) || (typeof chinese === "string" ? chinese : ""));
}

function Tag({ label, missing, missingLabel }: { label: string; missing: boolean; missingLabel: string }) {
  return (
    <li className={cn(
      "rounded-full border border-border bg-paper px-2 py-1 font-mono text-[10px] leading-none font-semibold tracking-[0.05em] text-ink",
      missing && "border-dashed border-ink-muted text-ink-label line-through",
    )}>
      {missing ? <><span>{label}</span><span className="sr-only">{missingLabel}</span></> : label}
    </li>
  );
}

/**
 * Two tag lists: which renderers draw the component (from its `platforms`) and which
 * businesses can generate it (from navigation.json). One that is missing stays listed, dashed
 * and struck through, and a screen reader hears "not implemented" or "not available", so the
 * difference is not colour alone.
 */
export function ComponentTags({ record, navigation, language, className }: { record: ComponentRecord; navigation: Navigation; language: Language; className?: string }) {
  const t = (key: string) => translate(language, key);
  const listed = new Set(record.platforms ?? []);
  const usage = availability(record, navigation);
  return (
    <div className={cn("flex flex-wrap gap-x-3.5 gap-y-1.5", className)}>
      <ul className="platforms flex flex-wrap gap-1.5" aria-label={t("platforms")}>
        {PLATFORMS.map(([key, label]) => <Tag key={key} label={label} missing={!listed.has(key)} missingLabel={t("platformMissing")} />)}
      </ul>
      {usage.length ? (
        <ul className="platforms usage flex flex-wrap gap-1.5" aria-label={t("usageTags")}>
          {usage.map(({ destination, available }) => (
            <Tag key={destination.id} label={navigationLabel(destination.label, language)} missing={!available} missingLabel={t("usageMissing")} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * The one note a component carries: "Deprecated" when nothing new should use it, otherwise
 * "Not used by generation" when generation never produces it.
 */
export function componentNote(record: ComponentRecord, language: Language): string | null {
  if (record.deprecated) return translate(language, "deprecatedComponent");
  return record.used === false ? translate(language, "unusedComponent") : null;
}

export function UnusedNote({ record, language, className }: { record: ComponentRecord; language: Language; className?: string }) {
  const note = componentNote(record, language);
  if (!note) return null;
  return (
    <p className={cn("unused-note w-fit rounded-full border border-dashed border-ink-muted px-2 py-1 text-[11px] leading-none font-medium text-ink-label", className)}>
      {note}
    </p>
  );
}

/** The components the filters leave, split by the chosen grouping, narrowed by the search box. */
export function visibleGroups(records: readonly ComponentRecord[], bootstrap: Bootstrap, filterIds: readonly string[], group: GroupMode, query: string, language: Language) {
  const needle = query.trim().toLowerCase();
  const matches = (record: ComponentRecord) => !needle
    || `${record.id} ${record.name} ${record.cn ?? ""}`.toLowerCase().includes(needle)
    || componentLabel(record, language).toLowerCase().includes(needle);
  return groupRecords(recordsForFilters(records, bootstrap.navigation, filterIds), group, {
    componentTypes: bootstrap.navigation.componentTypes, clusters: bootstrap.clusters,
  }).map((entry) => ({ ...entry, records: entry.records.filter(matches) })).filter((entry) => entry.records.length);
}

export function componentLabel(record: ComponentRecord, language: Language) {
  return `${record.id} ${record.name}${language === "zh" && record.cn ? ` · ${record.cn}` : ""}`;
}

/** The component list: a title for the filters, the count, and one card per component in groups. */
export function AtlasBrowse({ bootstrap, components, filterIds, preferences, sheets, language, query, onClearFilters }: {
  bootstrap: Bootstrap;
  components: ComponentRecord[];
  filterIds: string[];
  preferences: AtlasPreferences;
  sheets: readonly CSSStyleSheet[] | null;
  language: Language;
  query: string;
  onClearFilters: () => void;
}) {
  const t = (key: string) => translate(language, key);
  // The count is what the filters leave; the search box only hides cards while it has text.
  const count = visibleGroups(components, bootstrap, filterIds, preferences.group, "", language)
    .reduce((total, group) => total + group.records.length, 0);
  const groups = visibleGroups(components, bootstrap, filterIds, preferences.group, query, language);
  return (
    <div className="mx-auto w-full max-w-[1320px] px-3 pt-7 pb-[120px] narrow:pt-3">
      <header className="border-b border-border px-1 py-4 narrow:py-2">
        <h1 tabIndex={-1} className="text-[32px] leading-[1.15] font-[580] outline-none max-[520px]:text-[28px]">{browseTitle(bootstrap.navigation, filterIds, language)}</h1>
      </header>
      <section className="browser-content mt-4 min-w-0 narrow:mt-3" aria-labelledby="browser-content-title">
        <div className="browser-content-head mx-1 mb-4 flex items-baseline justify-between gap-4 narrow:mb-2">
          <h2 id="browser-content-title" className="text-[23px] leading-[1.25] font-semibold">{t("components")}</h2>
          <span className="font-mono text-[11px] font-semibold text-ink-muted">{count}</span>
        </div>
        {groups.length ? groups.map((group, index) => (
          <section key={group.key} className="browser-component-group scroll-mt-6 [&+&]:mt-[42px]" aria-labelledby={`browser-component-group-${index}`}>
            <h2 id={`browser-component-group-${index}`} className="text-[22px] leading-[1.35] font-semibold">{navigationLabel(group.label, language)}</h2>
            <div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))] gap-4 narrow:mt-3">
              {group.records.map((record) => (
                <article key={record.id} className="widget-primitive-card relative min-w-0 rounded-[10px] border border-border bg-paper hover:border-ink-label focus-within:outline-2 focus-within:outline-offset-[3px] focus-within:outline-ink">
                  <div className="widget-primitive-preview h-[180px] overflow-hidden rounded-t-[10px] border-b border-border">
                    {sheets ? <CardPreview record={record} sheets={sheets} preferences={preferences} /> : null}
                  </div>
                  <a className="widget-primitive-link flex min-h-[60px] flex-col justify-center gap-1 px-5 py-3 text-ink [overflow-wrap:anywhere] after:absolute after:inset-0 after:rounded-[10px] after:content-[''] focus-visible:outline-none" href={`#/c/${record.id}`}>
                    <span className="text-[15px] font-semibold">{language === "zh" && record.cn ? record.cn : record.name}</span>
                    {language === "zh" && record.cn ? <small className="text-xs text-ink-label">{record.name}</small> : null}
                  </a>
                  <ComponentTags record={record} navigation={bootstrap.navigation} language={language} className="-mt-1 px-5 pb-3" />
                  <UnusedNote record={record} language={language} className="mx-5 -mt-1.5 mb-3" />
                </article>
              ))}
            </div>
          </section>
        )) : count ? (
          <p className="px-1 text-sm text-ink-label" role="status">{t("noMatches")}</p>
        ) : (
          <div className="rounded-[10px] border border-dashed border-border p-[34px] text-ink-label" role="status">
            <p>{t("noFilterMatches")}</p>
            {filterIds.length ? <Button variant="outline" className="mt-3 min-h-9 narrow:min-h-11" onClick={onClearFilters}>{t("clearFilters")}</Button> : null}
          </div>
        )}
      </section>
    </div>
  );
}
