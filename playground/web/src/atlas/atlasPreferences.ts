import { normalizePreviewLanguage, type Language } from "@littlepress/atlas-lab/locale";
import { normalizeGroupMode, type GroupMode } from "@littlepress/atlas-lab/browse-navigation";
import { useCallback, useState } from "react";

/** The five style packs, in the order the switch shows them. */
export const PACKS = [
  { key: "neutral", label: "Neutral" },
  { key: "editorial", label: "Editorial" },
  { key: "minimal", label: "Minimal" },
  { key: "system", label: "System" },
  { key: "m3", label: "Tonal" },
] as const;
export type PackKey = (typeof PACKS)[number]["key"];
export type PreviewMode = "light" | "dark";
export type Device = "phone" | "tablet";

/**
 * How the reader likes the previews drawn: style pack, light or dark, preview language,
 * device and how lists are grouped. Per-viewer conveniences, kept in this browser under the
 * keys the Atlas Lab used (`lp-pack`, `lp-mode`, `lp-lang`, `lp-device`, `lp-group`), never in
 * the URL. When the browser blocks site storage even reading throws; the defaults apply and
 * a change still holds for this visit.
 */
export type AtlasPreferences = {
  pack: PackKey;
  mode: PreviewMode;
  lang: Language;
  device: Device;
  group: GroupMode;
};

const STORAGE_KEYS: Record<keyof AtlasPreferences, string> = {
  pack: "lp-pack",
  mode: "lp-mode",
  lang: "lp-lang",
  device: "lp-device",
  group: "lp-group",
};

function readStored(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}

function writeStored(key: string, value: string) {
  try { window.localStorage.setItem(key, value); } catch { /* keep the in-memory choice */ }
}

function initial(): AtlasPreferences {
  const pack = readStored(STORAGE_KEYS.pack);
  return {
    pack: PACKS.some((entry) => entry.key === pack) ? pack as PackKey : "neutral",
    mode: readStored(STORAGE_KEYS.mode) === "dark" ? "dark" : "light",
    lang: normalizePreviewLanguage(readStored(STORAGE_KEYS.lang)),
    device: readStored(STORAGE_KEYS.device) === "tablet" ? "tablet" : "phone",
    group: normalizeGroupMode(readStored(STORAGE_KEYS.group)),
  };
}

export function useAtlasPreferences(): [AtlasPreferences, <K extends keyof AtlasPreferences>(key: K, value: AtlasPreferences[K]) => void] {
  const [preferences, setPreferences] = useState(initial);
  const set = useCallback(<K extends keyof AtlasPreferences>(key: K, value: AtlasPreferences[K]) => {
    writeStored(STORAGE_KEYS[key], value);
    setPreferences((current) => ({ ...current, [key]: value }));
  }, []);
  return [preferences, set];
}
