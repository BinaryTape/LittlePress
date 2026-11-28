// The compiler's exit check: every message it sends passes the catalog, properties included.
// Ported from generation/src/littlepress_generation/answer/checks.py.
//
// The catalog pass (the pinned A2UI envelope with the LittlePress catalog installed) is the
// precompiled validator `validateCatalogMessages` of `@littlepress/ui-foundation-contracts`. It
// accepts and rejects the same inputs as Python's `validate_catalog_messages`; message wording
// differs from jsonschema's. `setCatalogMessageValidator` swaps it, for tests.

import { validateCatalogMessages } from '@littlepress/ui-foundation-contracts/catalog-validation';

/** One schema failure: a JSON path under `/a2ui/messages` and the validator's message. */
export interface CatalogIssue {
  path: string;
  message: string;
}

/** Validate a non-empty message list against the catalog; return every failure found. */
export type CatalogMessageValidator = (messages: unknown[]) => CatalogIssue[];

/** The compiled answer failed catalog validation; nothing is returned rather than a broken surface. */
export class AnswerCompileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AnswerCompileError';
  }
}

let installed: CatalogMessageValidator = validateCatalogMessages;

/** Install the catalog pass used by `checkMessages` (`undefined` restores the default); returns the previous one. */
export function setCatalogMessageValidator(validator: CatalogMessageValidator | undefined): CatalogMessageValidator {
  const previous = installed;
  installed = validator ?? validateCatalogMessages;
  return previous;
}

/** Validate messages against the catalog (component properties included) or throw. */
export function checkMessages<T extends Record<string, unknown>>(
  messages: T[],
  validator: CatalogMessageValidator = installed,
): T[] {
  // Like the Python validator, anything that is not a non-empty list has nothing to check.
  if (!Array.isArray(messages) || messages.length === 0) return messages;
  const errors = validator(messages);
  if (errors.length > 0) {
    throw new AnswerCompileError(
      errors.slice(0, 3).map((error) => `${error.path}: ${Array.from(error.message).slice(0, 300).join('')}`).join('; '),
    );
  }
  return messages;
}
