import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useUiText } from "../shared/useInterfaceLanguage";
import { modelIdName, modelShortName, type ServiceModelChoice, type ServiceModelsFailure, type ServiceModelsState } from "./flow/serviceModels.ts";
import { MenuSelect, type MenuSelectItem } from "./MenuSelect";
import { SettingField } from "./flow/options/RunSettings";

type Translate = ReturnType<typeof useUiText>;

/**
 * Why a failed catalog read leaves no choice, in a few words and a sentence. It is an environment
 * problem, not a failed run: the reason and the endpoint sit in the Run settings, and the composer
 * only says that sending is unavailable. Every failure a retry can fix offers a retry.
 */
function failureText(failure: ServiceModelsFailure, t: Translate) {
  if (failure.reason === "unreachable") {
    return {
      title: t("Generation service unreachable", "无法连接生成服务"),
      detail: t(
        "The Playground sends every card here. Start the local service, then try again.",
        "卡片生成要经过这个服务。请先启动本地服务，再重试。",
      ),
    };
  }
  if (failure.reason === "http") {
    return {
      title: t("Generation service is not ready", "生成服务尚未就绪"),
      detail: t(
        "The service answered with an error instead of the model list.",
        "服务有响应，但返回了错误，没有给出模型清单。",
      ),
    };
  }
  return {
    title: t("Model list unreadable", "模型清单无法识别"),
    detail: t(
      "The service answered with something this page cannot read.",
      "服务有响应，但内容不是这个页面能识别的东西。",
    ),
  };
}

function failureTag(failure: ServiceModelsFailure, t: Translate) {
  return failure.reason === "http" && failure.status !== undefined
    ? `HTTP ${failure.status} · ${failure.endpoint}`
    : t(`no response · ${failure.endpoint}`, `无响应 · ${failure.endpoint}`);
}

const noModels = (t: Translate) => t("No models configured", "此部署未配置模型");

/**
 * Why the model list keeps the next run from starting (it could not be read, or it is empty), for
 * the line above the composer, or null. The details and any retry are in the Run settings, so the
 * Options button gets the dot.
 */
export function modelCatalogProblem(state: ServiceModelsState, t: Translate): string | null {
  if (state.kind === "error") {
    return t(`${failureText(state.failure, t).title}. Details are in Options.`, `${failureText(state.failure, t).title}，详情见“选项”。`);
  }
  if (state.kind === "ready" && state.engine === "live" && state.models.length === 0) {
    return t(`${noModels(t)}. Details are in Options.`, `${noModels(t)}，详情见“选项”。`);
  }
  return null;
}

/**
 * Why the chosen model keeps the next run from starting (it has left the list, or there is no
 * default and nothing is chosen), for the line above the composer, or null. The model menu in the
 * composer row fixes it, so the menu is drawn as an error instead of putting a dot on Options.
 */
export function modelChoiceProblem(state: ServiceModelsState, value: ServiceModelChoice, product: "widget" | "report", t: Translate): string | null {
  if (state.kind !== "ready" || state.engine === "offline" || state.models.length === 0) return null;
  if (value !== null && !state.models.some((entry) => entry.id === value)) {
    return t("The selected model is no longer available. Choose again before running.", "所选模型已不可用，请重新选择后再运行。");
  }
  if (value === null && state.defaults[product] === null) return t("Choose a model to run.", "请先选择模型。");
  return null;
}

/** A model-list problem in the Run settings: what is wrong, why, and a retry when one can help. */
function ModelProblem({ title, detail, tag, onRetry, disabled, t }: {
  title: string; detail: string; tag?: string; onRetry?: () => void; disabled: boolean; t: Translate;
}) {
  return (
    <div className="model-problem grid gap-2 rounded-lg border border-error-border bg-error-surface p-3" role="alert">
      <strong className="flex items-center gap-1.5 text-sm font-semibold text-error">
        <TriangleAlert size={14} aria-hidden="true" className="flex-none" />
        {title}
      </strong>
      <small className="text-xs leading-normal text-muted-foreground">{detail}</small>
      {tag ? <code className="rounded-md bg-background px-2 py-1.5 font-mono text-[11px] leading-relaxed break-all">{tag}</code> : null}
      {onRetry ? (
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" className="h-9 narrow:h-11" disabled={disabled} onClick={onRetry}>{t("Retry", "重试")}</Button>
          <span className="text-[11px] text-muted-foreground">./scripts/dev.sh</span>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The model list's problem in the Run settings of the Options panel: why it could not be read,
 * the endpoint and a retry, or that the deployment has no models. Nothing shows while the list
 * is fine; the model itself is chosen in the composer (`ComposerModel`).
 */
export function ModelCatalogProblem({ state, onRetry, disabled = false }: {
  state: ServiceModelsState; onRetry: () => void; disabled?: boolean;
}) {
  const t = useUiText();
  let body;
  if (state.kind === "error") {
    const { title, detail } = failureText(state.failure, t);
    body = <ModelProblem title={title} detail={detail} tag={failureTag(state.failure, t)} onRetry={onRetry} disabled={disabled} t={t} />;
  } else if (state.kind === "ready" && state.engine === "live" && state.models.length === 0) {
    body = (
      <ModelProblem
        title={noModels(t)}
        detail={t(
          "This service has no model list yet. Retrying will not change that; the deployment needs one configured.",
          "这个服务还没有模型清单，重试不会改变结果，需要在部署里配置模型。",
        )}
        disabled={disabled}
        t={t}
      />
    );
  } else {
    return null;
  }
  return <SettingField label={t("Model", "模型")}>{body}</SettingField>;
}

/** A quiet text in the model's place in the composer row, when there is no menu to open. */
function ModelNote({ children }: { children: string }) {
  return (
    <span
      className="composer-model-note flex h-9 min-w-0 items-center gap-1 px-2 text-sm text-muted-foreground narrow:h-11"
      role="status"
    >
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}

/**
 * The model for the next run, in the composer row right after the Options button. It shows the
 * model's short name; the list adds a "Default" tag on the deployment's default and each model's
 * full ID under its name, and the full ID is the tooltip. Choosing the default model leaves `model`
 * out of the request, so the deployment decides. A choice that has since left the catalog stays in
 * the menu as an error until another model is chosen (`invalid` also marks a missing choice).
 *
 * While the list is read it shows a quiet placeholder; when the list could not be read, or the
 * deployment has none, the composer's single blocking note explains why and opens Options.
 * The offline engine has no model to choose and says so.
 */
export function ComposerModel({ state, value, product, onChange, disabled = false, label, invalid = false, describedBy }: {
  state: ServiceModelsState;
  value: ServiceModelChoice;
  product: "widget" | "report";
  onChange: (value: ServiceModelChoice) => void;
  disabled?: boolean;
  /** The menu's accessible name, such as "Report model". */
  label: string;
  invalid?: boolean;
  describedBy?: string;
}) {
  const t = useUiText();
  if (state.kind === "idle" || state.kind === "loading") return <ModelNote>{t("Reading models…", "正在读取模型…")}</ModelNote>;
  if (state.kind === "error") return null;
  if (state.engine === "offline") return <ModelNote>{t("Offline engine", "离线引擎")}</ModelNote>;
  if (state.models.length === 0) return null;
  const deploymentDefault = state.defaults[product];
  const stale = value !== null && !state.models.some((entry) => entry.id === value);
  const items: MenuSelectItem[] = state.models.map((entry) => ({
    value: entry.id,
    label: modelIdName(entry),
    badge: entry.id === deploymentDefault ? t("Default", "默认") : undefined,
    detail: entry.id,
  }));
  // The deployment default is chosen by leaving the model out; picking that entry again does the same.
  const shown = value ?? deploymentDefault;
  return (
    <MenuSelect
      look="chip"
      label={label}
      value={shown}
      items={items}
      placeholder={t("Select a model", "请选择模型")}
      fallback={stale ? t("Select this model again", "请重新选择模型") : undefined}
      invalid={stale || invalid}
      describedBy={describedBy}
      title={shown ?? undefined}
      disabled={disabled}
      onChange={(next) => onChange(next === deploymentDefault ? null : next)}
    />
  );
}
