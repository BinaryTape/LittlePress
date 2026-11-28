import { useEffect, useSyncExternalStore } from "react";
import { resolvesDark, workspacePreferences, type Appearance } from "./workspacePreferences";

export function useAppearance(): Appearance {
  return useSyncExternalStore(workspacePreferences.subscribe, workspacePreferences.getSnapshot, workspacePreferences.getSnapshot).appearance;
}

/**
 * Keeps `dark` on <html> (the dark design variables in styles/tailwind.css and Tailwind's `dark:`
 * variant) in step with Settings → Appearance and, while that follows the system, with the system.
 * index.html sets the class once before the first paint, so a dark page does not flash white.
 * Previews in shadow roots keep their own colours either way.
 */
export function useAppearanceClass(): void {
  const appearance = useAppearance();
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => document.documentElement.classList.toggle("dark", resolvesDark(appearance, media.matches));
    apply();
    if (appearance !== "system") return;
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [appearance]);
}
