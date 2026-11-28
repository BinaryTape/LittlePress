import { createLucideIcon } from "lucide-react";

/**
 * Playground's icon: an answer in the chat that is a UI, drawn as lucide's message bubble with a
 * small bar chart inside. Lucide has no icon for that, so it is drawn here on lucide's 24 px grid
 * with its strokes, and takes the same props as any lucide icon.
 */
export const PlaygroundIcon = createLucideIcon("playground", [
  ["path", { d: "M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z", key: "bubble" }],
  ["path", { d: "M8 14v-3", key: "bar-short" }],
  ["path", { d: "M12 14V7", key: "bar-tall" }],
  ["path", { d: "M16 14V9", key: "bar-middle" }],
]);
