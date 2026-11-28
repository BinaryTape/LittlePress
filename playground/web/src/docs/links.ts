/**
 * The folder a page's relative links (`./api.mdx#errors`) are resolved from. Fumadocs 16.15.15
 * keeps the language folder in a page's path but looks pages up without it.
 */
export function relativeLinkDir(page: { path: string; locale?: string }): string {
  const path = page.locale && page.path.startsWith(`${page.locale}/`) ? page.path.slice(page.locale.length + 1) : page.path;
  return path.split("/").slice(0, -1).join("/");
}
