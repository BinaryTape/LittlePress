import { Check, Copy, Info, Link as LinkIcon } from "lucide-react";
import { Children, createContext, isValidElement, useContext, useRef, useState, type ComponentProps, type ReactElement, type ReactNode, type RefObject } from "react";
import { cn } from "cn";
import { useUiText } from "../shared/useInterfaceLanguage";
import { useCodeTab } from "./docsTabs";
import { relativeLinkDir } from "./links";
import { ReportPreview } from "./ReportPreview";
import { docsSource, type DocsPage } from "./source";

/*
 * How the docs' Markdown is drawn: the Playground's own type, colours and controls, so a docs
 * page looks like the rest of the app. Code arrives already highlighted (Fumadocs runs Shiki at
 * build time); the components only frame it, add a copy button, and switch tabs.
 */

/** Inside a code block: inline-code styling stays off, and a tab block draws the frame. */
const InCode = createContext(false);
const InTabs = createContext(false);

function CopyButton({ target }: { target: RefObject<HTMLElement | null> }) {
  const t = useUiText();
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(target.current?.innerText ?? "");
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        } catch {
          // Clipboard refused (an insecure page, say): nothing to show.
        }
      }}
      aria-label={copied ? t("Copied", "已复制") : t("Copy code", "复制代码")}
      className="absolute top-2 right-2 grid size-8 cursor-pointer place-items-center rounded-md bg-paper/90 text-ink-muted opacity-0 transition-opacity group-hover/code:opacity-100 hover:text-ink focus-visible:opacity-100 narrow:opacity-100"
    >
      {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
    </button>
  );
}

function Pre({ title, className, children, ...props }: ComponentProps<"pre"> & { title?: string }) {
  const code = useRef<HTMLPreElement>(null);
  const framed = !useContext(InTabs);
  return (
    <figure className={cn("docs-code group/code relative", framed && "my-5 overflow-hidden rounded-lg border border-border bg-paper")}>
      {title ? <figcaption className="flex h-9 items-center border-b border-border px-4 font-mono text-xs text-ink-muted">{title}</figcaption> : null}
      <InCode.Provider value>
        <pre ref={code} {...props} className={cn(className, "overflow-x-auto px-4 py-3 font-mono text-[13px] leading-[1.7]")}>{children}</pre>
      </InCode.Provider>
      <CopyButton target={code} />
    </figure>
  );
}

function Code({ className, ...props }: ComponentProps<"code">) {
  if (useContext(InCode)) return <code className={className} {...props} />;
  // A long path or field name breaks only where it would otherwise push a phone's page sideways.
  // (`anywhere` would also let tables squeeze their code columns and split names mid-word.)
  return <code className={cn("rounded bg-surface-sunken px-1.5 py-0.5 font-mono text-[0.88em] text-ink [overflow-wrap:break-word]", className)} {...props} />;
}

type TabProps = { value: string; children?: ReactNode };

const TabsState = createContext<{ value: string; set: (value: string) => void } | null>(null);

function CodeBlockTabs({ defaultValue, groupId, children }: { defaultValue?: string; groupId?: string; persist?: boolean; children?: ReactNode }) {
  // The tab names are the triggers' values, in the list that comes first.
  const values = Children.toArray(children)
    .filter((child): child is ReactElement<TabProps> => isValidElement(child) && (child.props as TabProps).value !== undefined)
    .map((child) => child.props.value);
  const [value, set] = useCodeTab(values, defaultValue ?? values[0] ?? "", groupId);
  return (
    <TabsState.Provider value={{ value, set }}>
      <InTabs.Provider value>
        <div className="my-5 overflow-hidden rounded-lg border border-border bg-paper">{children}</div>
      </InTabs.Provider>
    </TabsState.Provider>
  );
}

function CodeBlockTabsList({ children }: { children?: ReactNode }) {
  return <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-border px-2 pt-1.5">{children}</div>;
}

function CodeBlockTabsTrigger({ value, children }: TabProps) {
  const tabs = useContext(TabsState);
  const selected = tabs?.value === value;
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      onClick={() => tabs?.set(value)}
      className={cn(
        "-mb-px cursor-pointer border-b-2 px-2.5 py-1.5 text-[13px] whitespace-nowrap transition-colors narrow:min-h-11",
        selected ? "border-ink font-medium text-ink" : "border-transparent text-ink-muted hover:text-ink",
      )}
    >
      {children}
    </button>
  );
}

function CodeBlockTab({ value, children }: TabProps) {
  const tabs = useContext(TabsState);
  return tabs?.value === value ? <div role="tabpanel">{children}</div> : null;
}

function Callout({ title, children }: { title?: ReactNode; children?: ReactNode }) {
  return (
    <aside className="my-6 flex gap-3 rounded-lg border border-border bg-surface-sunken px-4 py-3.5">
      <Info size={17} className="mt-0.5 shrink-0 text-ink-muted" aria-hidden="true" />
      <div className="min-w-0 text-[14.5px] leading-relaxed text-ink-soft [&>p]:my-0">
        {title ? <p className="mb-1 font-medium text-ink">{title}</p> : null}
        {children}
      </div>
    </aside>
  );
}

function heading(level: 2 | 3 | 4) {
  const Tag = `h${level}` as const;
  const size = { 2: "mt-12 mb-4 text-[22px]", 3: "mt-9 mb-3 text-[18px]", 4: "mt-7 mb-2 text-[16px]" }[level];
  return function Heading({ id, children, ...props }: ComponentProps<"h2">) {
    const t = useUiText();
    return (
      <Tag id={id} {...props} className={cn("group/heading scroll-mt-6 font-semibold tracking-tight text-ink", size)}>
        {children}
        {id ? (
          <a href={`#${id}`} className="ml-2 inline-flex align-middle text-ink-muted opacity-0 transition-opacity group-hover/heading:opacity-100 focus-visible:opacity-100" aria-label={t("Link to this section", "链接到这一节")}>
            <LinkIcon size={14} aria-hidden="true" />
          </a>
        ) : null}
      </Tag>
    );
  };
}

/** The components for one page: links written as files (`./api.mdx#errors`) become page links. */
export function docsComponents(page: DocsPage) {
  function A({ href = "", children, ...props }: ComponentProps<"a">) {
    if (/^\.\.?\//.test(href) && /\.mdx(#|$)/.test(href)) {
      const found = docsSource.getPageByHref(href, { dir: relativeLinkDir(page), language: page.locale });
      if (found) href = found.hash ? `${found.page.url}#${found.hash}` : found.page.url;
    }
    const external = /^https?:\/\//.test(href);
    return (
      <a href={href} {...props} {...(external ? { target: "_blank", rel: "noreferrer" } : {})} className="font-medium text-ink underline decoration-ink-muted/50 underline-offset-4 hover:decoration-ink">
        {children}
      </a>
    );
  }
  return {
    a: A,
    pre: Pre,
    code: Code,
    h2: heading(2),
    h3: heading(3),
    h4: heading(4),
    p: (props: ComponentProps<"p">) => <p className="my-4 text-[15.5px] leading-[1.8] text-ink-soft" {...props} />,
    ul: (props: ComponentProps<"ul">) => <ul className="my-4 list-disc space-y-1.5 pl-6 text-[15.5px] leading-[1.75] text-ink-soft marker:text-ink-muted" {...props} />,
    ol: (props: ComponentProps<"ol">) => <ol className="my-4 list-decimal space-y-1.5 pl-6 text-[15.5px] leading-[1.75] text-ink-soft marker:text-ink-muted" {...props} />,
    li: (props: ComponentProps<"li">) => <li className="pl-1 [&>p]:my-1" {...props} />,
    strong: (props: ComponentProps<"strong">) => <strong className="font-semibold text-ink" {...props} />,
    hr: () => <hr className="my-10 border-border" />,
    blockquote: (props: ComponentProps<"blockquote">) => <blockquote className="my-5 border-l-2 border-border pl-4 text-ink-soft" {...props} />,
    table: (props: ComponentProps<"table">) => (
      <div className="my-6 overflow-x-auto rounded-lg border border-border">
        <table className="w-full border-collapse text-left text-[14px]" {...props} />
      </div>
    ),
    th: (props: ComponentProps<"th">) => <th className="border-b border-border bg-surface-sunken px-3 py-2 font-medium text-ink" {...props} />,
    td: (props: ComponentProps<"td">) => <td className="border-b border-border px-3 py-2 align-top text-ink-soft [tr:last-child>&]:border-b-0" {...props} />,
    CodeBlockTabs,
    CodeBlockTabsList,
    CodeBlockTabsTrigger,
    CodeBlockTab,
    Callout,
    ReportPreview: () => <ReportPreview lang={page.locale ?? "en"} />,
  };
}
