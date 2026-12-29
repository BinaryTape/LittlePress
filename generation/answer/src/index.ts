// The TypeScript face of the LP-MDX answer compiler, used in-process by the DSH plugin. The compiler is the
// shared Rust core in generation/answer-core/ (built to WASM in wasm/); the Python face in
// generation/src/littlepress_generation/answer/ wraps the same core, and test/parity/ pins both to the same
// output. Only the public API is exported.

export {
  ANSWER_AUTHORING, ANSWER_SOURCE, LPMDX_AUTHORING, AnswerRequestRejected, compileAnswerArtifact,
  type CompileAnswerArtifactOptions,
} from './artifact.js';
export { mayHaveScript } from './_core.js';
export { AnswerCompileError } from './checks.js';
export { authoringGuide, authoringGuideSha256 } from './guide.js';
export {
  ANSWER_STATE_PATH, AnswerStream, compilePartial,
  type AnswerFormat, type AnswerStreamOptions, type CompilePartialOptions, type Message,
} from './streaming.js';
export { Compiled } from './markdown.js';
export type { AnswerAction } from './mdx.js';
export { MathTypesetter, defaultTypesetter, type Typesetter, type MathTypesetterOptions } from './typeset.js';
export {
  AegisScriptChecker, aegisRunner, defaultScriptChecker, type AegisCheckerSource, type ScriptCheck, type ScriptChecker, type ScriptStatus,
} from './scripts.js';
export { LITTLEPRESS_CATALOG_ID, LITTLEPRESS_CATALOG_VERSION } from '@littlepress/contracts/catalog-validation';
