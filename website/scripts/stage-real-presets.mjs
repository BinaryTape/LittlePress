// 1. Bundles 12 visually diverse, real compiled LittlePress artifacts into lib/presets.generated.json.
// 2. Discovers all bilingual Fumadocs pages under content/docs/{en,zh-Hans} into lib/doc-routes.generated.json
//    so dev server, SSR prerender, and client hydration share the exact same route manifest.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const presetDir = path.resolve(root, "../ui-foundation/android/demo-app/src/main/assets/presets");
const index = JSON.parse(readFileSync(path.join(presetDir, "index.json"), "utf8"));
const byId = new Map(index.entries.map((entry) => [entry.id, entry]));

const SELECTED_IDS = [
  "vendor-fit-profile",
  "interactive-quote",
  "workshop-registration",
  "metered-cost-rings",
  "refund-reason-mix",
  "backlog-effort-impact",
  "campaign-channel-compare",
  "retention-trend",
  "pricing-comparison",
  "export-progress",
  "package-tracking",
  "support-multi-issue",
];

const presets = {};
for (const id of SELECTED_IDS) {
  const meta = byId.get(id);
  if (!meta) throw new Error(`Missing preset in index.json: ${id}`);
  const artifact = JSON.parse(readFileSync(path.join(presetDir, `${id}.json`), "utf8"));
  presets[id] = { id, prompt: meta.prompt, artifact };
}

writeFileSync(path.join(root, "lib/presets.generated.json"), `${JSON.stringify(presets)}\n`);

// Discover all bilingual docs pages
const docRoutes = [];
for (const lang of ["en", "zh-Hans"]) {
  const dir = path.join(root, "content/docs", lang);
  const files = readdirSync(dir, { recursive: true })
    .map((f) => String(f).replace(/\\/g, "/"))
    .filter((f) => f.endsWith(".mdx"))
    .sort();
  for (const file of files) {
    const slugs = file
      .replace(/\.mdx$/, "")
      .replace(/(?:^|\/)index$/, "")
      .split("/")
      .filter(Boolean);
    const routePath = slugs.length ? `/${lang}/docs/${slugs.join("/")}` : `/${lang}/docs`;
    docRoutes.push({ page: "docs", lang, path: routePath, slugs });
  }
}

writeFileSync(path.join(root, "lib/doc-routes.generated.json"), `${JSON.stringify(docRoutes, null, 2)}\n`);
console.log(`Staged ${SELECTED_IDS.length} presets + ${docRoutes.length} bilingual docs routes`);
