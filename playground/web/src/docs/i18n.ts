import { defineI18n } from "fumadocs-core/i18n";

/**
 * The docs are English-only under content/docs/en, served at /docs/... without a locale prefix.
 */
export const docsI18n = defineI18n({
  defaultLanguage: "en",
  languages: ["en"],
  parser: "dir",
  hideLocale: "always",
});
