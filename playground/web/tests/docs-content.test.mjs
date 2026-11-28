// Checks on the docs pages that the build itself does not make:
// - The build does not fail on a broken link between pages, so each `./page.mdx#anchor` link must
//   point to an existing page and, when it has one, to a heading anchor on that page.
// - The LangChain TSX sample compiles and dispatches one invocation with an explicit outcome.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import ts from "typescript";
import { loader } from "fumadocs-core/source";
import { docsI18n } from "../src/docs/i18n.ts";
import { relativeLinkDir } from "../src/docs/links.ts";

const content = fileURLToPath(new URL("../content/docs", import.meta.url));
const languages = ["en"];

function files(dir) {
  return readdirSync(dir, { recursive: true })
    .filter((file) => /\.(mdx|json)$/.test(file))
    .sort();
}

const anchorsOf = (text) => [...text.matchAll(/^#{2,6} .*\[#([a-z0-9-]+)\]$/gm)].map((match) => match[1]);
const linksOf = (text) => [...text.matchAll(/\]\((\.\.?\/[^)\s]+)\)/g)].map((match) => match[1]);

const english = join(content, "en");
const pages = files(english).filter((file) => file.endsWith(".mdx"));

test("docs are English-only", () => {
  assert.deepEqual(
    readdirSync(content).filter((name) => !name.startsWith(".")).sort(),
    ["en"],
  );
  assert.ok(pages.length > 0);
});

for (const language of languages) {
  test(`every link between ${language} pages reaches a page and heading that exist`, () => {
    const broken = [];
    for (const page of pages) {
      const file = join(content, language, page);
      for (const link of linksOf(readFileSync(file, "utf8"))) {
        const [path, anchor] = link.split("#");
        const target = join(dirname(file), path);
        if (!existsSync(target)) broken.push(`${page}: ${link} (no such page)`);
        else if (anchor && !anchorsOf(readFileSync(target, "utf8")).includes(anchor)) {
          broken.push(`${page}: ${link} (no such heading)`);
        }
      }
    }
    assert.deepEqual(broken, []);
  });
}

// The same lookup the docs page makes for a link written as a file (src/docs/mdx.tsx): through the
// installed Fumadocs loader, from the page's folder (src/docs/links.ts), in the page's language.
// That the target file exists does not prove the link becomes a page address.
test("relative document links become page addresses, in the same language", () => {
  const source = loader({
    baseUrl: "/docs",
    i18n: docsI18n,
    source: {
      files: languages.flatMap((language) => pages.map((page) => ({
        type: "page",
        path: language + "/" + page,
        data: { title: page },
      }))),
    },
  });
  const slugsOf = (path) => path.replace(/\.mdx$/, "").replace(/(?:^|\/)index$/, "").split("/").filter(Boolean);

  for (const language of languages) {
    for (const path of pages) {
      const page = source.getPage(slugsOf(path), language);
      assert.ok(page, language + "/" + path);
      for (const href of linksOf(readFileSync(join(content, language, path), "utf8"))) {
        const [target, anchor] = href.split("#");
        const found = source.getPageByHref(href, { dir: relativeLinkDir(page), language });
        assert.ok(found, language + "/" + path + ": " + href);
        // Addresses never carry the language: the interface language picks the page.
        assert.equal(found.page.url, "/docs/" + slugsOf(join(dirname(path), target)).join("/"), language + "/" + path + ": " + href);
        assert.equal(found.page.locale, language);
        assert.equal(found.hash, anchor, language + "/" + path + ": " + href);
      }
    }
    // A page directly in the version folder still finds its neighbours.
    const quickstart = source.getPage(["report", "quickstart"], language);
    assert.equal(source.getPageByHref("./index.mdx#next", { dir: relativeLinkDir(quickstart), language })?.page.url, "/docs/report");
    assert.equal(relativeLinkDir({ path: "report/quickstart.mdx" }), "report");
    assert.equal(relativeLinkDir({ path: language + "/report/quickstart.mdx", locale: language }), "report");
  }
});

const require = createRequire(import.meta.url);

function langchainSample(language, languageTag) {
  const text = readFileSync(join(content, language, "report/langchain.mdx"), "utf8");
  return [...text.matchAll(/^```(\S+)([^\n]*)\n([\s\S]*?)^```$/gm)]
    .find((match) => match[1] === languageTag && (languageTag === "tsx" || match[2].includes('title="taps.py"')))[3];
}

function compilePage(language) {
  const code = langchainSample(language, "tsx");
  const imports = code.includes("import ") ? "" : 'import { A2uiSurface } from "@littlepress/renderer-web/react";\nimport { readA2uiSurfaceState } from "@littlepress/renderer-web";\n';
  const source = `${imports}${code.replace("<A2uiSurface", "const page = <A2uiSurface")};`;
  const file = fileURLToPath(new URL(`./langchain-doc-${language}.tsx`, import.meta.url));
  const configFile = fileURLToPath(new URL("../tsconfig.json", import.meta.url));
  const config = ts.readConfigFile(configFile, ts.sys.readFile);
  const options = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(configFile)).options;
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, ...args) => name === file
    ? ts.createSourceFile(name, `declare const card: { artifact: Parameters<typeof readA2uiSurfaceState>[0] };\n${source}`, options.target, true, ts.ScriptKind.TSX)
    : getSourceFile(name, ...args);
  const program = ts.createProgram([file], options, host);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  assert.equal(diagnostics.length, 0, ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCanonicalFileName: (name) => name, getCurrentDirectory: () => process.cwd(), getNewLine: () => "\n",
  }));
  const output = ts.transpileModule(source, { compilerOptions: { ...options, noEmit: false, module: ts.ModuleKind.CommonJS } }).outputText;
  return Function("require", "exports", "card", `${output}\nreturn page.props.actionHandler;`)((name) => {
    if (name === "@littlepress/renderer-web/react") return { A2uiSurface: () => null };
    if (name === "@littlepress/renderer-web") return { readA2uiSurfaceState: () => null };
    return require(name);
  }, {}, { artifact: {} });
}

for (const language of languages) {
  test(`${language}: the LangChain page compiles and sends one invocation with an explicit business outcome`, async () => {
    const handler = compilePage(language);
    assert.equal(handler.canHandle({ kind: "event", name: "campaign.budget.raise" }), true);
    assert.equal(handler.canHandle({ kind: "event", name: "other.action" }), false);
    assert.equal(handler.canHandle({ kind: "client", name: "campaign.budget.raise" }), false);
    const action = { surfaceId: "surface.1", name: "campaign.budget.raise", payload: { campaign_id: "c1" }, itemId: "row.1" };
    const originalFetch = globalThis.fetch;
    const calls = [];
    let response;
    globalThis.fetch = async (...args) => { calls.push(args); return response; };
    try {
      for (const outcome of [
        { status: "succeeded", message: "Budget updated." },
        { status: "failed", code: "refused", message: "Budget unchanged.", retryable: false },
        { status: "cancelled" }, { status: "unknown" },
      ]) {
        response = Response.json({ outcome, status: "failed" });
        assert.deepEqual(await handler.execute({ id: "invocation.1", action }), outcome);
        const [url, request] = calls.at(-1);
        assert.equal(url, "/api/chat/taps");
        assert.equal(request.method, "POST");
        assert.deepEqual(JSON.parse(request.body), { invocation_id: "invocation.1", surface_id: action.surfaceId, action_name: action.name, payload: action.payload, item_id: action.itemId });
      }
      response = Response.json({ status: "ready", artifact: {} });
      assert.deepEqual(await handler.execute({ id: "invocation.2", action }), { status: "unknown" });
      response = Response.json({ outcome: { status: "succeeded", message: "Ignored." } }, { status: 401 });
      assert.deepEqual(await handler.execute({ id: "invocation.3", action }), { status: "unknown" });
      globalThis.fetch = async () => { throw new TypeError("connection lost"); };
      await assert.rejects(handler.execute({ id: "invocation.4", action }), /connection lost/);
      assert.equal(calls.length, 6, "each execution sends exactly one POST without redispatch");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
}
