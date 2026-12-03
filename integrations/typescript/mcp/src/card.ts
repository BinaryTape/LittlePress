// Compile one LP-MDX card for an MCP Apps host and shape the tool result.
import { randomUUID } from "node:crypto";
import {
  AnswerRequestRejected,
  compileAnswerArtifact,
  MathTypesetter,
  type ScriptChecker,
  type Typesetter,
} from "@littlepress/generation-answer";
import type { AnswerCompileRequest, SurfaceArtifact } from "@littlepress/contracts";
import { readPointer } from "@littlepress/web";

import { ARTIFACT_META_KEY } from "./card-meta.js";

export { ARTIFACT_META_KEY };

/** Script blocks are cut from v1: every program is refused, so the compiler keeps its `fallback` text. */
export const noScripts: ScriptChecker = {
  check: async () => ({ status: "unavailable", code: "script_unsupported" }),
};

/** Math typesetting is not bundled in the spike: formulas keep their TeX source. */
export const noMath: Typesetter = new MathTypesetter({
  engine: () => Promise.reject(new Error("The MCP server bundles no math typesetter.")),
});

export interface CardInput {
  mdx: string;
  data?: Record<string, unknown>;
  locale?: string;
}

export interface CardOptions {
  scripts?: ScriptChecker;
  typesetter?: Typesetter;
}

export type CardResult =
  | { ok: true; artifact: SurfaceArtifact; notes: string[] }
  | { ok: false; reason: string };

interface Diagnostic {
  code?: string;
  path?: string;
  message?: string;
}

/** The longest `mdx` a card may have, in UTF-16 code units. */
export const MAX_MDX_LENGTH = 20_000;
/** The most `data` may hold, as serialized JSON in UTF-8 bytes. */
export const MAX_DATA_BYTES = 200 * 1024;

/** What the model is told for each refusal: fixed text, never the compiler's own message. */
const REFUSALS: Record<string, string> = {
  invalid_request: "the card does not match the request contract; `data` must be a JSON object",
  invalid_widget: "the card does not match the component catalog",
  widget_conflict: "the card's data conflicts with the answer",
};

/** Compile `input` once. A request the compiler refuses or a compiler failure becomes `ok: false`. */
export async function compileCard(input: CardInput, options: CardOptions = {}): Promise<CardResult> {
  if (typeof input.mdx !== "string" || input.mdx.trim() === "") return { ok: false, reason: "`mdx` is empty" };
  if (input.mdx.length > MAX_MDX_LENGTH) return { ok: false, reason: `\`mdx\` is longer than ${MAX_MDX_LENGTH} characters; keep the card short` };
  if (input.data !== undefined) {
    let size: number;
    try {
      size = Buffer.byteLength(JSON.stringify(input.data) ?? "", "utf8");
    } catch {
      return { ok: false, reason: "`data` is not plain JSON" };
    }
    if (size > MAX_DATA_BYTES) return { ok: false, reason: `\`data\` is larger than ${MAX_DATA_BYTES / 1024} KiB; send only the rows the card shows` };
  }
  const id = `mcp.${randomUUID()}`;
  const request: AnswerCompileRequest = {
    contract_version: "1.0",
    request_id: id,
    surface_id: id,
    revision: 1,
    answer: input.mdx,
    done: true,
    locale: input.locale ?? "en",
    format: "lp-mdx",
    data: input.data ?? null,
  } as AnswerCompileRequest;
  try {
    const artifact = await compileAnswerArtifact(request, {
      scripts: options.scripts ?? noScripts,
      typesetter: options.typesetter ?? noMath,
    });
    const diagnostics = ((artifact as { diagnostics?: Diagnostic[] }).diagnostics ?? []);
    const notes = diagnostics.map((item) => [item.code, item.message].filter(Boolean).join(": ")).filter(Boolean);
    return { ok: true, artifact, notes };
  } catch (error) {
    // The details stay in the server log; the model gets a fixed reason.
    console.error("LittlePress MCP: card compile failed:", error);
    if (error instanceof AnswerRequestRejected) return { ok: false, reason: REFUSALS[error.code] ?? "the card request was refused" };
    return { ok: false, reason: "the compiler failed" };
  }
}

const MAX_NOTES = 5;

const MAX_TEXT_LENGTH = 2000;
const MAX_TEXT_ROWS = 20;

const attribute = (attrs: string, name: string): string | undefined =>
  new RegExp(`\\b${name}="([^"]*)"`, "u").exec(attrs)?.[1];

function rowText(row: unknown): string {
  if (row && typeof row === "object" && !Array.isArray(row)) {
    return Object.entries(row).map(([key, value]) => `${key}: ${typeof value === "object" ? JSON.stringify(value) : String(value)}`).join(", ");
  }
  return String(row);
}

/**
 * The card as plain text, for hosts that cannot draw it: Markdown without tags, each chart as its
 * title and rows from `data`, table cells separated by `|`, follow-ups as suggested questions.
 */
export function textVersion(input: CardInput): string {
  const data = input.data ?? {};
  let text = input.mdx.replace(/<(chart|pie-chart)\b([^>]*?)\/?>(?:\s*<\/\1>)?/gu, (_match, _tag, attrs: string) => {
    const title = attribute(attrs, "title") ?? "Chart";
    const unit = attribute(attrs, "unit");
    // The renderer's own JSON Pointer reader, over the data model the card draws from (`/data/…`).
    const pointer = attribute(attrs, "data");
    const rows = pointer?.startsWith("/data/") ? readPointer({ data }, pointer) : undefined;
    const lines = Array.isArray(rows) ? rows.slice(0, MAX_TEXT_ROWS).map((row) => `- ${rowText(row)}`) : [];
    if (Array.isArray(rows) && rows.length > MAX_TEXT_ROWS) lines.push(`- and ${rows.length - MAX_TEXT_ROWS} more rows`);
    return [`${title}${unit ? ` (${unit})` : ""}:`, ...lines].join("\n");
  });
  text = text
    .replace(/<follow-up\b[^>]*?\bquery="([^"]*)"[^>]*?(?:\/>|>[\s\S]*?<\/follow-up>)/gu, "Suggested question: $1")
    .replace(/<\/table-cell>\s*/gu, " | ")
    .replace(/<\/table-row>/gu, "\n")
    .replace(/<list-item\b[^>]*>/gu, "- ")
    .replace(/<\/?[A-Za-z][\w-]*\b[^>]*>/gu, "")
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
  return text.length > MAX_TEXT_LENGTH ? `${text.slice(0, MAX_TEXT_LENGTH)}…` : text;
}

export interface Display {
  /** Whether the client declared MCP Apps support (`io.modelcontextprotocol/ui`). */
  ui: boolean;
  input: CardInput;
}

/**
 * The `tools/call` result. The view reads the artifact from `_meta`. For a client that declared
 * MCP Apps support the model reads only a short text; for any other client the text carries the
 * card's plain-text version and asks the model to give it to the user. A failed compile returns
 * `isError` text and no artifact, so the model can answer in prose or retry.
 */
export function cardToolResult(result: CardResult, display: Display) {
  if (!result.ok) {
    return {
      isError: true,
      content: [{
        type: "text" as const,
        text: `The card could not be compiled, so nothing was shown (${result.reason}). Answer in plain text, or fix the LP-MDX and call again.`,
      }],
    };
  }
  const components = countComponents(result.artifact);
  const notes = result.notes.slice(0, MAX_NOTES);
  const more = result.notes.length > MAX_NOTES ? ` and ${result.notes.length - MAX_NOTES} more` : "";
  const noted = notes.length
    ? ` The compiler drew some parts as plain text (${result.notes.length} notes: ${notes.join("; ")}${more}).`
    : "";
  const text = display.ui
    ? `Card shown to the user (${components} components).${noted} Do not repeat its content in your reply.`
    : `This client did not declare MCP Apps support, so the user may not see the card. Give the user this content in your reply:\n\n${textVersion(display.input)}${noted ? `\n\n${noted.trim()}` : ""}`;
  return {
    content: [{ type: "text" as const, text }],
    _meta: { [ARTIFACT_META_KEY]: result.artifact },
  };
}

function countComponents(artifact: SurfaceArtifact): number {
  let count = 0;
  for (const message of artifact.messages as Record<string, { components?: unknown[] } | undefined>[]) {
    count += message.createSurface?.components?.length ?? 0;
    count += message.updateComponents?.components?.length ?? 0;
  }
  return count;
}
