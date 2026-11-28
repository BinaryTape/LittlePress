/**
 * Generates the bundled Lucide icon geometry from the pinned `lucide-react`.
 *
 * Foundation owns this data: it is the single place that reads the upstream
 * package, checks its version and licence, and validates every node against a
 * closed tag/attribute allowlist. Consumers (including Atlas) read the
 * generated module instead of reaching for `lucide-react` again.
 */
import { createRequire } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { encodeIcon, nativeElements } from "./svg-path.mjs";

const LUCIDE_PACKAGE = "lucide-react";
const LUCIDE_VERSION = "1.33.0";
const LUCIDE_LICENSE = "ISC";

// Measured across the whole pinned set: 7 elements, 16 attributes. Anything
// outside this is a new upstream shape and must fail loudly rather than reach
// the renderer unreviewed.
const ALLOWED_TAGS = new Set(["path", "circle", "rect", "line", "ellipse", "polyline", "polygon"]);
const ALLOWED_ATTRIBUTES = new Set([
  "d", "cx", "cy", "r", "rx", "ry", "x", "y", "width", "height",
  "x1", "x2", "y1", "y2", "fill", "points",
]);

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const require = createRequire(resolve(packageRoot, "package.json"));
const packageJsonPath = require.resolve(`${LUCIDE_PACKAGE}/package.json`);
const lucideRoot = dirname(packageJsonPath);
const outputPath = resolve(packageRoot, "src/core/iconNodes.generated.ts");
const foundationRoot = resolve(packageRoot, "../../..");
const catalogPath = resolve(foundationRoot, "contracts/catalog/base-catalog.json");
// Foundation owns mobile/, so the native geometry table is emitted from the same run.
const swiftPath = resolve(foundationRoot, "../ios/LittlePressSDK/Sources/LittlePressSwiftUI/LucideIconGeometry.generated.swift");
const kotlinPath = resolve(
  foundationRoot,
  "../android/sdk-renderer-compose/src/commonMain/kotlin/ai/littlepress/sdk/compose/foundation/LucideIconGeometry.generated.kt",
);

const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8"));
if (packageJson.version !== LUCIDE_VERSION || packageJson.license !== LUCIDE_LICENSE) {
  throw new Error(
    `Foundation expects ${LUCIDE_PACKAGE} ${LUCIDE_VERSION} (${LUCIDE_LICENSE}); `
    + `installed ${packageJson.version} (${packageJson.license}).`,
  );
}

const { default: dynamicIconImports } = await import(
  pathToFileURL(resolve(lucideRoot, "dist/esm/dynamicIconImports.mjs")).href
);
const entries = Object.entries(dynamicIconImports);
if (entries.length === 0) throw new Error("The pinned Lucide package exposes no icon names.");

// The canonical name is the module a published name imports, read straight from
// the map source. Deriving it from `displayName` needs a PascalCase-to-kebab
// conversion that is lossy around digits (`ArrowDown01` is `arrow-down-0-1`
// upstream, not `arrow-down01`), so names would silently drift from upstream.
const mapSource = await readFile(resolve(lucideRoot, "dist/esm/dynamicIconImports.mjs"), "utf8");
const targets = new Map(
  [...mapSource.matchAll(/"([^"]+)":\s*\(\)\s*=>\s*import\('\.\/icons\/([^']+)\.mjs'\)/gu)]
    .map((match) => [match[1], match[2]]),
);
if (targets.size !== entries.length) {
  throw new Error(
    `Parsed ${targets.size} of ${entries.length} dynamic icon imports; the upstream map format changed.`,
  );
}

function validated(name, iconNode) {
  return iconNode.map(([tag, attributes]) => {
    if (!ALLOWED_TAGS.has(tag)) throw new Error(`${name} uses unsupported SVG tag <${tag}>.`);
    const kept = {};
    for (const [attribute, value] of Object.entries(attributes)) {
      // `key` is React reconciliation metadata upstream, never a DOM attribute.
      if (attribute === "key") continue;
      if (!ALLOWED_ATTRIBUTES.has(attribute)) {
        throw new Error(`${name} uses unsupported SVG attribute ${attribute}.`);
      }
      if (typeof value !== "string" && typeof value !== "number") {
        throw new Error(`${name} has a non-primitive value for ${attribute}.`);
      }
      kept[attribute] = value;
    }
    return [tag, kept];
  });
}

const nodes = {};
const aliases = {};
for (const [name, load] of entries) {
  const canonical = targets.get(name);
  if (!canonical) throw new Error(`${name} has no resolvable icon module.`);
  const module = await load();
  if (!Array.isArray(module.__iconNode)) {
    throw new Error(`${name} resolves to a module without a Lucide __iconNode array.`);
  }
  const geometry = validated(canonical, module.__iconNode);
  if (nodes[canonical] && JSON.stringify(nodes[canonical]) !== JSON.stringify(geometry)) {
    throw new Error(`${canonical} resolved to two different geometries.`);
  }
  nodes[canonical] = geometry;
  if (name !== canonical) aliases[name] = canonical;
}

const unresolved = Object.values(aliases).filter((canonical) => !nodes[canonical]);
if (unresolved.length > 0) {
  throw new Error(`Aliases point at icons with no geometry: ${unresolved.join(", ")}`);
}

const names = Object.keys(nodes).sort();
const sortedNodes = Object.fromEntries(names.map((name) => [name, nodes[name]]));
const sortedAliases = Object.fromEntries(Object.keys(aliases).sort().map((k) => [k, aliases[k]]));

const source = `// Generated from ${LUCIDE_PACKAGE}@${LUCIDE_VERSION} (${LUCIDE_LICENSE}). Do not edit by hand.
// Geometry only: no scripts, no remote references, no styling. See scripts/generate-icons.mjs.
export type IconNodeAttributes = Readonly<Record<string, string | number>>;
export type IconNode = readonly (readonly [string, IconNodeAttributes])[];

export const lucidePackageVersion = ${JSON.stringify(LUCIDE_VERSION)} as const;

export const lucideIconNodes: Readonly<Record<string, IconNode>> = ${JSON.stringify(sortedNodes)};

/** Published names that upstream re-exports from a differently named icon. */
export const lucideIconAliases: Readonly<Record<string, string>> = ${JSON.stringify(sortedAliases)};

export const lucideIconNames: readonly string[] = Object.keys(lucideIconNodes);
`;

// The contract must accept exactly what the renderer can draw, so the same run
// maintains the lp.icon enum. Keeping them in one place is what stops a
// compiler from accepting a name no renderer has geometry for.
const drawableNames = [...new Set([...names, ...Object.keys(sortedAliases)])].sort();
const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
const iconComponent = catalog.components.find((component) => component.name === "lp.icon");
if (!iconComponent?.props_schema?.properties?.name) {
  throw new Error("The base catalog has no lp.icon name property to update.");
}
iconComponent.props_schema.properties.name.enum = drawableNames;
const catalogSource = `${JSON.stringify(catalog, null, 2)}\n`;

// Native renderers replay absolute move/line/cubic/close commands; every arc,
// quadratic, shorthand and primitive is resolved once here so each platform
// draws the same curve from the same numbers.
const encodedIcons = Object.fromEntries(names.map((name) => [name, encodeIcon(nodes[name], name)]));
const swiftEntries = names.map((name) => `    ${JSON.stringify(name)}: ${JSON.stringify(encodedIcons[name])},`);
const droppedOutside = names.filter((name) => nativeElements(nodes[name], name).dropped.length > 0);
if (droppedOutside.length > 0) console.log(`Dropped off-canvas elements (invisible in SVG) from: ${droppedOutside.join(", ")}`);
const swiftAliases = Object.entries(sortedAliases).map(([alias, canonical]) => `    ${JSON.stringify(alias)}: ${JSON.stringify(canonical)},`);
const swiftSource = `// Generated from ${LUCIDE_PACKAGE}@${LUCIDE_VERSION} (${LUCIDE_LICENSE}) by ui-foundation/surface/typescript/packages/renderer-web/scripts/generate-icons.mjs. Do not edit.
// Each value is one icon in a 24x24 viewBox: elements separated by "|", each element
// "s" (stroke) or "f" (fill) followed by absolute M/L/C/Z commands.
#if canImport(SwiftUI)
enum LucideIconGeometry {
    static let lucideVersion = ${JSON.stringify(LUCIDE_VERSION)}
    static let aliases: [String: String] = [
${swiftAliases.join("\n")}
    ]
    static let encoded: [String: String] = [
${swiftEntries.join("\n")}
    ]
}
#endif
`;

// Compose reads the same encoding. A JVM class caps each string constant at 64 KiB
// and each method at 64 KiB of bytecode, so a 2,000-entry map literal would not
// compile: the table ships as "name<TAB>encoding" lines packed into string chunks
// that the renderer indexes once, lazily.
const KOTLIN_CHUNK_LIMIT = 30_000;
const kotlinString = (value) => `"${value.replace(/[\\"$]/gu, (character) => `\\${character}`).replace(/\n/gu, "\\n").replace(/\t/gu, "\\t")}"`;
const kotlinChunks = [];
let kotlinChunk = "";
for (const name of names) {
  const line = `${name}\t${encodedIcons[name]}\n`;
  if (kotlinChunk.length > 0 && kotlinChunk.length + line.length > KOTLIN_CHUNK_LIMIT) {
    kotlinChunks.push(kotlinChunk);
    kotlinChunk = "";
  }
  kotlinChunk += line;
}
if (kotlinChunk.length > 0) kotlinChunks.push(kotlinChunk);
const kotlinAliases = Object.entries(sortedAliases).map(([alias, canonical]) => `        ${kotlinString(alias)} to ${kotlinString(canonical)},`);
const kotlinSource = `// Generated from ${LUCIDE_PACKAGE}@${LUCIDE_VERSION} (${LUCIDE_LICENSE}) by ui-foundation/surface/typescript/packages/renderer-web/scripts/generate-icons.mjs. Do not edit.
// Same encoding as the SwiftUI table: one icon in a 24x24 viewBox per line, elements
// separated by "|", each element "s" (stroke) or "f" (fill) followed by absolute M/L/C/Z commands.
package ai.littlepress.sdk.compose.foundation

internal object LucideIconGeometry {
    const val lucideVersion: String = ${kotlinString(LUCIDE_VERSION)}

    val aliases: Map<String, String> = mapOf(
${kotlinAliases.join("\n")}
    )

    /** "name\\tencoding\\n" lines, split so every chunk stays below the JVM constant limit. */
    val chunks: Array<String> = arrayOf(
${kotlinChunks.map((chunk) => `        ${kotlinString(chunk)},`).join("\n")}
    )
}
`;

if (process.argv.includes("--check")) {
  const existing = await readFile(outputPath, "utf8").catch(() => "");
  if (existing !== source) {
    throw new Error(
      "Generated icon geometry is stale; run `corepack pnpm --filter @littlepress/renderer-web generate:icons`.",
    );
  }
  const existingSwift = await readFile(swiftPath, "utf8").catch(() => "");
  if (existingSwift !== swiftSource) {
    throw new Error(
      "Generated SwiftUI icon geometry is stale; run `corepack pnpm --filter @littlepress/renderer-web generate:icons`.",
    );
  }
  const existingKotlin = await readFile(kotlinPath, "utf8").catch(() => "");
  if (existingKotlin !== kotlinSource) {
    throw new Error(
      "Generated Compose icon geometry is stale; run `corepack pnpm --filter @littlepress/renderer-web generate:icons`.",
    );
  }
  const existingCatalog = await readFile(catalogPath, "utf8").catch(() => "");
  if (existingCatalog !== catalogSource) {
    throw new Error(
      "The base catalog lp.icon enum is stale; run `corepack pnpm --filter @littlepress/renderer-web generate:icons`.",
    );
  }
  console.log(`Icon geometry is up to date (${names.length} icons, ${Object.keys(sortedAliases).length} aliases, ${drawableNames.length} names).`);
} else {
  await writeFile(outputPath, source, "utf8");
  await writeFile(catalogPath, catalogSource, "utf8");
  await writeFile(swiftPath, swiftSource, "utf8");
  await writeFile(kotlinPath, kotlinSource, "utf8");
  console.log(`Wrote ${names.length} icons and ${Object.keys(sortedAliases).length} aliases; lp.icon accepts ${drawableNames.length} names.`);
}
