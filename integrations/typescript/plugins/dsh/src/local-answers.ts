import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { aegisRunner, AegisScriptChecker, defaultScriptChecker, defaultTypesetter, MathTypesetter, type ScriptChecker, type Typesetter } from "@littlepress/generation-answer";
import { LocalAnswerCompiler } from "./local-compiler.js";

const TYPESET_ENTRY = "typeset.mjs";
const CJK_FONT = "fonts/NotoSansCJKsc-Regular.otf";

const CHECKER_ENTRY = "check.mjs";

let warned = false;

/**
 * The Aegis checker bundled in `assets/aegis-check/` beside `dist/`. Its oxc parser and transform
 * run as WASI modules, so the bundle needs no native binding. When the assets are missing or fail
 * to load, one warning is logged and script blocks degrade to their fallback text. Without a
 * bundle (running from source) the workspace checker is used.
 */
export function bundledScriptChecker(moduleUrl: string = import.meta.url): ScriptChecker {
  const directory = resolve(dirname(fileURLToPath(moduleUrl)), "../assets/aegis-check");
  const entry = resolve(directory, CHECKER_ENTRY);
  if (!existsSync(entry)) return defaultScriptChecker();
  // Each bundled runtime keeps its manifest under its version, as `assets/aegis-quickjs-ui/<version>/`.
  const manifest = (version: string) => resolve(directory, `../aegis-quickjs-ui/${version}/manifest.json`);
  return new AegisScriptChecker({
    run: aegisRunner({
      load: async () => {
        try {
          return await import(pathToFileURL(entry).href);
        } catch (error) {
          if (!warned) {
            warned = true;
            console.warn(`LittlePress: the script checker could not load, so script blocks show their fallback text (${error instanceof Error ? error.message : String(error)}).`);
          }
          throw error;
        }
      },
      readManifest: (version = "2.0.0") => readFile(manifest(version)),
    }),
  });
}

/** The typesetter bundled in `assets/typeset/` beside `dist/`, or the workspace package when running from source. */
export function bundledTypesetter(moduleUrl: string = import.meta.url): Typesetter {
  const directory = resolve(dirname(fileURLToPath(moduleUrl)), "../assets/typeset");
  const entry = resolve(directory, TYPESET_ENTRY);
  if (!existsSync(entry)) return defaultTypesetter();
  return new MathTypesetter({
    engine: async () => {
      const module = await import(pathToFileURL(entry).href);
      const typesetter = await module.createTypesetter({ cjkFont: resolve(directory, CJK_FONT) });
      return { typeset: (tex: string, display: boolean) => typesetter.typeset(tex, display === true) };
    },
  });
}

/** One compiler per Host process: it keeps the typesetter's cache and loads the engine on the first formula. */
export function createLocalAnswerCompiler(options: { typesetter?: Typesetter; scripts?: ScriptChecker } = {}): LocalAnswerCompiler {
  return new LocalAnswerCompiler({
    scripts: options.scripts ?? bundledScriptChecker(),
    typesetter: options.typesetter ?? bundledTypesetter(),
  });
}
