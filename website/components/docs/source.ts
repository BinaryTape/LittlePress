import { loader, type InferPageType } from "fumadocs-core/source";
import { metaSchema, pageSchema } from "fumadocs-core/source/schema";
import { defineDocs } from "fumadocs-mdx/macro";
import { docsI18n } from "./i18n";

const docs = defineDocs({
  dir: "content/docs",
  docs: {
    schema: pageSchema,
    postprocess: { includeProcessedMarkdown: true },
  },
  meta: { schema: metaSchema },
});

export const docsBaseUrl = "/docs";

export const docsSource = loader({
  baseUrl: docsBaseUrl,
  source: docs.toFumadocsSource(),
  i18n: docsI18n,
});

export type DocsPage = InferPageType<typeof docsSource>;
