// Draws the home page's SDK previews: the bookshop widget in each style pack, rendered by the
// complete Web renderer at build time into public/sdk-previews/<lang>-with-styles.json. The page fetches that
// HTML, so none of the renderer's code is shipped with it. Each file also carries the renderer's
// stylesheet, so the page gets the previews and their styles from one response, always from the same
// build, and only when the SDK stage comes near. `pnpm dev` and `pnpm build` run this first; the files
// are generated, not kept in git.
//
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { readA2uiSurfaceState } = await import("@littlepress/renderer-web");
const { A2uiSurface } = await import("@littlepress/renderer-web/react");
const { homeCopy } = await import("../components/home/copy.ts");
const { bookshopSurface, packs } = await import("../components/home/surface.ts");

const out = new URL("../public/sdk-previews/", import.meta.url);
const styles = readFileSync(fileURLToPath(import.meta.resolve("@littlepress/renderer-web/styles.css")), "utf8");
mkdirSync(out, { recursive: true });
for (const lang of ["en", "zh-Hans"]) {
  const { language, copy } = homeCopy(lang);
  const state = readA2uiSurfaceState(bookshopSurface(copy, language));
  if (!state) throw new Error("The bookshop widget no longer reads as a surface (see tests/home-surface.test.mjs).");
  const previews = Object.fromEntries(
    packs.map((pack) => [pack, renderToStaticMarkup(createElement(A2uiSurface, { state, pack, mode: "light", frame: "card", layout: "flow" }))]),
  );
  // A new name for the new shape: a page from an older build asks for `<lang>.json` and finds
  // nothing, so it shows an empty stage rather than misreading this file.
  writeFileSync(new URL(`${lang}-with-styles.json`, out), JSON.stringify({ styles, previews }));
}
