/** Keep local workspace changes inside the main application. */
export function navigateWorkspace(path: string) {
  const url = new URL(path, window.location.href);
  if (url.href === window.location.href) return;
  if (url.origin !== window.location.origin) {
    window.location.assign(url);
    return;
  }
  window.history.pushState({}, "", url);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
