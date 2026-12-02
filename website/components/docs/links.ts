/**
 * Resolves the folder relative links (`./api.mdx#errors`) are looked up from inside Fumadocs.
 */
export function relativeLinkDir(page: { path: string; locale?: string }): string {
  const path =
    page.locale && page.path.startsWith(`${page.locale}/`)
      ? page.path.slice(page.locale.length + 1)
      : page.path;
  return path.split("/").slice(0, -1).join("/");
}
