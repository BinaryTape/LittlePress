"use client";

import { Check, Copy, Info, Link as LinkIcon } from "lucide-react";
import {
  Children,
  createContext,
  isValidElement,
  useContext,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { relativeLinkDir } from "./links";
import { docsSource, type DocsPage } from "./source";

const InCode = createContext(false);
const InTabs = createContext(false);
const DocsLangContext = createContext<string>("en");

function CopyButton({ target }: { target: RefObject<HTMLElement | null> }) {
  const lang = useContext(DocsLangContext);
  const zh = lang.startsWith("zh");
  const [copied, setCopied] = useState(false);

  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(target.current?.innerText ?? "");
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1600);
        } catch {
          // Ignore clipboard refusal
        }
      }}
      aria-label={copied ? (zh ? "已复制" : "Copied") : zh ? "复制代码" : "Copy code"}
      className="absolute top-2.5 right-2.5 inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-slate-200 bg-white/90 text-slate-600 shadow-xs transition hover:border-slate-400 hover:text-slate-950"
    >
      {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
    </button>
  );
}

function Pre({ title, className = "", children, ...props }: ComponentProps<"pre"> & { title?: string }) {
  const codeRef = useRef<HTMLPreElement>(null);
  const framed = !useContext(InTabs);
  return (
    <figure
      className={`docs-code group/code relative ${
        framed ? "my-5 overflow-hidden rounded-xl border border-slate-200 bg-slate-50/80 shadow-xs" : ""
      }`}
    >
      {title ? (
        <figcaption className="flex h-10 items-center border-b border-slate-200 bg-white/80 px-4 font-mono text-xs font-medium text-slate-600">
          {title}
        </figcaption>
      ) : null}
      <InCode.Provider value>
        <pre
          ref={codeRef}
          {...props}
          className={`${className} overflow-x-auto px-4 py-3.5 pr-12 font-mono text-[13.5px] leading-[1.7]`}
        >
          {children}
        </pre>
      </InCode.Provider>
      <CopyButton target={codeRef} />
    </figure>
  );
}

function Code({ className = "", ...props }: ComponentProps<"code">) {
  if (useContext(InCode)) return <code className={className} {...props} />;
  return (
    <code
      className={`rounded-md border border-slate-200/80 bg-slate-100 px-1.5 py-0.5 font-mono text-[0.87em] text-slate-900 [overflow-wrap:break-word] ${className}`}
      {...props}
    />
  );
}

type TabProps = { value: string; children?: ReactNode };
const TabsState = createContext<{ value: string; set: (v: string) => void } | null>(null);

function CodeBlockTabs({
  defaultValue,
  children,
}: {
  defaultValue?: string;
  groupId?: string;
  persist?: boolean;
  children?: ReactNode;
}) {
  const values = Children.toArray(children)
    .filter((child): child is ReactElement<TabProps> => isValidElement(child) && (child.props as TabProps).value !== undefined)
    .map((child) => child.props.value);
  const [value, set] = useState(defaultValue ?? values[0] ?? "");
  return (
    <TabsState.Provider value={{ value, set }}>
      <InTabs.Provider value>
        <div className="my-5 overflow-hidden rounded-xl border border-slate-200 bg-slate-50/80 shadow-xs">
          {children}
        </div>
      </InTabs.Provider>
    </TabsState.Provider>
  );
}

function CodeBlockTabsList({ children }: { children?: ReactNode }) {
  return (
    <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-slate-200 bg-white px-2.5 pt-1.5">
      {children}
    </div>
  );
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
      className={`-mb-px min-h-[38px] cursor-pointer border-b-2 px-3 py-1.5 text-sm whitespace-nowrap transition-colors ${
        selected
          ? "border-blue-600 font-semibold text-slate-950"
          : "border-transparent text-slate-600 hover:text-slate-950"
      }`}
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
    <aside className="my-6 flex gap-3.5 rounded-2xl border border-blue-200/80 bg-blue-50/60 px-4 py-4">
      <Info size={18} className="mt-0.5 shrink-0 text-blue-700" aria-hidden="true" />
      <div className="min-w-0 text-[15px] leading-relaxed text-slate-700 [&>p]:my-0 [&>p+p]:mt-2">
        {title ? <p className="mb-1 font-semibold text-slate-950">{title}</p> : null}
        {children}
      </div>
    </aside>
  );
}

function makeHeading(level: 2 | 3 | 4) {
  const Tag = `h${level}` as const;
  const sizes = {
    2: "mt-12 mb-4 border-b border-slate-200/80 pb-2 text-2xl",
    3: "mt-9 mb-3 text-xl",
    4: "mt-7 mb-2 text-lg",
  }[level];

  return function Heading({ id, children, ...props }: ComponentProps<"h2">) {
    const lang = useContext(DocsLangContext);
    const zh = lang.startsWith("zh");
    return (
      <Tag id={id} {...props} className={`group/heading scroll-mt-24 font-bold tracking-tight text-slate-950 ${sizes}`}>
        {children}
        {id ? (
          <a
            href={`#${id}`}
            className="ml-2 inline-flex align-middle text-slate-400 opacity-0 transition-opacity group-hover/heading:opacity-100 focus-visible:opacity-100 hover:text-blue-700"
            aria-label={zh ? "链接到这一节" : "Link to this section"}
          >
            <LinkIcon size={15} aria-hidden="true" />
          </a>
        ) : null}
      </Tag>
    );
  };
}

export function DocsLangProvider({ lang, children }: { lang: string; children: ReactNode }) {
  return <DocsLangContext.Provider value={lang}>{children}</DocsLangContext.Provider>;
}

export function docsComponents(page: DocsPage) {
  function A({ href = "", children, ...props }: ComponentProps<"a">) {
    if (/^\.\.?\//.test(href) && /\.mdx(#|$)/.test(href)) {
      const found = docsSource.getPageByHref(href, {
        dir: relativeLinkDir(page),
        language: page.locale,
      });
      if (found) href = found.hash ? `${found.page.url}#${found.hash}` : found.page.url;
    }
    const external = /^https?:\/\//.test(href);
    return (
      <a
        href={href}
        {...props}
        {...(external ? { target: "_blank", rel: "noreferrer" } : {})}
        className="font-medium text-blue-700 underline decoration-blue-300 underline-offset-4 hover:text-blue-900 hover:decoration-blue-700"
      >
        {children}
      </a>
    );
  }

  return {
    a: A,
    pre: Pre,
    code: Code,
    h2: makeHeading(2),
    h3: makeHeading(3),
    h4: makeHeading(4),
    p: (props: ComponentProps<"p">) => (
      <p className="my-4 text-[16px] leading-[1.78] text-slate-700" {...props} />
    ),
    ul: (props: ComponentProps<"ul">) => (
      <ul className="my-4 list-disc space-y-2 pl-6 text-[16px] leading-[1.75] text-slate-700 marker:text-slate-400" {...props} />
    ),
    ol: (props: ComponentProps<"ol">) => (
      <ol className="my-4 list-decimal space-y-2 pl-6 text-[16px] leading-[1.75] text-slate-700 marker:text-slate-500" {...props} />
    ),
    li: (props: ComponentProps<"li">) => <li className="pl-1 [&>p]:my-1" {...props} />,
    strong: (props: ComponentProps<"strong">) => <strong className="font-semibold text-slate-950" {...props} />,
    hr: () => <hr className="my-10 border-slate-200" />,
    blockquote: (props: ComponentProps<"blockquote">) => (
      <blockquote className="my-5 border-l-3 border-blue-500/60 bg-slate-50/80 py-1 pl-4 text-slate-700" {...props} />
    ),
    table: (props: ComponentProps<"table">) => (
      <div className="my-6 overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full border-collapse text-left text-[14.5px]" {...props} />
      </div>
    ),
    th: (props: ComponentProps<"th">) => (
      <th className="border-b border-slate-200 bg-slate-50 px-3.5 py-2.5 font-semibold text-slate-950" {...props} />
    ),
    td: (props: ComponentProps<"td">) => (
      <td className="border-b border-slate-200/80 px-3.5 py-2.5 align-top text-slate-700 [tr:last-child>&]:border-b-0" {...props} />
    ),
    CodeBlockTabs,
    CodeBlockTabsList,
    CodeBlockTabsTrigger,
    CodeBlockTab,
    Callout,
  };
}
