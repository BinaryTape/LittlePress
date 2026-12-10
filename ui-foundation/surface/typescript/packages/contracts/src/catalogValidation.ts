import firstError from "./generated/littlepressCatalogFirstErrorValidator.cjs";
import validators from "./generated/littlepressCatalogValidator.cjs";

const validate = validators.messages;
const accepts = firstError.messages;

export { LITTLEPRESS_CATALOG_ID, LITTLEPRESS_CATALOG_VERSION } from "./generated/littlepressCatalog.js";

export type CatalogMessageIssue = { path: string; message: string };

/**
 * Validates A2UI messages against the pinned A2UI v1.0 schemas with the LittlePress
 * catalog installed, like the Python `validate_catalog_messages`. `path` is
 * `/a2ui/messages[/<index>/...]` using the instance path. A non-array or empty list
 * reports nothing, matching Python (the envelope pass owns that check).
 */
export function validateCatalogMessages(messages: unknown): CatalogMessageIssue[] {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  // Both validators give the same verdict (see the agreement test); the full pass only runs to list
  // every error of a rejected list.
  if (accepts(messages) || validate(messages)) return [];
  return (validate.errors ?? []).map((error) => ({
    path: `/a2ui/messages${error.instancePath}`,
    message: error.message ?? error.keyword,
  }));
}

export type CatalogComponentIssue = {
  /** JSON Pointer inside the component (`""` for the component itself). */
  path: string;
  keyword: string;
  params: Record<string, unknown>;
  message: string;
};

/**
 * Validates one component against its own catalog schema, reporting every failure inside it.
 * Returns `undefined` when the catalog has no component of that name.
 */
export function validateCatalogComponent(component: unknown): CatalogComponentIssue[] | undefined {
  const name = typeof component === "object" && component !== null ? (component as { component?: unknown }).component : undefined;
  const check = typeof name === "string" && name !== "messages" && Object.hasOwn(validators, name) ? validators[name] : undefined;
  if (check === undefined) return undefined;
  if (check(component)) return [];
  return (check.errors ?? []).map((error) => ({
    path: error.instancePath,
    keyword: error.keyword,
    params: error.params as Record<string, unknown>,
    message: error.message ?? error.keyword,
  }));
}
