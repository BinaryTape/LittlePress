// The site's languages: every page is written in both. Each address starts with one: /en, /zh-Hans.
export const languageNames = {
  en: "English",
  "zh-Hans": "简体中文",
} as const;

export const languages = Object.keys(languageNames) as (keyof typeof languageNames)[];
