import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ChevronRight, KeyRound, Lock, Plus, RefreshCw, Trash2 } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  apiKeys, hasAnyKey, PROVIDER_NAMES, selectedKeyHealth, useApiKeys,
  type ApiKeyChange, type ApiKeyEntry, type ApiKeysReady, type EndpointFields, type KeyHealth,
  keyAccepted,
} from "./apiKeys";
import { EndpointForm } from "./EndpointForm";
import { refusalText, useAddKey } from "./useAddKey";
import { useUiText } from "./useInterfaceLanguage";

type Text = ReturnType<typeof useUiText>;

/** What each provider's key unlocks, from the services that read it (see playground/README.md). */
function providerUses(provider: string, t: Text): string {
  switch (provider) {
    case "model": return t("Widget · Report · Aegis text (one chat endpoint)", "Widget · Report · Aegis 文本（同一个 endpoint）");
    default: return "";
  }
}



/**
 * Keys this page already asked the provider about. A key that could not be asked keeps its
 * "not tested" badge rather than being asked again on every poll of the listing.
 */
const asked = new Set<string>();

function sourceText(entry: ApiKeyEntry, t: Text): string {
  if (entry.origin === "saved") return t("Saved", "已保存");
  if (entry.origin === "environment") return t("Terminal", "终端");
  if (entry.origin === "secrets_dir") return t("Secrets folder", "密钥目录");
  return ".env";
}

function savedDate(value: string | null, t: Text): string {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return t("Saved on this computer", "保存在这台电脑上");
  return t(
    `Saved on this computer on ${date.toLocaleDateString("en", { month: "short", day: "numeric" })}`,
    `${date.getMonth() + 1} 月 ${date.getDate()} 日保存在这台电脑上`,
  );
}

/** Where a chat endpoint is and what it runs; never its key. */
function EndpointLine({ endpoint }: { endpoint: EndpointFields }) {
  const extras = [endpoint.reportModel && `report: ${endpoint.reportModel}`, endpoint.reasoningEffort && `effort: ${endpoint.reasoningEffort}`].filter(Boolean);
  return (
    <span className="block truncate font-mono text-xs text-muted-foreground" title={endpoint.baseUrl}>
      {endpoint.model} · {endpoint.baseUrl}{extras.length ? ` · ${extras.join(" · ")}` : ""}
    </span>
  );
}

function Masked({ hint }: { hint: string | null }) {
  const t = useUiText();
  return (
    <span className="font-mono text-xs text-muted-foreground" aria-label={hint ? t(`ending in ${hint}`, `尾号 ${hint}`) : t("hidden", "已隐藏")}>
      {hint ? `••••${hint}` : "••••"}
    </span>
  );
}

function SourceTag({ children }: { children: ReactNode }) {
  return <span className="rounded-md bg-muted px-1.5 py-px text-[11px] font-semibold text-muted-foreground">{children}</span>;
}

function Pill({ tone, children }: { tone: "ok" | "warning" | "muted"; children: ReactNode }) {
  return (
    <span className={cn(
      "inline-flex w-fit max-w-full items-center truncate whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium",
      tone === "ok" && "bg-ok-surface text-ok",
      tone === "warning" && "bg-warning-surface text-warning",
      tone === "muted" && "bg-muted text-muted-foreground",
    )}>{children}</span>
  );
}

/**
 * What the provider said about one key. Nothing is green until a provider was actually asked:
 * the endpoint lists its models whatever key is selected, so a model count on its own says
 * nothing about the key.
 */
function HealthPill({ health }: { health: KeyHealth | null }) {
  const t = useUiText();
  if (health === null) return <Pill tone="muted">{t("Not tested", "未测试")}</Pill>;
  switch (health.status) {
    case "ok":
      return <Pill tone="ok">{health.modelCount === null ? t("Works", "可用") : t(`${health.modelCount} models`, `${health.modelCount} 个模型`)}</Pill>;
    case "rejected": return <Pill tone="warning">{t("Refused", "被拒")}</Pill>;
    case "quota": return <Pill tone="warning">{t("Out of quota", "额度用完")}</Pill>;
    case "rate_limited": return <Pill tone="warning">{t("Rate limited", "被限流")}</Pill>;
    case "no_listing": return <Pill tone="warning">{t("No model list", "没有模型列表")}</Pill>;
    case "unreachable": return <Pill tone="warning">{t("No answer", "连不上")}</Pill>;
    case "no_endpoint": return <Pill tone="muted">{t("No endpoint", "未配置 endpoint")}</Pill>;
    case "unsupported": return <Pill tone="muted">{t("No check", "无检查")}</Pill>;
  }
}

function StatusCard({ label, value, children, title }: { label: ReactNode; value: string; children: ReactNode; title?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-[14px] border border-border px-3.5 py-3" title={title}>
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">{label}</span>
      <span className="truncate font-semibold">{value}</span>
      {children}
    </div>
  );
}

/** How long ago the keys or the endpoint's models last changed, in seconds; null when nothing has yet. */
function useSecondsSinceChange(): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const changedAt = apiKeys.changedAt();
  return changedAt === null ? null : Math.max(0, Math.round((now - changedAt) / 1000));
}

/** "changed N minutes ago": the file being followed, not the page doing the following. */
function changedText(seconds: number | null, t: Text): string {
  if (seconds === null) return t("No change yet", "还没有变化");
  if (seconds < 60) return t("Changed just now", "刚刚有变化");
  const minutes = Math.floor(seconds / 60);
  return t(`Changed ${minutes} min ago`, `${minutes} 分钟前有变化`);
}

function StatusStrip({ state }: { state: ApiKeysReady }) {
  const t = useUiText();
  const seconds = useSecondsSinceChange();
  const live = state.endpointModels.length;
  const endpointHealth = state.providers
    .find((item) => item.provider === "model")
    ?.keys.find((entry) => entry.selected)?.health ?? null;
  const readOnly = state.providers.reduce((count, item) => count + item.keys.filter((entry) => entry.origin !== "saved").length, 0);
  return (
    <div className="mb-6 grid grid-cols-3 gap-2 narrow:grid-cols-1">
      <StatusCard
        label={t("Live models", "实时模型")}
        value={t(`${live} available`, `${live} 个可用`)}
        title={state.endpointModels.join(" · ")}
      >
        {live === 0
          ? <Pill tone="warning">{t("Add a chat endpoint", "添加对话 endpoint")}</Pill>
          : endpointHealth?.status === "rejected" || endpointHealth?.status === "quota"
            ? <Pill tone="warning">{t("The endpoint refused this key", "endpoint 拒绝了这个 key")}</Pill>
            : endpointHealth?.status === "ok"
              ? <Pill tone="ok">{t("Confirmed", "已确认")}</Pill>
              : <Pill tone="muted">{t("Not tested yet", "还没测试")}</Pill>}
      </StatusCard>
      <StatusCard label={t("Aegis assistant", "Aegis 助手")} value={live > 0 ? t("Chat ready", "对话可用") : t("Not ready", "不可用")}>
        {live > 0
          ? <Pill tone="muted">{t("Voice and search keys: .env", "语音、搜索 key：.env")}</Pill>
          : <Pill tone="warning">{t("No chat endpoint", "缺对话 endpoint")}</Pill>}
      </StatusCard>
      <StatusCard
        label={<><span className="size-[7px] rounded-full bg-ok" aria-hidden="true" />{t("Following .env", "正在跟随 .env")}</>}
        value={changedText(seconds, t)}
      >
        <Pill tone="muted">{t(`${readOnly} read-only`, `${readOnly} 个只读来源`)}</Pill>
      </StatusCard>
    </div>
  );
}

function EmptyCard({ onAdd }: { onAdd: (provider: string) => void }) {
  const t = useUiText();
  return (
    <div className="mb-6 grid grid-cols-[44px_minmax(0,1fr)] gap-3.5 rounded-2xl border border-dashed border-input bg-page p-5 narrow:grid-cols-1">
      <div className="grid size-11 place-items-center rounded-xl border border-border bg-background" aria-hidden="true"><KeyRound size={20} /></div>
      <div>
        <h3 className="mb-1 text-[15px] font-semibold">{t("No endpoint yet", "还没有 endpoint")}</h3>
        <p className="mb-3 text-sm leading-relaxed text-muted-foreground">
          {t("Presets, history and the built-in examples work without one.", "没有它时预设、历史和内置示例照常可用。")}
        </p>
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" className="narrow:h-11" onClick={() => onAdd("model")}>
            <Plus aria-hidden="true" />{t("Add a chat endpoint", "添加对话 endpoint")}
          </Button>
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          {t("An endpoint in the repository's .env also shows up here, read-only, within a few seconds.", "仓库根目录 .env 里的 endpoint 也会在几秒内出现在这里（只读）。")}
        </p>
      </div>
    </div>
  );
}

/**
 * The form that takes a key: where to get one, what was actually pasted, and whether the
 * provider accepts it. It stays open while the provider refuses the key, because the reason is
 * the only thing that tells the developer what to fix.
 */
function AddKeyForm({ provider, onDone }: {
  provider: string;
  onDone: () => void;
}) {
  const t = useUiText();
  const formId = useId();
  const name = PROVIDER_NAMES[provider] ?? provider;
  const add = useAddKey(t);
  const keyInput = useRef<HTMLInputElement>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (await add.saveOnly(provider)) onDone();
    else keyInput.current?.focus();
  }

  const busy = add.saving || add.testing;
  const isEndpoint = provider === "model";
  const keyField = (
    <Input
      ref={keyInput}
      type="password"
      autoComplete="off"
      spellCheck={false}
      className="h-9 narrow:h-11"
      placeholder={isEndpoint
        ? t("API key (blank for a local endpoint)", "API key（本地 endpoint 可留空）")
        : t(`Paste a ${name} key or a .env line`, `粘贴 ${name} key 或整行 .env`)}
      aria-label={t(`${name} key`, `${name} key`)}
      value={add.value}
      onChange={(event) => add.setValue(event.target.value)}
      aria-invalid={add.error ? true : undefined}
      aria-describedby={add.error ? `${formId}-error` : undefined}
      autoFocus={!isEndpoint}
    />
  );

  return (
    <form onSubmit={submit} className="grid gap-2.5 rounded-xl border border-foreground p-3" aria-label={isEndpoint ? t("Add a chat endpoint", "添加对话 endpoint") : t(`Add a ${name} key`, `添加 ${name} key`)}>
      {isEndpoint ? <EndpointForm add={add} keyField={keyField} autoFocus /> : null}
      <div className={cn("grid gap-2", isEndpoint ? "grid-cols-1" : "grid-cols-[minmax(0,1fr)_160px] narrow:grid-cols-1")}>
        {isEndpoint ? null : keyField}
        <Input
          maxLength={60}
          className="h-9 narrow:h-11"
          placeholder={t("Name (optional)", "名称（可选）")}
          aria-label={t("Name (optional)", "名称（可选）")}
          value={add.label}
          onChange={(event) => add.setLabel(event.target.value)}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="narrow:h-11"
          title={t("Ask the provider whether this key works; nothing is saved", "向服务商确认这个 key 是否可用；不会保存")}
          onClick={() => void add.testValue(provider)}
          disabled={busy || !add.ready(provider)}
        >
          <RefreshCw aria-hidden="true" className={cn(add.testing && "animate-spin")} />
          {add.testing ? t("Testing…", "测试中…") : t("Test", "测试")}
        </Button>
        {add.error ? <p id={`${formId}-error`} role="alert" className="min-w-0 text-sm text-destructive">{add.error}</p> : null}
        {add.health && keyAccepted(add.health) ? <p role="status" className="min-w-0 text-sm text-ok">{refusalText(add.health, t)}</p> : null}
      </div>
      <div className="flex items-center justify-between gap-3 narrow:flex-col narrow:items-stretch">
        <span className="text-xs text-muted-foreground">{t("Stored in this computer's .littlepress data folder · Test asks the provider and stores nothing", "存在这台电脑的 .littlepress 数据目录 · 测试只询问服务商，不保存")}</span>
        <span className="flex flex-none justify-end gap-1.5">
          <Button type="button" variant="ghost" className="narrow:h-11" onClick={onDone} disabled={busy}>{t("Cancel", "取消")}</Button>
          <Button type="submit" className="narrow:h-11" disabled={busy}>
            {add.saving ? t("Saving…", "保存中…") : t("Save", "保存")}
          </Button>
        </span>
      </div>
    </form>
  );
}

/** One provider: a row that opens to its keys, one of them selected, and a way to add another. */
function ProviderRow({ provider, keys, open, adding, busy, onToggle, onAdd, onAddDone, onSelect, onRemove, onTest, testing }: {
  provider: string;
  keys: ApiKeyEntry[];
  open: boolean;
  adding: boolean;
  busy: boolean;
  onToggle: () => void;
  onAdd: () => void;
  onAddDone: () => void;
  onSelect: (id: string) => void;
  onRemove: (entry: ApiKeyEntry) => void;
  onTest: (entry: ApiKeyEntry) => void;
  testing: string | null;
}) {
  const t = useUiText();
  const rowId = useId();
  const name = PROVIDER_NAMES[provider] ?? provider;
  const selected = keys.find((entry) => entry.selected);
  const selectedHealth = selected?.health ?? null;
  return (
    <div className="border-t border-border first:border-t-0">
      <button
        type="button"
        className="grid w-full grid-cols-[34px_minmax(0,1fr)_auto_16px] items-center gap-3 px-3.5 py-3 text-left hover:bg-page narrow:grid-cols-[34px_minmax(0,1fr)_16px]"
        aria-expanded={open}
        aria-controls={`${rowId}-body`}
        onClick={onToggle}
      >
        <span className="grid size-[34px] place-items-center rounded-[10px] bg-foreground text-[13px] font-bold text-background" aria-hidden="true">{name[0]}</span>
        <span className="min-w-0">
          <span id={`${rowId}-name`} className="block font-semibold">{name}</span>
          <span className="block truncate text-xs text-muted-foreground">{providerUses(provider, t)}</span>
        </span>
        <span className="flex items-center gap-2 narrow:col-start-2 narrow:row-start-2">
          {selected ? (
            <>
              <SourceTag>{sourceText(selected, t)}</SourceTag>
              {selected.endpoint
                ? <span className="max-w-[16rem] truncate font-mono text-xs text-muted-foreground" title={selected.endpoint.baseUrl}>{selected.endpoint.model}</span>
                : <Masked hint={selected.hint} />}
              <HealthPill health={selectedHealth} />
              {keys.length > 1 ? <Pill tone="muted">{t(`${keys.length} keys`, `共 ${keys.length} 个`)}</Pill> : null}
            </>
          ) : <Pill tone="muted">{t("Not set", "未设置")}</Pill>}
        </span>
        <ChevronRight size={16} aria-hidden="true" className={cn("text-muted-foreground transition-transform", open && "rotate-90")} />
      </button>
      {open ? (
        <div id={`${rowId}-body`} className="grid gap-1.5 px-3.5 pb-3.5 pl-[60px] narrow:pl-3.5">
          {keys.length > 0 ? (
            <RadioGroup
              aria-labelledby={`${rowId}-name`}
              value={selected?.id}
              onValueChange={(value) => { if (typeof value === "string" && value !== selected?.id) onSelect(value); }}
              disabled={busy}
              className="gap-1.5"
            >
              {keys.map((entry) => {
                const itemId = `${rowId}-${entry.id}`;
                const readOnly = entry.origin !== "saved";
                const refused = entry.health !== null && entry.health.status !== "ok";
                return (
                  <div
                    key={entry.id}
                    className={cn(
                      "grid min-h-11 grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-3 rounded-xl border border-border px-3 py-2 hover:border-input",
                      entry.selected && "border-foreground shadow-[inset_0_0_0_1px_var(--foreground)] hover:border-foreground",
                    )}
                  >
                    <RadioGroupItem id={itemId} value={entry.id} />
                    <div className="min-w-0">
                      <label htmlFor={itemId} className="block cursor-pointer">
                        <span className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium">
                          {readOnly ? <SourceTag>{sourceText(entry, t)}</SourceTag> : null}
                          <span className={cn("truncate", readOnly && "font-mono text-xs font-normal")}>
                            {readOnly ? entry.location : entry.label ?? (entry.endpoint ? t("Saved endpoint", "已保存的 endpoint") : t("Saved key", "已保存的 key"))}
                          </span>
                          {entry.endpoint || entry.hint ? <Masked hint={entry.hint} /> : null}
                          <HealthPill health={entry.health} />
                        </span>
                        {entry.endpoint ? <EndpointLine endpoint={entry.endpoint} /> : null}
                        {!readOnly ? <span className="block truncate text-xs text-muted-foreground">{savedDate(entry.createdAt, t)}</span> : null}
                      </label>
                      {refused ? (
                        <p className="mt-1 text-xs leading-relaxed text-warning">
                          {refusalText(entry.health as KeyHealth, t)}
                        </p>
                      ) : null}
                    </div>
                    <span className="flex flex-none items-center gap-0.5">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="narrow:size-11"
                        disabled={busy || testing === entry.id}
                        aria-label={t(`Test the key ending in ${entry.hint ?? "••••"}`, `测试尾号 ${entry.hint ?? "••••"} 的 key`)}
                        title={t("Ask the provider whether this key works", "向服务商确认这个 key 是否可用")}
                        onClick={() => onTest(entry)}
                      >
                        <RefreshCw aria-hidden="true" className={cn(testing === entry.id && "animate-spin")} />
                      </Button>
                      {readOnly ? (
                        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" title={t("Change it in .env or the terminal", "在 .env 或终端里修改")}>
                          <Lock size={12} aria-hidden="true" />{t("Read-only", "只读")}
                        </span>
                      ) : (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="narrow:size-11"
                          disabled={busy}
                          aria-label={t(`Remove ${entry.label ?? "saved key"}`, `删除 ${entry.label ?? "已保存的 key"}`)}
                          onClick={() => onRemove(entry)}
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      )}
                    </span>
                  </div>
                );
              })}
            </RadioGroup>
          ) : null}
          {adding ? <AddKeyForm provider={provider} onDone={onAddDone} /> : (
            <button
              type="button"
              className="flex min-h-11 w-full items-center gap-1.5 rounded-xl border border-dashed border-input px-3 text-sm text-muted-foreground hover:border-muted-foreground hover:text-foreground"
              onClick={onAdd}
            >
              <Plus size={14} aria-hidden="true" />{provider === "model" ? t("Add a chat endpoint", "添加对话 endpoint") : t(`Add ${name} key`, `添加 ${name} key`)}
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** Settings → Model keys. */
export function ApiKeySettings() {
  const t = useUiText();
  const state = useApiKeys();
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [adding, setAdding] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(change: Promise<ApiKeyChange>) {
    setBusy(true);
    setError(null);
    const result = await change;
    setBusy(false);
    if (!result.ok) setError(result.message ?? t("That did not work. Try again.", "操作没有成功，请重试。"));
  }

  async function test(entry: ApiKeyEntry) {
    setTesting(entry.id);
    const result = await apiKeys.test(entry.provider, { id: entry.id });
    setTesting(null);
    if (!result.ok) setError(result.message ?? t("The key could not be tested.", "没能测试这个 key。"));
  }

  // A key that was never tested proves nothing, and the page is the one place that can ask: it
  // asks once per key, not on every poll. A key nothing could be asked about keeps its "not
  // tested" badge instead of being asked again on the next listing.
  useEffect(() => {
    if (state.kind !== "ready") return;
    for (const provider of state.providers) {
      const selected = provider.keys.find((entry) => entry.selected);
      if (!selected || selected.health !== null || asked.has(selected.id)) continue;
      asked.add(selected.id);
      void apiKeys.test(selected.provider, { id: selected.id });
    }
  }, [state]);

  function startAdding(provider: string) {
    setOpen((current) => new Set(current).add(provider));
    setAdding(provider);
  }

  function toggle(provider: string) {
    const closing = open.has(provider);
    if (closing && adding === provider) setAdding(null);
    setOpen((current) => {
      const next = new Set(current);
      if (closing) next.delete(provider);
      else next.add(provider);
      return next;
    });
  }

  if (state.kind === "loading") return <p className="text-sm text-muted-foreground">{t("Loading keys…", "正在读取 key…")}</p>;
  if (state.kind === "unavailable") {
    return (
      <p className="text-sm leading-relaxed text-muted-foreground">
        {t("Keys can be managed here when Playground runs with ./scripts/dev.sh. Otherwise set them in .env and restart the services.", "用 ./scripts/dev.sh 启动时可以在这里管理 key；其他方式启动时，请在 .env 中设置并重启服务。")}
      </p>
    );
  }
  if (state.kind === "error") {
    return (
      <div className="grid justify-items-start gap-3">
        <p role="alert" className="text-sm">{t("The keys could not be read. Is Playground still running?", "没能读取 key，Playground 还在运行吗？")}</p>
        <Button variant="outline" onClick={() => void apiKeys.refresh()}>{t("Try again", "重试")}</Button>
      </div>
    );
  }
  const any = hasAnyKey(state);
  const health = selectedKeyHealth(state);
  return (
    <div>
      <p className="-mt-3 mb-5 text-sm leading-relaxed text-muted-foreground">
        {t(
          "Widget, Report and Aegis text generate through one OpenAI-compatible chat endpoint, configured here with its base URL, API key and model. An endpoint from .env is read-only and updates when you edit .env. The Aegis voice and search keys are set in .env.",
          "Widget、Report 和 Aegis 文本都通过同一个 OpenAI 兼容的对话 endpoint 生成，在这里填它的 base URL、API key 和模型。来自 .env 的 endpoint 只读，改了文件这里会自动更新。Aegis 的语音、搜索 key 在 .env 里配置。",
        )}
      </p>
      {any ? <StatusStrip state={state} /> : <EmptyCard onAdd={startAdding} />}
      {health.refused > 0 ? (
        <p role="alert" className="mb-3 rounded-lg bg-warning-surface px-3 py-2 text-sm text-warning">
          {t(
            `${health.refused} selected ${health.refused === 1 ? "key was" : "keys were"} refused by its provider.`,
            `有 ${health.refused} 个选中的 key 被服务商拒绝了。`,
          )}
          {health.message ? <span className="ml-1 break-words opacity-80">{health.message}</span> : null}
        </p>
      ) : null}
      {state.error ? <p role="alert" className="mb-3 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{state.error}</p> : null}
      {error ? <p role="alert" className="mb-3 text-sm text-destructive">{error}</p> : null}
      <div className="overflow-hidden rounded-2xl border border-border">
        {state.providers.map((item) => (
          <ProviderRow
            key={item.provider}
            provider={item.provider}
            keys={item.keys}
            open={open.has(item.provider)}
            adding={adding === item.provider}
            busy={busy}
            testing={testing}
            onToggle={() => toggle(item.provider)}
            onAdd={() => startAdding(item.provider)}
            onAddDone={() => setAdding(null)}
            onSelect={(id) => void run(apiKeys.select(item.provider, id))}
            onRemove={(entry) => void run(apiKeys.remove(entry.id))}
            onTest={(entry) => void test(entry)}
          />
        ))}
      </div>
      <p className="mt-4 flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
        <Lock size={12} aria-hidden="true" className="mt-0.5 flex-none" />
        {t("This page only ever shows a key's last four characters. Saved keys live in a 0600 file in this computer's .littlepress data folder, readable by you only.", "页面只显示 key 的后 4 位。保存的 key 存在这台电脑 .littlepress 数据目录下的一个文件里（仅本用户可读）。")}
      </p>
    </div>
  );
}

/** The dot beside "Model keys" in the Settings sections when the studio has no key at all. */
export function ApiKeysMissingDot() {
  const t = useUiText();
  const state = useApiKeys();
  if (state.kind !== "ready" || hasAnyKey(state)) return null;
  return <span className="ml-auto size-[7px] rounded-full bg-warning" role="img" aria-label={t("No key yet", "还没有 key")} />;
}
