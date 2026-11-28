/** Controlled public icon names. The full Atlas icon index remains private. */
export { lucideIconNames } from "./catalog.generated.ts";
import { lucideIconNames } from "./catalog.generated.ts";

export type LucideIconName = (typeof lucideIconNames)[number];

const lucideIconNameSet: ReadonlySet<string> = new Set(lucideIconNames);

export function isLucideIconName(value: unknown): value is LucideIconName {
  return typeof value === "string" && lucideIconNameSet.has(value);
}
