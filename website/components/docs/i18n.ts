import { defineI18n } from "fumadocs-core/i18n";

/**
 * Bilingual docs under content/docs/en and content/docs/zh-Hans,
 * served at /en/docs/... and /zh-Hans/docs/...
 */
export const docsI18n = defineI18n({
  defaultLanguage: "en",
  languages: ["en", "zh-Hans"],
  parser: "dir",
  hideLocale: "never",
});
