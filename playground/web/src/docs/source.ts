import { loader, type InferPageType } from "fumadocs-core/source";
import { metaSchema, pageSchema } from "fumadocs-core/source/schema";
import { defineDocs } from "fumadocs-mdx/macro";
import { docsI18n } from "./i18n";

/*
 * The integration docs, compiled from content/docs/en by Fumadocs' MDX compiler
 * (fumadocs-mdx/vite in vite.config.ts) and read through its loader. Pages live at /docs/...,
 * for example /docs/report/quickstart.
 */

const docs = defineDocs({
  dir: "content/docs",
  docs: {
    schema: pageSchema,
    // Keeps each page's Markdown, so "Copy Markdown" can hand it to an AI coding assistant.
    postprocess: { includeProcessedMarkdown: true },
  },
  meta: { schema: metaSchema },
});

export const docsHome = "/docs";

export const docsSource = loader({
  baseUrl: docsHome,
  source: docs.toFumadocsSource(),
  i18n: docsI18n,
});

export type DocsPage = InferPageType<typeof docsSource>;
