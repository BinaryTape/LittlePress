import { publicEnv } from "./env.ts";

/**
 * The website's public address, such as https://littlepress.ai, written in at build time
 * (`PUBLIC_LITTLEPRESS_SITE_URL`, set by the hosted release build). A build without it is a
 * local or private copy (an on-premises install, a rehearsal) that search engines should not list.
 */
export function publicSiteUrl(value: string | undefined = publicEnv.PUBLIC_LITTLEPRESS_SITE_URL): string | null {
  const trimmed = value?.trim().replace(/\/+$/, "");
  return trimmed && /^https?:\/\/[^/]+$/.test(trimmed) ? trimmed : null;
}
