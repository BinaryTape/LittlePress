/*
 * Adding a key, from the paste to the provider's answer.
 *
 * Two places ask for a key, with two jobs. The prompt on a studio with none saves the key and
 * has the provider say whether it works, because that one click is what unblocks the run.
 * Settings → Model keys keeps the two apart: Test asks the provider about what is pasted and
 * stores nothing, Save stores what the user asked to keep. "Saved" alone was never good enough
 * — a mistyped key saved fine and only failed at the first run, after the page had said the
 * models were available — so the page never claims more than the provider last said.
 *
 * A refused key stays saved: it is listed with the provider's words, and the developer can
 * replace it, rather than losing what they pasted.
 *
 * The chat endpoint (`model`) is more than a key: its base URL and model go with it, and its key
 * may be empty (a local gateway).
 */

import { useState } from "react";
import { apiKeys, keyAccepted, type EndpointFields, type KeyHealth } from "./apiKeys";
import { cleanPastedKey } from "./providerGuide";

type Text = (english: string, chinese: string) => string;

export type AddKey = {
  value: string;
  label: string;
  setValue: (value: string) => void;
  setLabel: (value: string) => void;
  saving: boolean;
  /** A probe of the pasted value, in flight. */
  testing: boolean;
  /** The provider's answer, once it gave one. */
  health: KeyHealth | null;
  /** Why the key could not be saved or was refused, in words the page can show as-is. */
  error: string | null;
  /** The key as it will be saved: whitespace, quotes and a copied `NAME=` removed. */
  cleaned: string;
  /** The chat endpoint's own fields (used for `model` only). */
  endpoint: EndpointFields;
  setEndpoint: (change: Partial<EndpointFields>) => void;
  /** Whether `provider`'s form has what a test or a save needs. */
  ready: (provider: string) => boolean;
  /** Save what is pasted, then have the provider say whether it works (the no-key prompt). */
  save: (provider: string) => Promise<KeyHealth | null>;
  /** Save what is pasted without asking the provider (Settings → Model keys). */
  saveOnly: (provider: string) => Promise<boolean>;
  /** Ask the provider about what is pasted, without saving it (Settings → Model keys). */
  testValue: (provider: string) => Promise<void>;
  reset: () => void;
};

const EMPTY_ENDPOINT: EndpointFields = { baseUrl: "", model: "", reportModel: null, reasoningEffort: null };

export function useAddKey(t: Text): AddKey {
  const [value, setValue] = useState("");
  const [label, setLabel] = useState("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [health, setHealth] = useState<KeyHealth | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [endpoint, setEndpointState] = useState<EndpointFields>(EMPTY_ENDPOINT);

  const cleaned = cleanPastedKey(value);
  const isEndpoint = (provider: string) => provider === "model";
  const ready = (provider: string) =>
    isEndpoint(provider) ? Boolean(endpoint.baseUrl.trim() && endpoint.model.trim()) : Boolean(cleaned);
  const endpointFor = (provider: string) => (isEndpoint(provider) ? endpoint : undefined);
  const missing = (provider: string) =>
    isEndpoint(provider)
      ? t("Enter the base URL and the model first.", "请先填写 base URL 和模型。")
      : t("Paste a key first.", "请先粘贴一个 key。");

  function setEndpoint(change: Partial<EndpointFields>) {
    setEndpointState((current) => ({ ...current, ...change }));
    setHealth(null);
    setError(null);
  }

  function reset() {
    setValue("");
    setLabel("");
    setSaving(false);
    setTesting(false);
    setHealth(null);
    setError(null);
    setEndpointState(EMPTY_ENDPOINT);
  }

  /** Save, then ask: the no-key prompt needs both answers from one click. */
  async function save(provider: string): Promise<KeyHealth | null> {
    const key = cleaned;
    if (!ready(provider)) {
      setError(missing(provider));
      return null;
    }
    setSaving(true);
    setError(null);
    setHealth(null);
    const added = await apiKeys.add(provider, key, label, endpointFor(provider));
    if (!added.ok) {
      setSaving(false);
      setError(added.message ?? t("The key could not be saved. Try again.", "没能保存 key，请重试。"));
      return null;
    }
    const tested = await apiKeys.test(provider, { value: key }, endpointFor(provider));
    setSaving(false);
    if (!tested.ok) {
      setError(tested.message ?? t("The key was saved, but Playground could not test it.", "key 已保存，但没能测试。"));
      return null;
    }
    setHealth(tested.health);
    if (!keyAccepted(tested.health)) setError(refusalText(tested.health, t));
    return tested.health;
  }

  /** Save what is pasted and nothing else: whether it works is a question for Test. */
  async function saveOnly(provider: string): Promise<boolean> {
    const key = cleaned;
    if (!ready(provider)) {
      setError(missing(provider));
      return false;
    }
    setSaving(true);
    setError(null);
    setHealth(null);
    const added = await apiKeys.add(provider, key, label, endpointFor(provider));
    setSaving(false);
    if (!added.ok) {
      setError(added.message ?? t("The key could not be saved. Try again.", "没能保存 key，请重试。"));
      return false;
    }
    return true;
  }

  /** Ask the provider about what is pasted, and store nothing either way. */
  async function testValue(provider: string): Promise<void> {
    const key = cleaned;
    if (!ready(provider)) {
      setError(missing(provider));
      return;
    }
    setTesting(true);
    setError(null);
    setHealth(null);
    const tested = await apiKeys.test(provider, { value: key }, endpointFor(provider));
    setTesting(false);
    if (!tested.ok) {
      setError(tested.message ?? t("The provider could not be asked. Try again.", "没能问到服务商，请重试。"));
      return;
    }
    setHealth(tested.health);
    if (!keyAccepted(tested.health)) setError(refusalText(tested.health, t));
  }

  return {
    value,
    label,
    setValue,
    setLabel,
    saving,
    testing,
    health,
    error,
    cleaned,
    endpoint,
    setEndpoint,
    ready,
    save,
    saveOnly,
    testValue,
    reset,
  };
}

/** The provider's own words about a key it would not accept. */
export function refusalText(health: KeyHealth, t: Text): string {
  const said = health.message ? ` ${health.message}` : "";
  switch (health.status) {
    case "ok":
      return t("The key works.", "key 可用。");
    case "rejected":
      return t(`The provider refused this key.${said}`, `服务商拒绝了这个 key。${said}`);
    case "quota":
      return t(`The key works, but its account is out of quota.${said}`, `key 本身可用，但账户额度用完了。${said}`);
    case "rate_limited":
      return t(`The provider is rate limiting this key right now.${said}`, `服务商正在限流这个 key。${said}`);
    case "no_listing":
      return t(`This address has no model list. Check LITTLEPRESS_MODEL_BASE_URL (it usually ends in /v1).${said}`, `这个地址没有模型列表。检查 LITTLEPRESS_MODEL_BASE_URL（通常以 /v1 结尾）。${said}`);
    case "unreachable":
      return t(`The provider could not be reached to test this key.${said}`, `连不上服务商，没能测试这个 key。${said}`);
    case "no_endpoint":
      return t("Key saved. Set LITTLEPRESS_MODEL_BASE_URL and LITTLEPRESS_MODEL in .env to use it.", "key 已保存。在 .env 里设置 LITTLEPRESS_MODEL_BASE_URL 和 LITTLEPRESS_MODEL 后即可使用。");
    case "unsupported":
      return t("This provider has no key check.", "这个服务商没有 key 检查。");
  }
}
