import { useCallback, useSyncExternalStore } from "react";
import { workspacePreferences } from "./workspacePreferences";

export function useInterfaceLanguage() {
  return useSyncExternalStore(workspacePreferences.subscribe, workspacePreferences.getSnapshot, workspacePreferences.getSnapshot).interfaceLanguage;
}
export function useUiText() {
  const language = useInterfaceLanguage();
  return useCallback((english: string, chinese: string) => language === "zh" ? chinese : english, [language]);
}
