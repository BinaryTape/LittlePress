#!/usr/bin/env node
/**
 * Export the runtime icon set: which icon names a renderer can draw, which of them are
 * core, and the SVG each one draws.
 *
 *   node ui-foundation/surface/scripts/catalog-icons.mjs            Write contracts/catalog/generated.
 *   node ui-foundation/surface/scripts/catalog-icons.mjs --check    Fail when an output is stale.
 *
 * The names are written once, in contracts/catalog/icons/runtime-icons.json; the geometry
 * comes from the pinned Lucide package. Two files come out:
 *
 *   icon-runtime-manifest.json  names, core flags, asset hashes and renderer support
 *   icon-assets.json            the SVG each name draws, for renderers to embed
 *
 * Choosing an icon for some content (meanings, keywords, search vectors) is generation
 * knowledge and is not exported here.
 */

import crypto from "node:crypto";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const FOUNDATION_ROOT = resolve(SCRIPT_DIR, "..");
const REPO_ROOT = resolve(FOUNDATION_ROOT, "../..");
const SOURCE_PATH = resolve(FOUNDATION_ROOT, "contracts/catalog/icons/runtime-icons.json");
const OUT_DIR = resolve(FOUNDATION_ROOT, "contracts/catalog/generated");
const MANIFEST_PATH = resolve(OUT_DIR, "icon-runtime-manifest.json");
const ASSETS_PATH = resolve(OUT_DIR, "icon-assets.json");
// The Web renderer package pins lucide-react; its install is the only one this reads.
const require = createRequire(resolve(FOUNDATION_ROOT, "typescript/packages/renderer-web/package.json"));

const SOURCE = "ui-foundation/surface/contracts/catalog/icons/runtime-icons.json";
const GENERATOR = "ui-foundation/surface/scripts/catalog-icons.mjs";
const ALLOWED_TAGS = new Set(["circle", "ellipse", "line", "path", "polygon", "polyline", "rect"]);
const ALLOWED_ATTRIBUTES = new Set([
  "cx", "cy", "d", "fill", "height", "opacity", "pathLength", "points", "r", "rx", "ry",
  "strokeDasharray", "strokeDashoffset", "strokeLinecap", "strokeLinejoin", "strokeWidth",
  "width", "x", "x1", "x2", "y", "y1", "y2",
]);
// Which renderers embed this asset set; only Web does today.
const RENDERER_SUPPORT = Object.freeze({ web: true, compose: false, swiftui: false });

function escapeAttribute(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function attributeName(name) {
  return name.replace(/[A-Z]/g, (character) => `-${character.toLowerCase()}`);
}

function serializeNode([tag, attributes], iconName) {
  if (!ALLOWED_TAGS.has(tag)) throw new Error(`${iconName} uses unsupported SVG tag <${tag}>.`);
  const serialized = Object.entries(attributes)
    .filter(([name]) => name !== "key")
    .map(([name, value]) => {
      if (!ALLOWED_ATTRIBUTES.has(name)) {
        throw new Error(`${iconName} uses unsupported SVG attribute ${name}.`);
      }
      return `${attributeName(name)}="${escapeAttribute(value)}"`;
    })
    .join(" ");
  return `<${tag}${serialized ? ` ${serialized}` : ""}/>`;
}

/** The asset a renderer draws for one icon: 16px, stroked, hidden from assistive technology. */
export function iconMarkup(name, body) {
  return `<svg class="lp-icon lp-icon-${name}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value).sort().map((key) => [key, stableValue(value[key])]),
    );
  }
  return value;
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

/** Read and check the hand-maintained list: core names first, in their order, then the rest. */
export async function loadRuntimeIcons() {
  const source = JSON.parse(await readFile(SOURCE_PATH, "utf8"));
  if (source.schemaVersion !== "littlepress-runtime-icons-v1") {
    throw new Error(`${SOURCE} has an unsupported schemaVersion.`);
  }
  const names = [...source.core, ...source.extended];
  if (new Set(names).size !== names.length) throw new Error(`${SOURCE} lists an icon twice.`);
  const known = new Set(names);
  for (const name of [...Object.keys(source.lucideNames), ...source.deprecated]) {
    if (!known.has(name)) throw new Error(`${SOURCE} describes ${name}, which it does not list.`);
  }
  const core = new Set(source.core);
  const deprecated = new Set(source.deprecated);
  return {
    iconCatalogVersion: source.iconCatalogVersion,
    lucide: source.lucide,
    icons: names.map((name) => ({
      name,
      lucideName: source.lucideNames[name] ?? name,
      core: core.has(name),
      deprecated: deprecated.has(name),
    })),
  };
}

async function iconBodies(runtime) {
  const packageJsonPath = require.resolve(`${runtime.lucide.package}/package.json`);
  const packageRoot = dirname(packageJsonPath);
  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8"));
  if (packageJson.version !== runtime.lucide.version || packageJson.license !== runtime.lucide.license) {
    throw new Error(
      `${SOURCE} pins ${runtime.lucide.package} ${runtime.lucide.version} (${runtime.lucide.license}); ` +
      `installed ${packageJson.version} (${packageJson.license}).`,
    );
  }
  const bodies = new Map();
  for (const icon of runtime.icons) {
    const modulePath = resolve(packageRoot, `dist/esm/icons/${icon.lucideName}.mjs`);
    const imported = await import(pathToFileURL(modulePath).href);
    if (!Array.isArray(imported.__iconNode)) {
      throw new Error(`${icon.name} does not export a Lucide __iconNode array.`);
    }
    bodies.set(icon.name, imported.__iconNode.map((node) => serializeNode(node, icon.name)).join(""));
  }
  return bodies;
}

function buildRuntimeManifest(runtime, bodies, generatedAt) {
  const icons = runtime.icons.map((icon) => ({
    name: icon.name,
    core: icon.core,
    deprecated: icon.deprecated,
    assetSha256: sha256(iconMarkup(icon.name, bodies.get(icon.name))),
    rendererSupport: { ...RENDERER_SUPPORT },
  }));
  const manifestIdentity = {
    iconCatalogVersion: runtime.iconCatalogVersion,
    lucide: {
      package: runtime.lucide.package,
      version: runtime.lucide.version,
      commit: runtime.lucide.commit,
      license: runtime.lucide.license,
    },
    icons,
  };
  return {
    schemaVersion: "icon-runtime-manifest-v0",
    source: SOURCE,
    generator: GENERATOR,
    generatedAt,
    ...manifestIdentity,
    manifestHash: sha256(JSON.stringify(stableValue(manifestIdentity))),
    rendererCoverage: {
      web: icons.filter((icon) => icon.rendererSupport.web).length,
      compose: icons.filter((icon) => icon.rendererSupport.compose).length,
      swiftui: icons.filter((icon) => icon.rendererSupport.swiftui).length,
    },
  };
}

function buildAssets(runtime, bodies, manifest) {
  return {
    schemaVersion: "icon-assets-v0",
    source: SOURCE,
    generator: GENERATOR,
    iconCatalogVersion: manifest.iconCatalogVersion,
    manifestHash: manifest.manifestHash,
    lucide: manifest.lucide,
    // `markup` is the asset `assetSha256` names; `lucideName` is the Lucide glyph it draws.
    icons: runtime.icons.map((icon) => ({
      name: icon.name,
      lucideName: icon.lucideName,
      core: icon.core,
      markup: iconMarkup(icon.name, bodies.get(icon.name)),
    })),
  };
}

async function readJson(path) {
  return existsSync(path) ? JSON.parse(await readFile(path, "utf8")) : null;
}

async function main() {
  const check = process.argv.includes("--check");
  const runtime = await loadRuntimeIcons();
  const bodies = await iconBodies(runtime);
  const previous = await readJson(MANIFEST_PATH);
  const manifest = buildRuntimeManifest(runtime, bodies, new Date().toISOString());
  const unchanged = previous !== null
    && JSON.stringify({ ...previous, generatedAt: null }) === JSON.stringify({ ...manifest, generatedAt: null });
  // An export whose content did not change keeps its timestamp, so re-running is byte-stable.
  if (unchanged) manifest.generatedAt = previous.generatedAt;
  const assets = buildAssets(runtime, bodies, manifest);
  const outputs = [
    [MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`],
    [ASSETS_PATH, `${JSON.stringify(assets, null, 2)}\n`],
  ];

  if (check) {
    const stale = [];
    for (const [path, content] of outputs) {
      const existing = existsSync(path) ? await readFile(path, "utf8") : null;
      if (existing !== content) stale.push(relative(REPO_ROOT, path));
    }
    if (stale.length) {
      throw new Error(`${stale.join(", ")} stale; run node ui-foundation/surface/scripts/catalog-icons.mjs`);
    }
    console.log(`[catalog-icons] checked ${runtime.icons.length} runtime icons`);
    return;
  }
  for (const [path, content] of outputs) await writeFile(path, content, "utf8");
  console.log(
    `[catalog-icons] wrote ${runtime.icons.length} runtime icons / hash ${manifest.manifestHash.slice(0, 12)}`,
  );
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : null;
if (invokedPath === import.meta.url) await main();
