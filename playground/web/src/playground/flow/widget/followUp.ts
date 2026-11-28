/**
 * Next steps the reader picks at the end of a card (decided 2026-10-27). LittlePress only draws
 * them: the Host gives the options as data and handles the pick. Here the Playground is that
 * Host, to show one way of doing it, and none of this goes into the SDK or the contract.
 *
 * - The Playground declares one low-risk row action that calls the model again. A question sent
 *   alone then gets 2-4 options from the knowledge call (Cloud's stand-in for the Host's agent),
 *   and the widget draws them as a tappable list at the end.
 * - A pick starts the next run itself: the pick is the question, and the earlier turns travel in
 *   `instructions` (the question holds at most 1,000 characters), ahead of the reader's own.
 *
 * Values are imported only from this folder, so Node can run the tests directly.
 */
import type { MaterialSource } from "../materialNote.ts";
import type { WidgetActionCapability } from "./chatPlaygroundTypes";

export const FOLLOW_UP_ACTION_NAME = "followup.choose";

export const followUpAction: WidgetActionCapability = {
  name: FOLLOW_UP_ACTION_NAME,
  label: "Ask next",
  risk: "low",
  loading_behavior: "component",
  invokes_model: true,
  payload_schema: {
    type: "object",
    additionalProperties: false,
    properties: { id: { type: "string" }, label: { type: "string" } },
    required: ["id", "label"],
  },
  payload_bindings: { id: { source: "item", path: "/id" }, label: { source: "item", path: "/label" } },
};

/** A request holds at most 8 actions; the Host's own come first. */
const MAX_ACTIONS = 8;
/** `instructions` holds at most 10,000 characters. */
export const MAX_INSTRUCTIONS = 10_000;
const MAX_DATA_CHARACTERS = 6_000;

/** The actions of a request sent without material: the Host's own plus the next-step one. */
export function withFollowUpAction(actions: readonly WidgetActionCapability[]): WidgetActionCapability[] {
  if (actions.some((action) => action.name === FOLLOW_UP_ACTION_NAME) || actions.length >= MAX_ACTIONS) return [...actions];
  return [...actions, followUpAction];
}

/**
 * One earlier turn: the question the reader typed (null when the turn was itself a pick) and the
 * next step they picked from its card.
 */
export type FollowUpTurn = { question: string | null; pick: string };

/** The pick an action carries, or null when it is not a usable next step. */
export function followUpPick(name: string, payload: unknown): { id: string; label: string } | null {
  if (name !== FOLLOW_UP_ACTION_NAME || !payload || typeof payload !== "object") return null;
  const { id, label } = payload as Record<string, unknown>;
  if (typeof id !== "string" || typeof label !== "string" || !label.trim()) return null;
  return { id, label: label.trim() };
}

/** The data a card shows, as the artifact carries it (`createSurface.dataModel.data`). */
export function artifactData(artifact: unknown): unknown {
  const messages = (artifact as { messages?: unknown[] } | null)?.messages;
  if (!Array.isArray(messages)) return null;
  for (const message of messages) {
    const surface = (message as { createSurface?: { dataModel?: { data?: unknown } } })?.createSurface;
    if (surface?.dataModel && "data" in surface.dataModel) return surface.dataModel.data;
  }
  return null;
}

/**
 * The data as JSON within `limit` characters, cut after a whole record (a `}` or `]` followed by a
 * comma) rather than inside one; `…` marks that records were left out.
 */
function compactJson(value: unknown, limit: number): string {
  const text = JSON.stringify(value ?? null);
  if (text.length <= limit) return text;
  if (limit < 2) return "";
  const head = text.slice(0, limit - 1);
  const boundary = Math.max(head.lastIndexOf("},"), head.lastIndexOf("],"));
  return `${boundary > 0 ? head.slice(0, boundary + 1) : head}…`;
}

/**
 * The next run's `instructions`: the earlier turns, the data of the card the reader picked from,
 * and the reader's own instructions after them, kept whole. Sample data stays marked as made up,
 * so the next answer does not take it for facts the reader gave.
 *
 * When space runs short, what goes first is the oldest: the data is cut after whole records, then
 * the earliest turns are left out. The note on what the data is, the last turn and the closing
 * line always stay: when even they do not fit beside the reader's own instructions, this returns
 * null and the pick is not sent, rather than dropping the note that sample data is made up.
 */
export function followUpInstructions(options: {
  turns: readonly FollowUpTurn[];
  data: unknown;
  source: MaterialSource | null;
  own: string | null;
}): string | null {
  const own = options.own?.trim() ?? "";
  const room = MAX_INSTRUCTIONS - (own ? own.length + 2 : 0);
  const turnLines = options.turns.map((turn) => [
    ...(turn.question ? [`- The user asked: ${turn.question}`] : []),
    `- Then the user picked: ${turn.pick}`,
  ]);
  const note = options.source === "sample_data"
    ? "The last card showed this illustrative sample data. It is made up, not real, and only says what the pick refers to:"
    : "The last card showed this data, only to say what the pick refers to:";
  const closing = "The question below is the user's last pick.";
  const build = (turns: string[][], data: string) =>
    ["Earlier in this conversation:", ...turns.flat(), note, ...(data ? [data] : []), closing].join("\n");
  let turns = turnLines;
  // Without data, how much the turns and fixed lines take; the data gets what is left.
  let data = compactJson(options.data, Math.min(MAX_DATA_CHARACTERS, Math.max(0, room - build(turns, "").length - 1)));
  // Still too long: leave out the earliest turns, never the last one.
  while (build(turns, data).length > room && turns.length > 1) {
    turns = turns.slice(1);
    data = compactJson(options.data, Math.min(MAX_DATA_CHARACTERS, Math.max(0, room - build(turns, "").length - 1)));
  }
  const context = build(turns, data);
  if (context.length > room) return null;
  return own ? `${context}\n\n${own}` : context;
}
