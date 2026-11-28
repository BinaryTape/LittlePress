import { validateContract, type AnswerSource } from "@littlepress/ui-foundation-contracts";

/** One finished tool result from the current turn (`PresentationState["sources"]`). */
export interface ToolSourceText {
  name: string;
  text: string;
}

/** `AnswerCompileRequest.sources` holds at most this many entries. */
export const MAX_ANSWER_SOURCES = 64;

const MAX_TITLE = 200;
const MAX_SITE = 120;
const MAX_EXCERPT = 500;
const MAX_URL = 2048;
const MAX_PATH = 400;
const MAX_PREVIEW = 4000;
const MAX_PREVIEW_LINES = 40;
const MAX_LINE = 1_000_000;

// DSH `web_search`: `- [label](url)` with an optional ` — summary (date)` suffix, under `Sources:`.
const SEARCH_LINE = /^- \[(.+)\]\((\S+)\)(?: — (.*))?$/u;
// DSH `web_fetch`: the result starts `Fetched <url> (HTTP <status>)`, a blank line and a notice paragraph.
const FETCH_HEADER = /^Fetched (\S+) \(HTTP (\d{3})\)\n\n[^\n]*\n\n/u;
// DSH `read`: `<path>…</path>` and `<content>` with `N: text` lines, then a footer after a blank line.
const READ_PATH = /^<path>([^\n]+)<\/path>\n<type>file<\/type>\n<content>\n/u;
const READ_LINE = /^(\d+): (.*)$/u;

function oneLine(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/** Cut to `max` UTF-16 units without splitting a surrogate pair, marking the cut. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max - 1;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return `${text.slice(0, end)}…`;
}

/** An excerpt without the Markdown heading marks search summaries and fetched pages start with. */
function excerptOf(text: string): string | undefined {
  return optional(text.replace(/^\s*#{1,6}\s+/u, ""), MAX_EXCERPT);
}

function optional(text: string, max: number): string | undefined {
  const value = clip(oneLine(text), max);
  return value ? value : undefined;
}

function httpsUrl(raw: string): URL | undefined {
  if (raw.length > MAX_URL) return undefined;
  try {
    const url = new URL(raw);
    // Normalization percent-encodes non-ASCII text, so the length that counts is the serialized one.
    return url.protocol === "https:" && url.hostname && !url.username && !url.password && url.href.length <= MAX_URL ? url : undefined;
  } catch {
    return undefined;
  }
}

function site(url: URL): string | undefined {
  return optional(url.hostname.replace(/^www\./u, ""), MAX_SITE);
}

type Draft = Omit<AnswerSource, "id">;

function searchSources(text: string): Draft[] {
  const start = /(?:^|\n)Sources:\n/u.exec(text);
  if (!start) return [];
  const drafts: Draft[] = [];
  for (const line of text.slice(start.index + start[0].length).split("\n")) {
    const match = SEARCH_LINE.exec(line);
    if (!match) {
      if (line.trim()) break;
      continue;
    }
    const url = httpsUrl(match[2]!);
    const title = url && optional(match[1]!, MAX_TITLE);
    if (!url || !title) continue;
    const excerpt = match[3] ? excerptOf(match[3]) : undefined;
    const host = site(url);
    drafts.push({ kind: "web", title, url: url.href, ...(host ? { site: host } : {}), ...(excerpt ? { excerpt } : {}) });
  }
  return drafts;
}

function fetchSource(text: string): Draft[] {
  const match = FETCH_HEADER.exec(text);
  if (!match || !match[2]!.startsWith("2")) return [];
  const url = httpsUrl(match[1]!);
  if (!url) return [];
  const body = text.slice(match[0].length);
  const heading = /^#{1,3} +(.+)$/mu.exec(body)?.[1];
  const title = optional(heading ?? `${url.hostname}${url.pathname === "/" ? "" : url.pathname}`, MAX_TITLE);
  if (!title) return [];
  const paragraph = body.split(/\n{2,}/u).find((part) => part.trim() && !/^\s*#/u.test(part));
  const excerpt = paragraph ? excerptOf(paragraph) : undefined;
  const host = site(url);
  return [{ kind: "web", title, url: url.href, ...(host ? { site: host } : {}), ...(excerpt ? { excerpt } : {}) }];
}

function readSource(text: string): Draft[] {
  const match = READ_PATH.exec(text);
  if (!match) return [];
  const path = match[1]!.trim();
  if (!path || path.length > MAX_PATH) return [];
  const lines: { number: number; text: string }[] = [];
  for (const line of text.slice(match[0].length).split("\n")) {
    const numbered = READ_LINE.exec(line);
    if (!numbered) break;
    const number = Number(numbered[1]);
    if (number < 1 || number > MAX_LINE || (lines.length && number !== lines.at(-1)!.number + 1)) break;
    lines.push({ number, text: numbered[2]! });
  }
  const name = optional(path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path, MAX_TITLE);
  if (!name) return [];
  if (!lines.length) return [{ kind: "file", title: name, file_name: name, path }];
  // The preview keeps whole lines within the contract's 40 lines and 4000 characters, and the
  // source range is the range those lines cover.
  const kept: string[] = [];
  let length = -1;
  for (const line of lines.slice(0, MAX_PREVIEW_LINES)) {
    length += line.text.length + 1;
    if (length > MAX_PREVIEW) break;
    kept.push(line.text);
  }
  const first = lines[0]!.number;
  const last = first + Math.max(kept.length, 1) - 1;
  const preview = kept.join("\n");
  return [{
    kind: "code",
    title: name,
    path,
    line_start: first,
    ...(last > first ? { line_end: last } : {}),
    ...(preview.trim() ? { preview, preview_start_line: first } : {}),
  }];
}

// The compiler checks sources inside a compile request, so one source is checked the same way:
// a source it would refuse is skipped instead of failing the whole answer.
const PROBE = { contract_version: "1.0", request_id: "sources", surface_id: "sources", revision: 1, answer: "", done: false, locale: "en", format: "lp-mdx" } as const;

function acceptable(source: AnswerSource): boolean {
  return validateContract("AnswerCompileRequest", { ...PROBE, sources: [source] }).length === 0;
}

function sourceKey(draft: Draft): string {
  if (draft.url) return `url:${draft.url}`;
  return `path:${draft.path}:${draft.line_start ?? ""}-${draft.line_end ?? ""}`;
}

/**
 * The citable sources in this turn's `web_search`, `web_fetch` and `read` results, numbered `s1`, `s2`…
 * in result order so an id names the same source at every step of the turn. Only `https` web pages
 * are kept; a repeated page or file range keeps its first entry.
 */
export function answerSources(results: readonly ToolSourceText[]): AnswerSource[] {
  const seen = new Set<string>();
  const sources: AnswerSource[] = [];
  for (const result of results) {
    const drafts = result.name === "web_search" ? searchSources(result.text)
      : result.name === "web_fetch" ? fetchSource(result.text)
        : result.name === "read" ? readSource(result.text)
          : [];
    for (const draft of drafts) {
      const key = sourceKey(draft);
      if (seen.has(key)) continue;
      const source: AnswerSource = { id: `s${sources.length + 1}`, ...draft };
      if (!acceptable(source)) continue;
      seen.add(key);
      sources.push(source);
      if (sources.length === MAX_ANSWER_SOURCES) return sources;
    }
  }
  return sources;
}
