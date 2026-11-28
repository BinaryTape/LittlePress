import type { ActionOutcome, AnswerAction } from "@littlepress/ui-foundation-contracts";

export const CONFIRM_ACTION_NAME = "littlepress.confirm" as const;

export const HOST_ANSWER_ACTIONS: readonly AnswerAction[] = [
  {
    name: CONFIRM_ACTION_NAME,
    risk: "low",
    loading_behavior: "component",
    invokes_model: false,
    payload_schema: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: {
        id: { type: "string", minLength: 1, maxLength: 120 },
        label: { type: "string", minLength: 1, maxLength: 160 },
        note: { type: "string", maxLength: 400 },
      },
    },
  },
];

/** Renderer event a `<follow-up>` button sends; the Host starts a new user turn with its `query`. */
export const FOLLOW_UP_EVENT = "followUp" as const;

/** Renderer event a code or file source sends to be opened; DSH has no API to open one file, so the client declines it. */
export const OPEN_SOURCE_EVENT = "openSource" as const;

/** Added to the prompt when the turn's tool results produced citable sources. */
export const HOST_SOURCE_INSTRUCTIONS =
  "The sources below come from this turn's web_search, web_fetch and read results. Cite them with `<cite source=\"id\"/>` instead of markdown links.";

export const HOST_ANSWER_INSTRUCTIONS = [
  `Use \`${CONFIRM_ACTION_NAME}\` when the user needs to confirm an item or choice; it records a local Host receipt without calling the model.`,
  // Match the localized names people use when they ask for an inline tool.
  "When the user asks for a mini app, small tool, or interactive widget (e.g. 小程序, 小工具, mini app, 互动工具) without naming a target platform (such as WeChat Mini Program, iOS/Android app), standalone file, or repository code, build it inline in the answer with `<script-block>` rather than writing workspace files or opening a browser; in-session state that resets on reload is fine. If the user specifies a platform, file, or codebase deliverable, fulfill that as requested.",
].join("\n");

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const ALLOWED_CONFIRM_KEYS = new Set(["id", "label", "note"]);

export type ConfirmPayload = {
  id: string;
  label?: string;
  note?: string;
};

export function validateConfirmPayload(
  payload: unknown,
  zh = false,
): { ok: true; value: ConfirmPayload } | { ok: false; message: string } {
  if (!isPlainRecord(payload)) {
    return {
      ok: false,
      message: zh ? "操作参数必须是普通 JSON 对象。" : "Payload must be a plain JSON object.",
    };
  }
  for (const key of Object.keys(payload)) {
    if (!ALLOWED_CONFIRM_KEYS.has(key)) {
      return {
        ok: false,
        message: zh
          ? `确认操作包含不支持的字段 “${key}”。`
          : `Unexpected field "${key}" in ${CONFIRM_ACTION_NAME} payload.`,
      };
    }
  }
  const { id, label, note } = payload;
  if (typeof id !== "string" || id.trim().length === 0 || id.length > 120) {
    return {
      ok: false,
      message: zh
        ? "字段 “id” 必须是 1 到 120 个字符的非空字符串。"
        : 'Field "id" must be a non-empty string (1 to 120 characters).',
    };
  }
  if (label !== undefined && (typeof label !== "string" || label.trim().length === 0 || label.length > 160)) {
    return {
      ok: false,
      message: zh
        ? "字段 “label” 必须是 1 到 160 个字符的非空字符串。"
        : 'Field "label" must be a non-empty string (1 to 160 characters).',
    };
  }
  if (note !== undefined && (typeof note !== "string" || note.length > 400)) {
    return {
      ok: false,
      message: zh
        ? "字段 “note” 必须是最多 400 个字符的字符串。"
        : 'Field "note" must be a string up to 400 characters.',
    };
  }
  return {
    ok: true,
    value: {
      id: id.trim(),
      ...(label === undefined ? {} : { label: label.trim() }),
      ...(note === undefined ? {} : { note: note.trim() }),
    },
  };
}

/** Execute a declared Host answer action locally with zero model calls. */
export function executeHostAnswerAction(
  actionName: string,
  payload: unknown,
  locale = "en",
): ActionOutcome {
  const zh = locale.toLowerCase().startsWith("zh");
  if (actionName !== CONFIRM_ACTION_NAME) {
    return {
      status: "failed",
      code: "unknown_action",
      message: zh ? `不支持的宿主操作：${actionName}` : `Unknown Host action: ${actionName}`,
      retryable: false,
    };
  }
  const checked = validateConfirmPayload(payload, zh);
  if (!checked.ok) {
    return {
      status: "failed",
      code: "invalid_payload",
      message: checked.message,
      retryable: false,
    };
  }
  const { id, label, note } = checked.value;
  const title = label ? `${label} (${id})` : id;
  const suffix = note ? (zh ? `：${note}` : ` — ${note}`) : "";
  return {
    status: "succeeded",
    message: zh ? `已确认 ${title}${suffix}` : `Confirmed ${title}${suffix}`,
  };
}
