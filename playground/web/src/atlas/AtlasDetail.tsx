import { authoredLimits, ENUM_INLINE_LIMIT, numericLimits, propRows, propsSchemaOf, usageSource, type PropRow } from "@littlepress/atlas-lab/component-docs";
import { dataShapeRows, isNumericLimit, type ShapeDescriptor, type ShapeValue } from "@littlepress/atlas-lab/data-shapes";
import { translate, type Language } from "@littlepress/atlas-lab/locale";
import type { Bootstrap, ComponentRecord } from "@littlepress/atlas-lab/types";
import { ArrowLeft, ArrowRight, Check, Copy } from "lucide-react";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import type { AtlasPreferences } from "./atlasPreferences";
import { ComponentTags, localizedField, UnusedNote } from "./AtlasBrowse";
import { DevicePreview } from "./DemoPreview";

type T = (key: string, values?: Record<string, unknown>) => string;

const wireName = (record: ComponentRecord) => `${record.family || record.name}_${record.family ? record.name : "Default"}`;

/** Author text may mark code with backticks; it is shown as code, everything else as text. */
function InlineCode({ text }: { text: string }) {
  return <>{text.split(/`([^`]+)`/g).map((part, index) => index % 2 ? <code key={index} className="font-mono text-[12.5px] font-semibold text-ink">{part}</code> : <Fragment key={index}>{part}</Fragment>)}</>;
}

/** One data-format or limit descriptor in words; nested descriptors and value lists resolve too. */
function ShapeLabel({ item, t }: { item: ShapeDescriptor; t: T }) {
  const parts: ReactNode[] = [];
  const values: Record<string, string> = {};
  // Placeholders get unique markers, so a value can be drawn as code or as a nested label.
  const rendered: Record<string, ReactNode> = {};
  const separator = t("dataSeparator");
  for (const [name, value] of Object.entries(item.values ?? {})) {
    const marker = `\u0000${name}\u0000`;
    values[name] = marker;
    rendered[marker] = renderValue(value, t, separator);
  }
  const text = t(item.key, values);
  for (const piece of text.split(/(\u0000\w+\u0000)/g)) parts.push(rendered[piece] ?? piece);
  return <>{parts.map((part, index) => <Fragment key={index}>{part}</Fragment>)}</>;
}

function renderValue(value: ShapeValue, t: T, separator: string): ReactNode {
  if (Array.isArray(value)) {
    return value.map((entry, index) => (
      <Fragment key={index}>
        {index ? separator : null}
        {entry && typeof entry === "object" ? <ShapeLabel item={entry} t={t} /> : <code className="font-mono text-xs text-ink-label">{String(entry)}</code>}
      </Fragment>
    ));
  }
  if (value && typeof value === "object") return <ShapeLabel item={value} t={t} />;
  return String(value);
}

/** A titled box on the detail page and in the design tokens sheet. With an `id` it is a section named by its title. */
export function Panel({ id, title, className, children }: { id?: string; title: string; className?: string; children: ReactNode }) {
  return (
    <section className={cn("d-panel rounded-lg border border-border bg-paper p-5", className)} aria-labelledby={id}>
      <h3 id={id} className="mb-3 font-mono text-[11.5px] leading-none font-bold tracking-[0.13em] text-ink-muted uppercase">{title}</h3>
      {children}
    </section>
  );
}

/** One line of a limits or fallback list. */
const listLine = "text-sm leading-[1.7] text-ink-label [overflow-wrap:anywhere]";

const pending = (t: T) => <p className="text-sm text-ink-muted">{t("docsPending")}</p>;

/** The authored usage example as a copyable code block. */
function UsagePanel({ record, t }: { record: ComponentRecord; t: T }) {
  const source = usageSource(record);
  const code = useRef<HTMLElement>(null);
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (copied === "idle") return;
    const timer = window.setTimeout(() => setCopied("idle"), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = () => {
    const selectCode = () => {
      const range = document.createRange();
      if (code.current) range.selectNodeContents(code.current);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    };
    // The async clipboard can be denied; the older selection copy may still work, and a
    // selected block is the last resort.
    const legacyCopy = () => {
      selectCode();
      let done = false;
      try { done = document.execCommand("copy"); } catch { done = false; }
      if (done) window.getSelection()?.removeAllRanges();
      setCopied(done ? "copied" : "failed");
    };
    if (!navigator.clipboard) { legacyCopy(); return; }
    navigator.clipboard.writeText(source).then(() => setCopied("copied"), legacyCopy);
  };
  const label = copied === "copied" ? t("copiedCode") : copied === "failed" ? t("copyFailed") : t("copyCode");
  return (
    <Panel title={t("usageTitle")}>
      {!source ? pending(t) : (
        <div className="code-block relative min-w-0 rounded-lg border border-border bg-surface-sunken">
          <Button variant="outline" size="sm" className="absolute top-2 right-2 bg-paper narrow:min-h-11" onClick={copy}>
            {copied === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}<span>{label}</span>
          </Button>
          <span className="sr-only" role="status">{copied === "idle" ? "" : label}</span>
          <pre tabIndex={0} role="region" aria-label={t("usageTitle")} className="m-0 overflow-x-auto py-3.5 pr-[88px] pl-4 font-mono text-[13px] leading-[1.6] text-ink [tab-size:2] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink narrow:pt-[60px] @max-[560px]:pr-4"><code ref={code}>{source}</code></pre>
        </div>
      )}
    </Panel>
  );
}

function PropChips({ row, t }: { row: PropRow; t: T }) {
  const chip = "rounded-[5px] border border-border bg-surface-sunken px-1.5 py-px font-mono text-xs text-ink-label [overflow-wrap:anywhere]";
  if (!row.types.length && !row.values.length) return null;
  return (
    <div className="mt-[7px] flex flex-wrap gap-[5px]">
      {row.types.map((type) => <code key={type} className={chip}>{type}</code>)}
      {row.values.length > ENUM_INLINE_LIMIT ? (
        <details className="w-full">
          <summary className="cursor-pointer text-[12.5px] font-semibold text-ink-label narrow:flex narrow:min-h-11 narrow:items-center">{t("propValueCount", { count: row.values.length })}</summary>
          <p className="mt-1.5 max-h-40 overflow-auto font-mono text-xs leading-[1.6] text-ink-label">{row.values.map(String).join(", ")}</p>
        </details>
      ) : row.values.map((value, index) => <code key={index} className={chip}>{JSON.stringify(value)}</code>)}
    </div>
  );
}

/** Name, description and default per property; the owning schema decides which exist and what they accept. */
function PropsPanel({ record, t, language }: { record: ComponentRecord; t: T; language: Language }) {
  const schema = propsSchemaOf(record);
  const rows = propRows(record);
  if (!schema || !rows.length) return <Panel title={t("propsTitle")} className="d-props">{pending(t)}</Panel>;
  return (
    <Panel title={t("propsTitle")} className="d-props">
      {record.docs ? null : <div className="mb-3">{pending(t)}</div>}
      <table className="props-table w-full table-fixed border-collapse text-sm @max-[560px]:block">
        <thead className="@max-[560px]:sr-only">
          <tr>
            {[t("propName"), t("propDescription"), t("propDefault")].map((heading, index) => (
              <th key={heading} scope="col" className={`pr-3 pb-3 text-left align-top text-[12.5px] font-semibold text-ink-muted ${index === 0 ? "w-[28%]" : index === 2 ? "w-[18%] pr-0" : ""}`}>{heading}</th>
            ))}
          </tr>
        </thead>
        <tbody className="@max-[560px]:block">
          {rows.map((row) => (
            <tr key={row.name} className="@max-[560px]:block @max-[560px]:border-t @max-[560px]:border-border @max-[560px]:py-3 @max-[560px]:first:border-t-0 @max-[560px]:first:pt-0">
              <th scope="row" className="border-t border-border py-3 pr-3 text-left align-top font-normal [overflow-wrap:anywhere] @max-[560px]:block @max-[560px]:border-0 @max-[560px]:p-0">
                <code className="font-mono text-sm font-semibold text-ink">{row.name}</code>
                {row.required ? <span className="ml-[3px] font-mono text-sm font-bold text-error" title={t("propRequired")}><span aria-hidden="true">*</span><span className="sr-only">{t("propRequired")}</span></span> : null}
              </th>
              <td className="border-t border-border py-3 pr-3 align-top text-ink-label [overflow-wrap:anywhere] @max-[560px]:mt-1.5 @max-[560px]:block @max-[560px]:border-0 @max-[560px]:p-0">
                {row.description ? <p className="leading-[1.6]"><InlineCode text={language === "en" ? row.description.en : row.description.zh} /></p> : null}
                <PropChips row={row} t={t} />
              </td>
              <td className="border-t border-border py-3 align-top @max-[560px]:mt-2 @max-[560px]:flex @max-[560px]:items-baseline @max-[560px]:gap-1.5 @max-[560px]:border-0 @max-[560px]:p-0" data-label={t("propDefault")}>
                <span className="hidden text-[11.5px] font-semibold text-ink-muted @max-[560px]:inline" aria-hidden="true">{t("propDefault")}</span>
                {row.hasDefault
                  ? <code className="font-mono text-[12.5px] text-ink [overflow-wrap:anywhere]">{JSON.stringify(row.default)}</code>
                  : <span className="text-ink-muted" title={t("propNoDefault")}><span aria-hidden="true">—</span><span className="sr-only">{t("propNoDefault")}</span></span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}

function DataShapePanel({ record, t }: { record: ComponentRecord; t: T }) {
  const rows = dataShapeRows(record.contract);
  if (!rows.length) return null;
  return (
    <Panel title={t("dataFormat")}>
      <p className="mb-4 text-sm text-ink-label">{t("dataFormatHint")}</p>
      <ul className="grid gap-3">
        {rows.map((row) => {
          // Counts and ranges are listed under Limits, next to the authored ones.
          const limits = row.limits.filter((limit) => !isNumericLimit(limit));
          return (
            <li key={row.path} className={`min-w-0 ${row.level ? "border-l border-border pl-3" : ""}`} data-level={row.level} style={{ marginLeft: row.level * 14 }}>
              <div className="flex flex-wrap items-baseline gap-2">
                <code className="font-mono text-sm font-semibold text-ink [overflow-wrap:anywhere]">{row.name}</code>
                <span className={`rounded-full border px-[7px] py-1 font-mono text-[10.5px] leading-none font-semibold tracking-[0.08em] uppercase ${row.required ? "border-transparent bg-muted text-ink-soft" : "border-border text-ink-muted"}`}>{row.required ? t("dataRequired") : t("dataOptional")}</span>
              </div>
              <p className="mt-1 text-sm text-ink-label first-letter:uppercase"><ShapeLabel item={row.type} t={t} /></p>
              {limits.length ? (
                <ul className="mt-[3px] block text-[12.5px] leading-[1.6] text-ink-muted">
                  {limits.map((limit, index) => <li key={index} className="inline [&+&]:before:content-['_·_']"><ShapeLabel item={limit} t={t} /></li>)}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

/** Bounds the schemas carry, then the limits the author wrote because no schema can. */
function LimitsPanel({ record, t, language }: { record: ComponentRecord; t: T; language: Language }) {
  const derived = numericLimits(record);
  const authored = authoredLimits(record);
  const empty = !derived.length && !(authored ?? []).length;
  return (
    <Panel title={t("limitsTitle")}>
      {!empty ? (
        <ul className="grid gap-2">
          {derived.map((row) => (
            <li key={row.path} className={listLine}>
              <code className="font-mono text-[12.5px] font-semibold text-ink">{row.path}</code>{" "}
              {row.limits.map((limit, index) => <Fragment key={index}>{index ? t("dataSeparator") : null}<ShapeLabel item={limit} t={t} /></Fragment>)}
            </li>
          ))}
          {(authored ?? []).map((item, index) => <li key={`a${index}`} className={listLine}><InlineCode text={language === "en" ? item.en : item.zh} /></li>)}
        </ul>
      ) : null}
      {!authored ? <div className={empty ? "" : "mt-2.5"}>{pending(t)}</div> : empty ? <p className="text-sm text-ink-muted">{t("limitsNone")}</p> : null}
    </Panel>
  );
}

/**
 * A component's reference page: platform and business tags, the demos in a device frame,
 * then usage, props, data format and limits, with links to the previous and next component.
 */
export function AtlasDetail({ record, bootstrap, backHash, scopeLabel, preferences, sheets, language }: {
  record: ComponentRecord;
  bootstrap: Bootstrap;
  backHash: string;
  scopeLabel: string;
  preferences: AtlasPreferences;
  sheets: readonly CSSStyleSheet[] | null;
  language: Language;
}) {
  const t: T = (key, values) => translate(language, key, values);
  const all = bootstrap.components;
  const index = Math.max(0, all.findIndex((item) => item.id === record.id));
  const previous = all[(index - 1 + all.length) % all.length];
  const next = all[(index + 1) % all.length];
  const cn = language === "zh" && record.cn ? record.cn : "";
  return (
    <div className="mx-auto w-full max-w-[1320px] px-3 pt-[26px] pb-[120px]">
      <div className="backrow mb-[22px] flex min-w-0 items-center gap-3">
        <a href={backHash} className="grid size-[34px] place-items-center rounded-full hover:bg-surface-sunken focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink narrow:size-11" aria-label={t("back")} title={t("back")}>
          <ArrowLeft size={16} aria-hidden="true" />
        </a>
        <span className="crumb min-w-0 truncate text-[12.5px] font-semibold text-ink-label">{scopeLabel}</span>
      </div>
      <div className="d-head border-b border-border px-1 pt-6 pb-[30px]">
        <ComponentTags record={record} navigation={bootstrap.navigation} language={language} className="mb-3.5" />
        <UnusedNote record={record} language={language} className="mb-3.5" />
        <h1 tabIndex={-1} className="text-[32px] leading-[1.15] font-[580] [overflow-wrap:anywhere] outline-none">
          {record.name} {cn ? <span className="inline-block font-[480] text-ink-label">{cn}</span> : null}{" "}
          <small className="inline-block align-middle font-mono text-[13px] font-semibold text-ink-muted [overflow-wrap:anywhere]">{wireName(record)}</small>
        </h1>
        <p className="mt-3 max-w-[720px] text-[14.5px] text-ink-label">{localizedField(record as Record<string, unknown>, "desc", language)}</p>
      </div>
      <div className="mt-4 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
        {(record.demos ?? []).map((demo, demoIndex) => {
          const title = localizedField(demo as Record<string, unknown>, "title", language);
          const note = localizedField(demo as Record<string, unknown>, "note", language);
          return (
            <div key={demoIndex} className="demo-block min-w-0 rounded-lg border border-border bg-paper p-[22px]">
              <header className="mx-1.5 mb-[18px] flex items-baseline gap-3">
                <h3 className="text-[15px] leading-[1.2] font-[650]">{title || `Demo ${demoIndex + 1}`}</h3>
                {note ? <p className="text-xs text-ink-muted">{note}</p> : null}
              </header>
              {sheets ? <DevicePreview record={record} html={demo.html} sheets={sheets} preferences={preferences} /> : null}
            </div>
          );
        })}
        <UsagePanel record={record} t={t} />
        <PropsPanel record={record} t={t} language={language} />
        <DataShapePanel record={record} t={t} />
        <LimitsPanel record={record} t={t} language={language} />
      </div>
      <nav className="pn-row mt-[22px] flex justify-between gap-3" aria-label={t("components")}>
        <a className="flex-1 rounded-lg border border-border bg-paper px-[18px] py-3.5 hover:border-ink-label" href={`#/c/${previous.id}`}>
          <small className="mb-[5px] flex items-center gap-[5px] font-mono text-[10.5px] leading-none font-semibold tracking-[0.1em] text-ink-muted"><ArrowLeft size={13} aria-hidden="true" />{t("previous")}</small>
          {previous.id} {previous.name}
        </a>
        <a className="flex-1 rounded-lg border border-border bg-paper px-[18px] py-3.5 text-right hover:border-ink-label" href={`#/c/${next.id}`}>
          <small className="mb-[5px] flex items-center justify-end gap-[5px] font-mono text-[10.5px] leading-none font-semibold tracking-[0.1em] text-ink-muted">{t("next")}<ArrowRight size={13} aria-hidden="true" /></small>
          {next.id} {next.name}
        </a>
      </nav>
    </div>
  );
}
