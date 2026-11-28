import { useUiText } from "../../shared/useInterfaceLanguage";
import { MenuSelect } from "../MenuSelect";
import { SettingField } from "./options/RunSettings";

/** The list entry for "no override"; the page keeps it as an empty string. */
const resultTheme = "result";

/** Only changes the Web renderer override; never changes a generation request. */
export function PreviewTheme({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const t = useUiText();
  const label = t("Web theme", "Web 主题");
  return (
    <SettingField label={label}>
      <MenuSelect
        label={label}
        value={value || resultTheme}
        placeholder={t("Use the result's theme", "使用结果中的主题")}
        onChange={(next) => onChange(next === resultTheme ? "" : next)}
        items={[
          { value: resultTheme, label: t("Use the result's theme", "使用结果中的主题") },
          { value: "neutral", label: t("Neutral", "中性") },
          { value: "minimal", label: t("Minimal", "极简") },
          { value: "system", label: t("System", "系统风格") },
          { value: "m3", label: t("Tonal", "色调风格") },
          { value: "editorial", label: t("Editorial", "编辑风格") },
        ]}
      />
    </SettingField>
  );
}
