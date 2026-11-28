import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const foundationRoot = resolve(packageRoot, "../../..");
const outputs = [
  {
    sourcePath: resolve(foundationRoot, "contracts/catalog/base-catalog.json"),
    outputPath: resolve(packageRoot, "src/generated/baseCatalog.ts"),
    render(catalog) {
      return `// Generated from contracts/catalog/base-catalog.json. Do not edit by hand.\nimport type { CatalogManifest } from "../contracts.js";\n\nexport const BASE_CATALOG_ID = ${JSON.stringify(catalog.catalog.id)} as const;\nexport const BASE_CATALOG_VERSION = ${JSON.stringify(catalog.catalog.version)} as const;\n\nconst BASE_CATALOG = ${JSON.stringify(catalog, null, 2)} as unknown as CatalogManifest;\n\nexport function baseCatalogManifest(): CatalogManifest {\n  return structuredClone(BASE_CATALOG);\n}\n`;
    },
  },
  {
    sourcePath: resolve(foundationRoot, "contracts/catalog/calculation-functions.json"),
    outputPath: resolve(packageRoot, "src/generated/calculationFunctions.ts"),
    render(catalog) {
      return `// Generated from contracts/catalog/calculation-functions.json. Do not edit by hand.\nexport const calculationFunctionsV1 = ${JSON.stringify(catalog, null, 2)} as const;\n`;
    },
  },
];

for (const output of outputs) {
  const catalog = JSON.parse(await readFile(output.sourcePath, "utf8"));
  const source = output.render(catalog);
  if (process.argv.includes("--check")) {
    const existing = await readFile(output.outputPath, "utf8").catch(() => "");
    if (existing !== source) {
      throw new Error(
        "Generated contract copies are stale; run `corepack pnpm --filter @littlepress/ui-foundation-contracts generate:catalog`.",
      );
    }
  } else {
    await writeFile(output.outputPath, source, "utf8");
  }
}
