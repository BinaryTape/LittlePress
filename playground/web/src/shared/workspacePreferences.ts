export type InterfaceLanguage = "zh" | "en";
/** How the tool's own page is coloured: like the system, or always light or always dark. */
export type Appearance = "system" | "light" | "dark";
export type WorkspacePreferences = Readonly<{ version: 1; interfaceLanguage: InterfaceLanguage; appearance: Appearance }>;
export const WORKSPACE_PREFERENCES_KEY = "lp-workspace-preferences-v1";
const appearances: readonly string[] = ["system", "light", "dark"];

/** Whether the page is drawn dark: the saved choice, or the system's while it follows the system. */
export function resolvesDark(appearance: Appearance, systemDark: boolean): boolean {
  return appearance === "dark" || (appearance === "system" && systemDark);
}

export function parseWorkspacePreferences(value: unknown): WorkspacePreferences | undefined {
  if (!value || typeof value !== "object") return;
  const record = value as Partial<WorkspacePreferences>;
  if (record.version !== 1 || !["zh", "en"].includes(record.interfaceLanguage ?? "")) return;
  // A record saved before Appearance existed has none and follows the system.
  const appearance = appearances.includes(record.appearance ?? "") ? record.appearance! : "system";
  return { version: 1, interfaceLanguage: record.interfaceLanguage!, appearance };
}

/** The host owns interface preferences. Preview languages belong to their respective tools. */
export function createWorkspacePreferences(options: {
  initialLanguage: InterfaceLanguage;
  storage?: Pick<Storage, "getItem" | "setItem">;
}) {
  const fallback: WorkspacePreferences = { version: 1, interfaceLanguage: options.initialLanguage, appearance: "system" };
  let snapshot = fallback;
  try { snapshot = parseWorkspacePreferences(JSON.parse(options.storage?.getItem(WORKSPACE_PREFERENCES_KEY) ?? "null")) ?? fallback; } catch { /* Use memory when storage is unavailable. */ }
  const listeners = new Set<() => void>();
  function update(next: WorkspacePreferences) {
    if (next.interfaceLanguage === snapshot.interfaceLanguage && next.appearance === snapshot.appearance) return;
    snapshot = next;
    for (const listener of listeners) listener();
  }
  function save(next: WorkspacePreferences | undefined) {
    if (!next) return;
    try { options.storage?.setItem(WORKSPACE_PREFERENCES_KEY, JSON.stringify(next)); } catch { /* The setting still works for this session. */ }
    update(next);
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    setInterfaceLanguage(language: InterfaceLanguage) {
      save(parseWorkspacePreferences({ ...snapshot, interfaceLanguage: language }));
    },
    setAppearance(appearance: Appearance) {
      if (appearances.includes(appearance)) save({ ...snapshot, appearance });
    },
    receiveStorage(value: string | null) {
      try { update(value === null ? fallback : parseWorkspacePreferences(JSON.parse(value)) ?? snapshot); } catch { /* Ignore malformed external data. */ }
    },
  };
}

function browserStorage() {
  try { return window.localStorage; } catch { return undefined; }
}
const preferenceStorage = typeof window !== "undefined" ? browserStorage() : undefined;
export const workspacePreferences = createWorkspacePreferences({
  initialLanguage: typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en",
  storage: preferenceStorage,
});
if (typeof window !== "undefined") {
  window.addEventListener("storage", event => {
    if (!preferenceStorage || event.storageArea !== preferenceStorage) return;
    if (event.key === WORKSPACE_PREFERENCES_KEY || event.key === null) workspacePreferences.receiveStorage(event.newValue);
  });
}
