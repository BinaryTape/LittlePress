import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const foundationRoot = resolve(packageRoot, "../../..");
const sourcePath = resolve(foundationRoot, "contracts/catalog/base-catalog.json");
const outputPath = resolve(packageRoot, "src/core/catalog.generated.ts");
const catalog = JSON.parse(await readFile(sourcePath, "utf8"));
const calculationPath = resolve(foundationRoot, "contracts/catalog/calculation-functions.json");
const calculations = JSON.parse(await readFile(calculationPath, "utf8"));
const calculationOutputPath = resolve(packageRoot, "src/controls/calculations.generated.ts");
const calculationSource = `// Generated from contracts/catalog/calculation-functions.json. Do not edit by hand.\n` +
  `export const calculationSpec = ${JSON.stringify(calculations, null, 2)} as const;\n`;

const componentNames = catalog.components.map((component) => component.name);
const wireComponentNames = catalog.components.map((component) => component.wire_name);
const wireComponentAliases = Object.fromEntries(
  catalog.components.map((component) => [component.wire_name, component.name]),
);
const iconComponent = catalog.components.find((component) => component.name === "lp.icon");
const iconNames = iconComponent?.props_schema?.properties?.name?.enum;

if (
  !componentNames.every((name) => typeof name === "string")
  || !wireComponentNames.every((name) => typeof name === "string")
  || new Set(wireComponentNames).size !== wireComponentNames.length
  || !Array.isArray(iconNames)
) {
  throw new Error("The public base catalog is missing unique component wire names or the lp.icon name enum.");
}

const source = `// Generated from contracts/catalog/base-catalog.json. Do not edit by hand.\n`+
  `export const foundationCatalogId = ${JSON.stringify(catalog.catalog.id)} as const;\n`+
  `export const foundationCatalogVersion = ${JSON.stringify(catalog.catalog.version)} as const;\n\n`+
  `export const foundationComponentNames = ${JSON.stringify(componentNames, null, 2)} as const;\n\n`+
  `export const foundationWireComponentNames = ${JSON.stringify(wireComponentNames, null, 2)} as const;\n\n`+
  `export const foundationWireComponentAliases = ${JSON.stringify(wireComponentAliases, null, 2)} as const;\n\n`+
  `export const lucideIconNames = ${JSON.stringify(iconNames, null, 2)} as const;\n`;

for (const [target, content] of [[outputPath, source], [calculationOutputPath, calculationSource]]) {
  if (process.argv.includes("--check")) {
    const existing = await readFile(target, "utf8").catch(() => "");
    if (existing !== content) {
      throw new Error(
        "Generated renderer catalog metadata is stale; run `corepack pnpm --filter @littlepress/renderer-web generate:catalog`.",
      );
    }
  } else {
    await writeFile(target, content, "utf8");
  }
}
