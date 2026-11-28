import type { Context } from "@deepseek-ai/cordis";
import type { ConfigForm, SettingsDescribeFace } from "@deepseek-ai/dsh-client-ui-settings/client";
import type {} from "@deepseek-ai/dsh-client-ui-plugin-manager/client";
import type { PropsLocale } from "@deepseek-ai/dsh-client-ui-slots";
import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { connectionStyles } from "./settings-styles.js";

export const CORE_NAMESPACE = "littlepress";
export const SERVER_NAMESPACE = "littlepress-server";
const locale = "littlepress-settings";
export const connectionMessages = {
  en: {
    title: "LittlePress", description: "Turn components on or off above. The LittlePress service is used instead of the DSH model when both are on.",
    serverTitle: "LittlePress service", serverDescription: "A LittlePress API compiles answers and generates cards.",
    url: "API URL", urlPlaceholder: "e.g. http://127.0.0.1:8080", urlHint: "Use the service root URL without an endpoint path.",
    token: "API token", tokenPlaceholder: "Paste your API token", newTokenPlaceholder: "Enter a new token to replace it",
    tokenHint: "Enter your LittlePress API token to authenticate requests.",
    savedTokenHint: "Leave blank to keep it, or enter a new token.",
    tokenSaved: "Saved", tokenUnknown: "Saved token status unavailable",
    unknownTokenHint: "Reconnect to confirm the saved token, or enter a new token.",
    required: "Required", optional: "Optional",
    showToken: "Show new token", hideToken: "Hide new token",
    missingUrl: "Enter an API URL.",
    invalidUrl: "Enter a full HTTP or HTTPS URL without credentials, query parameters or a fragment.",
    missingToken: "Enter an API token.",
    save: "Save configuration", saving: "Saving…", saved: "Configuration saved. It will apply to the next card.",
    failed: "Could not save. Check the connection and any changes made elsewhere, then try again. Your changes are kept.",
    footer: "Applies after saving. No restart needed.", privacy: "Your questions, answers and tool results will be sent to this API.",
    loading: "Reading settings…", unavailable: "Settings are unavailable. Check that the LittlePress components are enabled and reconnect.",
    readOnly: "This connection cannot save settings. Open settings in the local Desktop app.",
    interactiveAnswers: "Interactive answers",
    enabled: "On",
    disabled: "Off",
  },
  zh: {
    title: "LittlePress", description: "在上方开关各组件。LittlePress 服务与 DSH 模型生成同时开启时，由服务生成。",
    serverTitle: "LittlePress 服务", serverDescription: "由 LittlePress API 编译回答并生成卡片。",
    url: "API 地址", urlPlaceholder: "例如 http://127.0.0.1:8080", urlHint: "填写服务根地址，无需附加接口路径。",
    token: "API 令牌", tokenPlaceholder: "粘贴 API 令牌", newTokenPlaceholder: "填写新令牌以更换",
    tokenHint: "填写 LittlePress API 令牌，用于验证请求。",
    savedTokenHint: "留空保留，填写新令牌即可更换。",
    tokenSaved: "已保存", tokenUnknown: "暂时无法确认已保存的令牌",
    unknownTokenHint: "请重新连接以确认令牌状态，或填写新令牌。",
    required: "必填", optional: "选填",
    showToken: "显示本次输入的令牌", hideToken: "隐藏本次输入的令牌",
    missingUrl: "请填写 API 地址。",
    invalidUrl: "请输入完整的 HTTP 或 HTTPS 地址，不含账号、查询参数或片段。",
    missingToken: "请填写 API 令牌。",
    save: "保存配置", saving: "正在保存…", saved: "配置已保存，下一次生成卡片时生效。",
    failed: "未能保存。请检查连接和其他位置的配置更改后重试，已填写的内容会保留。",
    footer: "保存后生效，无需重启应用。", privacy: "对话中的问题、回答和工具结果会发送至此 API。",
    loading: "正在读取设置…", unavailable: "设置暂不可用，请确认已启用 LittlePress 组件，然后重新连接。",
    readOnly: "此连接无法保存设置，请在本机 Desktop 应用中打开设置。",
    interactiveAnswers: "交互式回答",
    enabled: "已开启",
    disabled: "已关闭",
  },
};
declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface LocaleNamespaceMap { "littlepress-settings": keyof typeof connectionMessages.en }
}

type Core = { interactiveAnswers?: boolean };
type Server = { baseUrl?: string };
type Draft = { baseUrl: string; apiToken: string; revision: number | undefined };
type Translate = PropsLocale<typeof locale>["t"];
type FieldErrors = { baseUrl?: "missingUrl" | "invalidUrl"; apiToken?: "missingToken" | "unknownTokenHint" };
type IconName = "link" | "lock" | "eye" | "check" | "info";
function Icon({ name }: { name: IconName }) {
  const paths = {
    link: <><path d="m10 14 4-4" /><path d="m8 16-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0m2 10a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-1 1" /></>,
    lock: <><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>,
    eye: <><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>,
    check: <path d="m5 12 4 4L19 6" />,
    info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6m0-10v1" /></>,
  };
  return <svg viewBox="0 0 24 24" aria-hidden="true">{paths[name]}</svg>;
}

function useForm<T>(form: ConfigForm<T>) {
  const subscribe = useCallback((listener: () => void) => form.subscribe(listener), [form]);
  const snapshot = useCallback(() => form.getSnapshot(), [form]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** The namespaces the Host currently serves, fed by one `whileServed` registration per component. */
export class ServedNamespaces {
  #value: ReadonlySet<string> = new Set();
  readonly #listeners = new Set<() => void>();
  readonly subscribe = (listener: () => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  readonly get = () => this.#value;
  toggle(namespace: string, served: boolean) {
    if (this.#value.has(namespace) === served) return;
    const next = new Set(this.#value);
    if (served) next.add(namespace); else next.delete(namespace);
    this.#value = next;
    for (const listener of this.#listeners) listener();
  }
}

/** The core component's switch saves on its own, independent of the server connection form. */
export function AnswerSettings({ form, t }: { form: ConfigForm<Core>; t: Translate }) {
  const state = useForm(form);
  const [status, setStatus] = useState<"idle" | "saving" | "failed">("idle");
  if (state.status !== "ready") return <p role="status">{t(state.status === "loading" ? "loading" : "unavailable")}</p>;
  const value = state.value?.interactiveAnswers ?? true;
  const disabled = !state.writable || status === "saving";
  return <div className="lp-settings-row">
    <label className="lp-settings-label" id="littlepress-interactive-answers-label">{t("interactiveAnswers")}</label>
    <div className="lp-settings-control">
      <button
        type="button"
        role="switch"
        id="littlepress-interactive-answers"
        name="littlepress-interactive-answers"
        className="lp-settings-switch"
        aria-checked={value}
        aria-labelledby="littlepress-interactive-answers-label"
        disabled={disabled}
        onClick={async () => {
          setStatus("saving");
          try {
            setStatus(await form.mutate([{ op: "set", path: ["interactiveAnswers"], value: !value }], state.revision) ? "idle" : "failed");
          } catch { setStatus("failed"); }
        }}
      >
        <span className="lp-settings-switch-track" aria-hidden="true">
          <span className="lp-settings-switch-thumb" />
        </span>
        <span className="lp-settings-switch-state">{t(value ? "enabled" : "disabled")}</span>
      </button>
      {status === "failed" && <p className="lp-settings-error" role="alert">{t("failed")}</p>}
    </div>
  </div>;
}

/** New tokens live only in the draft; native settings provide the saved-secret status. */
export function ServerSettings({ form, settings, t }: { form: ConfigForm<Server>; settings: SettingsDescribeFace; t: Translate }) {
  const state = useForm(form);
  const subscribeSettings = useCallback((listener: () => void) => settings.subscribe(listener), [settings]);
  const settingsSnapshot = useCallback(() => settings.getSnapshot(), [settings]);
  const mirrored = useSyncExternalStore(subscribeSettings, settingsSnapshot, settingsSnapshot);
  const tokenSet = mirrored.view?.namespaces.find((entry) => entry.ns === SERVER_NAMESPACE)?.secrets?.find(
    (secret: { path: readonly unknown[]; set: boolean }) => secret.path.length === 1 && secret.path[0] === "apiToken",
  )?.set;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [showToken, setShowToken] = useState(false);
  const urlInput = useRef<HTMLInputElement>(null);
  const tokenInput = useRef<HTMLInputElement>(null);
  const values: Draft = draft ?? { baseUrl: state.value?.baseUrl ?? "", apiToken: "", revision: state.revision };
  const edit = <K extends "baseUrl" | "apiToken",>(field: K, value: Draft[K]) => {
    setDraft({ ...values, [field]: value });
    setStatus("idle");
    setErrors({});
  };
  if (state.status !== "ready") return <p role="status">{t(state.status === "loading" ? "loading" : "unavailable")}</p>;
  const disabled = !state.writable || status === "saving";
  const tokenOptional = tokenSet === true;
  return <section className="lp-settings-section" aria-labelledby="littlepress-server-title">
    <header className="lp-settings-header">
      <h3 className="lp-settings-title" id="littlepress-server-title">{t("serverTitle")}</h3>
      <p className="lp-settings-description">{t("serverDescription")}</p>
    </header>
    <form noValidate onSubmit={async (event) => {
      event.preventDefault();
      if (disabled) return;
      const invalid: FieldErrors = {};
      if (!values.baseUrl.trim()) invalid.baseUrl = "missingUrl";
      else try {
        const url = new URL(values.baseUrl.trim());
        if (!/^https?:\/\/[^\s?#]+$/iu.test(values.baseUrl.trim()) || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) invalid.baseUrl = "invalidUrl";
      } catch { invalid.baseUrl = "invalidUrl"; }
      if (!tokenOptional && !values.apiToken.trim()) {
        invalid.apiToken = tokenSet === undefined ? "unknownTokenHint" : "missingToken";
      }
      setErrors(invalid);
      if (invalid.baseUrl || invalid.apiToken) {
        setStatus("idle");
        (invalid.baseUrl ? urlInput : tokenInput).current?.focus();
        return;
      }
      setStatus("saving");
      try {
        const ops: Parameters<typeof form.mutate>[0][number][] = [{ op: "set", path: ["baseUrl"], value: values.baseUrl.trim() }];
        if (values.apiToken.trim()) ops.push({ op: "set", path: ["apiToken"], value: values.apiToken.trim() });
        const accepted = await form.mutate(ops, values.revision);
        if (!accepted) {
          setDraft({ ...values, revision: form.getSnapshot().revision });
          setStatus("failed");
          return;
        }
        setDraft(null);
        setShowToken(false);
        setStatus("saved");
      } catch {
        setDraft({ ...values, revision: form.getSnapshot().revision });
        setStatus("failed");
      }
    }}>
      <div className="lp-settings-row">
        <label className="lp-settings-label" htmlFor="littlepress-api-url">{t("url")}<span className="lp-settings-requirement">{t("required")}</span></label>
        <div className="lp-settings-control">
          <div className="lp-settings-input-wrap">
            <Icon name="link" /><input ref={urlInput} className="lp-settings-input" id="littlepress-api-url" name="littlepress-api-url" type="url" required value={values.baseUrl} disabled={disabled} placeholder={t("urlPlaceholder")} autoCapitalize="off" spellCheck={false} onChange={(event) => edit("baseUrl", event.currentTarget.value)} aria-invalid={!!errors.baseUrl} aria-describedby={`littlepress-api-url-hint${errors.baseUrl ? " littlepress-api-url-error" : ""}`} />
          </div>
          <p className="lp-settings-hint" id="littlepress-api-url-hint">{t("urlHint")}</p>
          {errors.baseUrl && <p className="lp-settings-error" id="littlepress-api-url-error">{t(errors.baseUrl)}</p>}
        </div>
      </div>
      <div className="lp-settings-row">
        <label className="lp-settings-label" htmlFor="littlepress-api-token">{t("token")}<span className="lp-settings-requirement">{t(tokenOptional ? "optional" : "required")}</span></label>
        <div className="lp-settings-control">
          {tokenSet === undefined && <p className="lp-settings-token-state" data-unknown="true" role="status"><Icon name="info" />{t("tokenUnknown")}</p>}
          <div className="lp-settings-input-wrap">
            <Icon name="lock" /><input ref={tokenInput} className="lp-settings-input lp-settings-token" id="littlepress-api-token" name="littlepress-api-token" type={showToken ? "text" : "password"} required={!tokenOptional} autoComplete="new-password" value={values.apiToken} disabled={disabled} placeholder={t(tokenOptional ? "newTokenPlaceholder" : "tokenPlaceholder")} onChange={(event) => edit("apiToken", event.currentTarget.value)} aria-invalid={!!errors.apiToken} aria-describedby={`littlepress-api-token-hint${errors.apiToken ? " littlepress-api-token-error" : ""}`} />
            <button className="lp-settings-reveal" type="button" disabled={disabled} aria-label={t(showToken ? "hideToken" : "showToken")} aria-pressed={showToken} onClick={() => setShowToken(!showToken)}><Icon name="eye" /></button>
          </div>
          <p className="lp-settings-hint" id="littlepress-api-token-hint">
            {tokenOptional && <span className="lp-settings-saved-inline"><Icon name="check" />{t("tokenSaved")}</span>}
            {t(tokenOptional ? "savedTokenHint" : tokenSet === undefined ? "unknownTokenHint" : "tokenHint")}
          </p>
          {errors.apiToken && <p className="lp-settings-error" id="littlepress-api-token-error">{t(errors.apiToken)}</p>}
        </div>
      </div>
      {!state.writable && <p className="lp-settings-feedback" role="status"><Icon name="info" />{t("readOnly")}</p>}
      {status === "failed" && <p className="lp-settings-feedback" data-error="true" role="alert"><Icon name="info" />{t("failed")}</p>}
      {status === "saved" && <p className="lp-settings-feedback" role="status"><Icon name="check" />{t("saved")}</p>}
      <div className="lp-settings-footer">
        <p className="lp-settings-footer-note" role={status === "saving" ? "status" : undefined}>{t(status === "saving" ? "saving" : "footer")}</p>
        <button className="lp-settings-save" type="submit" disabled={disabled}>{t(status === "saving" ? "saving" : "save")}</button>
      </div>
    </form>
    <p className="lp-settings-privacy"><Icon name="info" />{t("privacy")}</p>
  </section>;
}

type BundleProps = {
  served: ServedNamespaces;
  core: ConfigForm<Core>;
  server: ConfigForm<Server>;
  settings: SettingsDescribeFace;
  t: Translate;
};

/** One page for the bundle; each component's section shows only while the Host serves its namespace. */
export function BundleSettings({ served, core, server, settings, t }: BundleProps) {
  const namespaces = useSyncExternalStore(served.subscribe, served.get, served.get);
  return <section className="littlepress-settings" aria-labelledby="littlepress-settings-title">
    <style>{connectionStyles}</style>
    <header className="lp-settings-header">
      <h2 className="lp-settings-title" id="littlepress-settings-title">{t("title")}</h2>
      <p className="lp-settings-description">{t("description")}</p>
    </header>
    {namespaces.has(CORE_NAMESPACE) && <AnswerSettings form={core} t={t} />}
    {namespaces.has(SERVER_NAMESPACE) && <ServerSettings form={server} settings={settings} t={t} />}
  </section>;
}

/** Use the bundle's native Plugins page and the shared DSH settings transport. */
export function installConnectionSettings(ctx: Context) {
  ctx.inject(["configForms"], (child) => {
    child.effect(() => child.locale.register(locale, connectionMessages));
    const core = child.configForms.get<Core>(CORE_NAMESPACE);
    const server = child.configForms.get<Server>(SERVER_NAMESPACE);
    const settings = child.configForms.describe();
    const served = new ServedNamespaces();
    // `whileServed` runs its callback once when any listed namespace appears, so each component
    // gets its own registration to track it individually.
    for (const namespace of [CORE_NAMESPACE, SERVER_NAMESPACE]) {
      child.effect(() => child.configForms.whileServed([namespace], () => {
        served.toggle(namespace, true);
        return () => served.toggle(namespace, false);
      }));
    }
    child.effect(() => child.configForms.whileServed([CORE_NAMESPACE, SERVER_NAMESPACE], () => child.slots.inject("plugins.bundle.config", () => child.slots.register({
      name: "plugins.bundle.config", key: "@littlepress/dsh", locale,
    }, ({ t }) => <BundleSettings served={served} core={core} server={server} settings={settings} t={t} />))));
  });
}
