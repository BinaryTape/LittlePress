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

/** Compile `input` once. A request the compiler refuses or a compiler failure becomes `ok: false`. */
export async function compileCard(input: CardInput, options: CardOptions = {}): Promise<CardResult> {
  if (typeof input.mdx !== "string" || input.mdx.trim() === "") return { ok: false, reason: "`mdx` is empty." };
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
    if (error instanceof AnswerRequestRejected) return { ok: false, reason: `${error.code}: ${error.message}` };
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

const MAX_NOTES = 5;

/**
 * The `tools/call` result. The model reads only the short `content` text; the view reads the
 * artifact from `_meta`. A failed compile returns `isError` text and no artifact, so the host
 * shows plain text and the model can answer in prose or retry.
 */
export function cardToolResult(result: CardResult) {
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
  const text = notes.length
    ? `Card shown (${components} components), with ${result.notes.length} compiler notes: ${notes.join("; ")}${more}. Parts the notes name were drawn as plain text. Do not repeat the card's content.`
    : `Card shown to the user (${components} components). Do not repeat its content in your reply.`;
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
