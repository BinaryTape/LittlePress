// Compile a whole answer into a SurfaceArtifact (the Host-facing entry).
// Ported from generation/src/littlepress_generation/answer/artifact.py.
//
// The compiler itself lives in `compiler.ts`; this module turns an `AnswerCompileRequest` into the
// standard artifact. Compiling calls no model and keeps no state: any request can be replayed on its own,
// and a retry sends the whole text again. `run_id` is `compile.` plus a digest and only correlates logs;
// there is no run to query, cancel or refresh.

import { createHash } from 'node:crypto';

import {
  A2UI_PROTOCOL_DESCRIPTOR, CONTRACT_VERSION, validateContract,
  type AnswerCompileRequest, type SurfaceArtifact,
} from '@littlepress/ui-foundation-contracts';
import {
  LITTLEPRESS_CATALOG_ID, LITTLEPRESS_CATALOG_VERSION, validateCatalogComponent, validateCatalogMessages,
  type CatalogComponentIssue,
} from '@littlepress/ui-foundation-contracts/catalog-validation';

import { AnswerCompileError } from './checks.js';
import { compileAnswer } from './compiler.js';
import type { ScriptChecker } from './scripts.js';
import type { Typesetter } from './typeset.js';

/** Source descriptor stamped on every compiled answer artifact. */
export const ANSWER_SOURCE = { id: 'littlepress.answer-compiler', version: '0.1' } as const;
/** Authoring descriptor of a plain Markdown answer. */
export const ANSWER_AUTHORING = { id: 'littlepress.answer-markdown', version: '0.1' } as const;
/** Authoring descriptor of an LP-MDX answer. */
export const LPMDX_AUTHORING = { id: 'littlepress.answer-lp-mdx', version: '0.1' } as const;

/**
 * The request is well formed but cannot be compiled; `code` names why for the Host. `path` points at what
 * the Host sent, when the reason is one place in it. A request that fails the `AnswerCompileRequest`
 * contract itself is refused with code `invalid_request` (Python raises a pydantic `ValidationError`).
 */
export class AnswerRequestRejected extends Error {
  readonly code: string;
  readonly path: string;

  constructor(code: string, message: string, options: { path?: string } = {}) {
    super(message);
    this.name = 'AnswerRequestRejected';
    this.code = code;
    this.path = options.path ?? '';
  }
}

export interface CompileAnswerArtifactOptions {
  scripts?: ScriptChecker;
  typesetter?: Typesetter;
}

const unescapePointer = (segment: string): string => segment.replaceAll('~1', '/').replaceAll('~0', '~');

/** What the value failed, named by the rule alone: a schema message quotes the value. */
function rule(issues: CatalogComponentIssue[], chosen: CatalogComponentIssue): string {
  const { keyword, params } = chosen;
  if (keyword === 'required') {
    const missing = issues.filter((issue) => issue.keyword === 'required' && issue.path === chosen.path)
      .map((issue) => `'${String(issue.params.missingProperty)}'`);
    return `missing required ${missing.join(', ')}`;
  }
  if (keyword === 'additionalProperties' || keyword === 'unevaluatedProperties') return 'has a property the catalog does not define';
  if (keyword === 'type') {
    const types = String(params.type).split(',');
    return `must be of type ${types.length > 1 ? `[${types.map((type) => `'${type}'`).join(', ')}]` : types[0]}`;
  }
  if (keyword === 'enum' || keyword === 'const') return 'is not one of the allowed values';
  const renamed: Record<string, string> = {
    minLength: 'minLength', maxLength: 'maxLength', minItems: 'minItems', maxItems: 'maxItems',
    minimum: 'minimum', maximum: 'maximum',
  };
  if (keyword in renamed) return `breaks ${keyword} ${String(params.limit)}`;
  return `breaks the ${keyword} rule`;
}

/** The failure to report for one component: the shallowest, the first of those, as `best_match` picks it. */
function chooseIssue(issues: CatalogComponentIssue[]): CatalogComponentIssue {
  const depth = (issue: CatalogComponentIssue): number => (issue.path ? issue.path.split('/').length - 1 : 0);
  const weak = (issue: CatalogComponentIssue): number => (issue.keyword === 'anyOf' || issue.keyword === 'oneOf' ? 1 : 0);
  return issues.reduce((best, issue) => {
    if (depth(issue) !== depth(best)) return depth(issue) < depth(best) ? issue : best;
    return weak(issue) < weak(best) ? issue : best;
  });
}

/** The first place the Widget fails the catalog, as a pointer into the request and a rule. */
function widgetProblem(messages: Record<string, any>[]): [string, string] | null {
  if (validateCatalogMessages(messages).length === 0) return null; // The quick pass, for every valid Widget.
  for (const [index, message] of messages.entries()) {
    const base = `/widget/messages/${index}`;
    for (const kind of ['createSurface', 'updateComponents']) {
      const components = message?.[kind]?.components;
      if (!Array.isArray(components)) continue;
      for (const [at, component] of components.entries()) {
        const issues = validateCatalogComponent(component);
        if (issues === undefined || issues.length === 0) continue;
        const chosen = chooseIssue(issues);
        const inner = chosen.path ? chosen.path.split('/').slice(1).map((part) => `/${unescapePointer(part)}`).join('') : '';
        return [`${base}/${kind}/components/${at}${inner}`, rule(issues, chosen)];
      }
    }
    const [first] = validateCatalogMessages([message]);
    if (first !== undefined) {
      const inner = first.path.slice('/a2ui/messages'.length).split('/').slice(2).map((part) => `/${unescapePointer(part)}`).join('');
      return [`${base}${inner}`, 'breaks the schema rule'];
    }
  }
  return null;
}

/** Python's `exclude_none`: a key holding `null` is left out, at any depth of an object. */
function excludeNone(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(excludeNone);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null && item !== undefined)
      .map(([key, item]) => [key, excludeNone(item)]));
  }
  return value;
}

function scriptAsset(assetKey: string, program: Uint8Array): Record<string, unknown> {
  return {
    asset_key: assetKey, media_type: 'text/javascript', size_bytes: program.length,
    sha256: createHash('sha256').update(program).digest('hex'), content_base64: Buffer.from(program).toString('base64'),
  };
}

function digest(surfaceId: string, revision: number): string {
  return createHash('sha256').update(`${surfaceId}\n${revision}`, 'utf8').digest('hex').slice(0, 32);
}

/**
 * Compile `request` into a `SurfaceArtifact` (as JSON) for its `revision`.
 *
 * An LP-MDX answer's script blocks are checked by `scripts` and its formulas typeset by `typesetter`
 * (each the process default when omitted); the artifact's `scripts` carry the compiled program of each
 * script block drawn, and its data model the outlines of every glyph its formulas draw.
 *
 * Rejects with `AnswerRequestRejected`: `invalid_request` when the request breaks its contract,
 * `invalid_widget` when the Widget's messages fail the catalog, or `widget_conflict` when the Widget's data
 * would replace the answer's.
 */
export async function compileAnswerArtifact(
  request: AnswerCompileRequest,
  options: CompileAnswerArtifactOptions = {},
): Promise<SurfaceArtifact> {
  const issues = validateContract('AnswerCompileRequest', request);
  if (issues.length) {
    const [issue] = issues;
    throw new AnswerRequestRejected('invalid_request', `The request does not match its contract: ${issue.path} ${issue.message}`, { path: issue.path });
  }
  // The Widget joins only a finished answer: while streaming, each new snapshot would otherwise reset
  // whatever the user just typed into it.
  const widget = request.done ? request.widget ?? null : null;
  if (widget !== null) {
    // The artifact's envelope was checked on the way in, not its components' properties: a Widget that
    // fails the catalog is the caller's to fix, not a fault of the compiler. The reason names the place
    // and the rule, never the Widget's own values.
    const problem = widgetProblem(widget.messages);
    if (problem !== null) {
      const [path, reason] = problem;
      throw new AnswerRequestRejected('invalid_widget', `The Widget does not match the catalog: ${path} ${reason}.`, { path });
    }
  }
  const format = request.format ?? 'markdown';
  let bundle;
  try {
    bundle = await compileAnswer(request.answer, {
      surfaceId: request.surface_id, catalogId: LITTLEPRESS_CATALOG_ID, widgetMessages: widget?.messages ?? null,
      done: request.done, format, actions: request.actions, data: request.data, exports: request.exports,
      sources: request.sources, entities: request.entities, scripts: options.scripts,
      typesetter: options.typesetter,
    });
  } catch (error) {
    if (error instanceof AnswerCompileError && error.message.includes('would replace the answer')) {
      throw new AnswerRequestRejected('widget_conflict', error.message);
    }
    throw error;
  }
  const id = digest(request.surface_id, request.revision);
  const scripts = [...(bundle.scripts ?? new Map<string, Uint8Array>())].map(([key, program]) => scriptAsset(key, program));
  const artifact = excludeNone({
    contract_version: CONTRACT_VERSION,
    artifact_id: `answer.${id}`,
    request_id: request.request_id,
    run_id: `compile.${id}`,
    surface_id: request.surface_id,
    revision: request.revision,
    protocol: { ...A2UI_PROTOCOL_DESCRIPTOR },
    catalog: { id: LITTLEPRESS_CATALOG_ID, version: LITTLEPRESS_CATALOG_VERSION },
    messages: bundle.messages,
    source: { ...ANSWER_SOURCE },
    authoring: { ...(format === 'lp-mdx' ? LPMDX_AUTHORING : ANSWER_AUTHORING) },
    // Notes for the Host's logs only; a Markdown answer never has any.
    diagnostics: bundle.diagnostics?.length ? bundle.diagnostics : null,
    // Programs the Host keeps with the answer; the blocks in `messages` name them by asset key.
    scripts: scripts.length ? scripts : null,
  }) as SurfaceArtifact;
  const problems = validateContract('SurfaceArtifact', artifact);
  if (problems.length) throw new Error(`the compiled artifact breaks its contract: ${problems[0].path} ${problems[0].message}`);
  return artifact;
}
