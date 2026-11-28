/*
 * The chat endpoint's fields: an OpenAI-compatible base URL, its API key and the model, nothing
 * else. Whether they work is checked when the form is saved and tested. The key field belongs to
 * each form that uses this one and is placed after the URL.
 */

import type { ReactNode } from "react";
import { Input } from "@/components/ui/input";
import type { AddKey } from "./useAddKey";
import { useUiText } from "./useInterfaceLanguage";

export function EndpointForm({ add, keyField, autoFocus = false }: {
  add: AddKey;
  keyField: ReactNode;
  autoFocus?: boolean;
}) {
  const t = useUiText();
  const { endpoint } = add;
  return (
    <div className="grid gap-2">
      <Input
        className="h-9 narrow:h-11"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        placeholder={t("Base URL, e.g. https://api.openai.com/v1", "Base URL，例如 https://api.openai.com/v1")}
        aria-label={t("Base URL", "Base URL")}
        value={endpoint.baseUrl}
        onChange={(event) => add.setEndpoint({ baseUrl: event.target.value })}
        autoFocus={autoFocus}
      />
      {keyField}
      <Input
        className="h-9 narrow:h-11"
        autoComplete="off"
        spellCheck={false}
        placeholder={t("Model", "模型")}
        aria-label={t("Model", "模型")}
        value={endpoint.model}
        onChange={(event) => add.setEndpoint({ model: event.target.value })}
      />
    </div>
  );
}
