import type { RefObject } from "react";
import { KeyRound, Languages, Settings, X } from "lucide-react";
import { cn } from "cn";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { useInterfaceLanguage, useUiText } from "./useInterfaceLanguage";
import { useAppearance } from "./appearance";
import { ApiKeySettings, ApiKeysMissingDot } from "./ApiKeySettings";
import { workspacePreferences, type Appearance, type InterfaceLanguage } from "./workspacePreferences";

/** A row at the foot of the narrow window's menu, where Settings sits. */
const menuRowClass = "flex min-h-11 w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-sm text-ink-soft hover:bg-muted";

/** The Settings row at the foot of the narrow window's menu (shared/WorkspaceChrome.tsx). */
export function WorkspaceSettingsButton({ onClick }: { onClick: () => void }) {
  const t = useUiText();
  return (
    <button type="button" className={`workspace-settings-trigger ${menuRowClass}`} onClick={onClick} aria-haspopup="dialog">
      <Settings size={18} aria-hidden="true" />
      <span>{t("Settings", "设置")}</span>
    </button>
  );
}

export type SettingsSection = "general" | "keys";

const sectionClass = "flex min-h-11 w-full items-center gap-2.5 rounded-[9px] p-3 text-left text-sm font-medium hover:bg-border aria-[current=true]:bg-border narrow:min-h-11 narrow:w-auto narrow:px-3 narrow:py-2";

/**
 * The global Settings dialog (shadcn/ui Dialog on Base UI): a modal that keeps focus inside and
 * closes on Escape or a click outside. It opens from the Settings icon at the foot of the wide
 * window's rail, or from the narrow window's menu, which is closed by the time the dialog closes;
 * `returnFocus` is that icon or the menu button.
 */
export function WorkspaceSettings({ open, onOpenChange, returnFocus, section, onSectionChange }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocus: RefObject<HTMLButtonElement | null>;
  section: SettingsSection;
  onSectionChange: (section: SettingsSection) => void;
}) {
  const t = useUiText();
  const language = useInterfaceLanguage();
  const appearance = useAppearance();
  const sections: { id: SettingsSection; icon: typeof Settings; label: string }[] = [
    { id: "general", icon: Settings, label: t("General", "通用") },
    { id: "keys", icon: KeyRound, label: t("Model keys", "模型 key") },
  ];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        finalFocus={returnFocus}
        className="block max-h-[calc(100dvh-32px)] w-[min(760px,calc(100vw-32px))] max-w-none overflow-auto rounded-[20px] p-0 ring-input sm:max-w-none"
      >
        <div className="grid min-h-[420px] grid-cols-[190px_minmax(0,1fr)] narrow:min-h-0 narrow:grid-cols-1">
          <aside className="bg-page px-3 py-4 border-r border-border narrow:flex narrow:items-center narrow:gap-3 narrow:border-r-0 narrow:border-b narrow:px-3 narrow:py-2">
            <DialogClose
              className="workspace-settings-close grid size-11 place-items-center rounded-[9px] hover:bg-border"
              aria-label={t("Close settings", "关闭设置")}
            >
              <X size={22} aria-hidden="true" />
            </DialogClose>
            <nav className="mt-5 grid gap-1 narrow:m-0 narrow:flex" aria-label={t("Settings sections", "设置分区")}>
              {sections.map(({ id, icon: Icon, label }) => (
                <button key={id} type="button" className={cn("workspace-settings-section", sectionClass)} aria-current={id === section ? "true" : undefined} onClick={() => onSectionChange(id)}>
                  <Icon size={18} aria-hidden="true" />{label}{id === "keys" ? <ApiKeysMissingDot /> : null}
                </button>
              ))}
            </nav>
          </aside>
          <section className="min-w-0 p-8 narrow:p-6">
            <DialogTitle className="mb-6 text-2xl font-medium tracking-tight">{section === "keys" ? t("Model keys", "模型 key") : t("Settings", "设置")}</DialogTitle>
            {section === "keys" ? <ApiKeySettings /> : <>
            <div className="flex min-h-20 items-center justify-between gap-4 border-t border-border py-3">
              <label htmlFor="workspace-interface-language" className="flex min-w-0 items-center gap-2.5 text-[15px] leading-normal">
                <Languages size={18} aria-hidden="true" className="shrink-0" />{t("Interface language", "界面语言")}
              </label>
              <NativeSelect
                id="workspace-interface-language"
                className="w-[148px] max-w-[55%]"
                value={language}
                onChange={(event) => workspacePreferences.setInterfaceLanguage(event.target.value as InterfaceLanguage)}
              >
                <NativeSelectOption value="zh" lang="zh-Hans">简体中文</NativeSelectOption>
                <NativeSelectOption value="en" lang="en">English</NativeSelectOption>
              </NativeSelect>
            </div>
            <p className="mb-6 text-xs leading-relaxed text-muted-foreground">{t("Used across your workspaces. Preview language stays separate.", "所有工作区共用此设置，预览语言单独选择。")}</p>
            <div className="flex min-h-20 items-center justify-between gap-4 border-t border-border py-3">
              <label htmlFor="workspace-appearance" className="flex min-w-0 items-center gap-2.5 text-[15px] leading-normal">{t("Appearance", "外观")}</label>
              <NativeSelect
                id="workspace-appearance"
                className="w-[148px] max-w-[55%]"
                value={appearance}
                onChange={(event) => workspacePreferences.setAppearance(event.target.value as Appearance)}
              >
                <NativeSelectOption value="system">{t("System", "跟随系统")}</NativeSelectOption>
                <NativeSelectOption value="light">{t("Light", "浅色")}</NativeSelectOption>
                <NativeSelectOption value="dark">{t("Dark", "深色")}</NativeSelectOption>
              </NativeSelect>
            </div>
            <p className="mb-6 text-xs leading-relaxed text-muted-foreground">{t("Used across your workspaces. Component previews keep their own colors.", "所有工作区共用此设置，组件预览保持自己的颜色。")}</p>
            <small className="mt-10 block text-xs leading-relaxed text-muted-foreground">{t("Saved in this browser only.", "设置仅保存在此浏览器中。")}</small>
            </>}
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
