import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-settings";
import type { CloudAnswerCompiler } from "@littlepress/harness-integrations/cloud";
import type { Generator } from "@littlepress/ui-foundation-contracts";

/** What the answer Host needs from a compiler: compilation and the LP-MDX authoring guide. */
export type AnswerCompiler = Pick<CloudAnswerCompiler, "compile" | "getAuthoringGuide">;

/** The cordis service the core `littlepress` component provides to card producers. */
export const SERVICE_NAME = "littlepress";

/**
 * A producer of LittlePress cards. `answers` supplies the LP-MDX compiler (which also serves the
 * authoring guide); `widgets` supplies the generator behind the `littlepress_widget` tool. Either
 * getter may return `undefined` while the producer is not configured, and the next source in
 * priority order is used instead.
 */
export interface CardSource {
  id: string;
  /** Higher wins. The LittlePress service registers 100; DSH model registers 0. */
  priority: number;
  answers?: () => AnswerCompiler | undefined;
  widgets?: () => Generator | undefined;
}

export class LittlePressService {
  readonly #sources = new Set<CardSource>();

  /** Register a source; the returned disposer removes it. Producers wrap it in `ctx.effect`. */
  register(source: CardSource): () => void {
    this.#sources.add(source);
    return () => { this.#sources.delete(source); };
  }

  /** Source ids in priority order, for diagnostics and tests. */
  sources(): string[] {
    return this.#ordered().map((source) => source.id);
  }

  /** The answer compiler of the highest-priority source that has one available. */
  answerCompiler(): AnswerCompiler | undefined {
    for (const source of this.#ordered()) {
      const compiler = source.answers?.();
      if (compiler) return compiler;
    }
    return undefined;
  }

  /** The widget generator of the highest-priority source that has one available. */
  widgetGenerator(): Generator | undefined {
    for (const source of this.#ordered()) {
      const generator = source.widgets?.();
      if (generator) return generator;
    }
    return undefined;
  }

  #ordered(): CardSource[] {
    return [...this.#sources].sort((a, b) => b.priority - a.priority);
  }
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    littlepress: LittlePressService;
  }
}

/** Components render their settings on the bundle's custom page, not DSH's generated form. */
export function useCustomSettingsPage(ctx: Context): void {
  ctx.inject(["settings"], (child) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber));
  });
}
