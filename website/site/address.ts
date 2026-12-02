/**
 * What the dev server does with a request address (vite.config.ts): `/` forwards to `/en` with
 * its query kept whole; `/docs` forwards to `/en/docs` when docs routes are present; a page path
 * (trailing slash ignored) is drawn; anything else is left to Vite's static files, and then a 404.
 */
export type Answer = { redirect: string } | { page: string } | null;

export function answerFor(url: string, pagePaths: readonly string[]): Answer {
  const mark = url.indexOf("?");
  const rawPath = mark < 0 ? url : url.slice(0, mark);
  const query = mark < 0 ? "" : url.slice(mark + 1);
  const path = rawPath.replace(/\/+$/, "") || "/";
  if (path === "/") return { redirect: query ? `/en?${query}` : "/en" };
  if (path === "/docs" && pagePaths.includes("/en/docs")) {
    return { redirect: query ? `/en/docs?${query}` : "/en/docs" };
  }
  return pagePaths.includes(path) ? { page: path } : null;
}
