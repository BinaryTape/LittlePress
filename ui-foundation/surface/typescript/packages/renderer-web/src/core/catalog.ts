export {
  foundationCatalogId,
  foundationCatalogVersion,
  foundationComponentNames,
  foundationWireComponentAliases,
  foundationWireComponentNames,
} from "./catalog.generated.ts";
import {
  foundationComponentNames,
  foundationWireComponentAliases,
  foundationWireComponentNames,
} from "./catalog.generated.ts";

export type FoundationComponentName = (typeof foundationComponentNames)[number];

/** Wire aliases generated from the Foundation catalog's canonical mapping. */
export const legacyFoundationComponentAliases: Readonly<Record<string, string>> =
  foundationWireComponentAliases;

export const foundationKnownComponents: ReadonlySet<string> = new Set([
  ...foundationComponentNames,
  ...foundationWireComponentNames,
]);
