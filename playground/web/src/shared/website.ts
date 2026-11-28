/*
 * The public website (littlepress.ai), which the app links back to: the logo leads to its home
 * page. Its address is written in at build time.
 */

/** The website's address. */
export const websiteUrl: string = import.meta.env?.VITE_LITTLEPRESS_WEBSITE_URL ?? "http://localhost:5176";

/** The website's home page in the interface language. */
export function websiteHome(url: string, language: "zh" | "en"): string {
  return `${url.replace(/\/+$/, "")}/${language === "zh" ? "zh-Hans" : "en"}`;
}
