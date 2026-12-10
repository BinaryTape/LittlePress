import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loader } from "fumadocs-core/source";
import { docsI18n } from "../components/docs/i18n.ts";
import { relativeLinkDir } from "../components/docs/links.ts";

const contentRoot = fileURLToPath(new URL("../content/docs", import.meta.url));
const languages = ["en", "zh-Hans"];

const mdxFiles = (lang) =>
  readdirSync(join(contentRoot, lang), { recursive: true })
    .map((f) => String(f).replace(/\\/g, "/"))
    .filter((f) => f.endsWith(".mdx"))
    .sort();

const anchorsOf = (text) => [...text.matchAll(/^#{2,6} .*\[#([a-z0-9-]+)\]$/gm)].map((m) => m[1]);
const linksOf = (text) => [...text.matchAll(/\]\((\.\.?\/[^)\s]+)\)/g)].map((m) => m[1]);
const slugsOf = (rel) => rel.replace(/\.mdx$/, "").replace(/(?:^|\/)index$/, "").split("/").filter(Boolean);

test("English and Chinese docs have exact page slug parity", () => {
  const enPages = mdxFiles("en");
  const zhPages = mdxFiles("zh-Hans");
  assert.ok(enPages.length >= 10);
  assert.deepEqual(zhPages, enPages);
});

for (const lang of languages) {
  test(`all relative links and heading anchors in ${lang} docs resolve cleanly`, () => {
    const pages = mdxFiles(lang);
    const broken = [];
    for (const rel of pages) {
      const full = join(contentRoot, lang, rel);
      for (const link of linksOf(readFileSync(full, "utf8"))) {
        const [targetPath, anchor] = link.split("#");
        const resolved = join(dirname(full), targetPath);
        if (!existsSync(resolved)) broken.push(`${lang}/${rel}: ${link} (missing file)`);
        else if (anchor && !anchorsOf(readFileSync(resolved, "utf8")).includes(anchor)) {
          broken.push(`${lang}/${rel}: ${link} (missing anchor #${anchor})`);
        }
      }
    }
    assert.deepEqual(broken, []);

    const source = loader({
      baseUrl: "/docs",
      i18n: docsI18n,
      source: {
        files: pages.map((rel) => ({
          type: "page",
          path: `${lang}/${rel}`,
          data: { title: rel },
        })),
      },
    });
    for (const rel of pages) {
      const page = source.getPage(slugsOf(rel), lang);
      assert.ok(page, `${lang}/${rel}`);
      for (const href of linksOf(readFileSync(join(contentRoot, lang, rel), "utf8"))) {
        const found = source.getPageByHref(href, { dir: relativeLinkDir(page), language: lang });
        assert.ok(found, `${lang}/${rel} -> ${href}`);
        assert.equal(found.page.locale, lang);
        assert.ok(found.page.url.startsWith(`/${lang}/docs`));
      }
    }
  });
}
