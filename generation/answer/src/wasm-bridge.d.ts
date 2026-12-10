declare module '../wasm/littlepress_answer_wasm.js' {
  export type SyncInitInput = BufferSource | WebAssembly.Module;
  export function initSync(module: { module: SyncInitInput } | SyncInitInput): unknown;

  export function takeLastPanic(): string | undefined;
  export function engineInfo(): string;
  export function authoringGuide(): string;
  export function authoringGuideSha256(): string;
  export function resolvePointer(data_json: string, pointer: string): string;
  export function httpsUrl(value: string, max_len?: number | null): string | undefined;
  export function asciiHttpsUrl(value: string, max_len?: number | null): string | undefined;
  export function imageReference(value: string, max_len?: number | null): string | undefined;
  export function linkReference(value: string, max_len?: number | null): string | undefined;
  export function displayText(value: string, max_len: number): string | undefined;
  export function stableId(value: string, max_len?: number | null): string | undefined;
  export function nfcKey(value: string): string;
  export function hasDuplicateNfcIds(ids: string[]): boolean;
  export function safeFilename(name: string, format: string): string;
  export function tableShape(value_json: string): string | undefined;
  export function unicodeClash(rows_json: string, columns: string[]): string | undefined;
  export function leadingBom(rows_json: string, columns: string[]): boolean;
  export function exported(path: string, exports: string[]): boolean;
  export function svgProgram(markup: string): string;
  export function svgFallback(markup: string): string;
  export function holdUnclosedMarks(block: string): string;
  export function openTail(text: string, lpmdx: boolean): string;
  export function compilePartialMarkdown(
    text: string,
    final_frame: boolean,
    highlight_callback?: Function | null,
  ): string;
  export function compileMarkdownAnswer(
    markdown: string,
    surface_id: string,
    catalog_id: string,
    done: boolean,
    widget_messages_json?: string | null,
    highlight_callback?: Function | null,
  ): string;
  export function compileLpmdx(
    text: string,
    options_json?: string | null,
    highlight_callback?: Function | null,
    typeset_callback?: Function | null,
    script_check_callback?: Function | null,
    validate_payload_callback?: Function | null,
    open_tail?: (source: string) => string,
  ): string;
  export function compilePartial(
    text: string,
    format: string,
    options_json?: string | null,
    highlight_callback?: Function | null,
    typeset_callback?: Function | null,
    script_check_callback?: Function | null,
    validate_payload_callback?: Function | null,
  ): string;
  export function compileAnswer(
    request_json: string,
    highlight_callback?: Function | null,
    typeset_callback?: Function | null,
    script_check_callback?: Function | null,
    validate_payload_callback?: Function | null,
  ): string;
  export function tagAttrsJson(): string;
  export function iconNames(): string[];
  export function extractScriptPrograms(text: string, final_frame: boolean): string[];
  export function linkTarget(href: string): string | undefined;
  export function plainText(component_json: string): string;
  export function normalizeInputBound(value: string, input_type: string): string | undefined;
  export function dataWrites(data_json: string): string;
  export function appendWidget(
    components_json: string,
    data_model_json: string,
    widget_messages_json: string,
  ): string;
  export function foldMessages(messages_json: string): string;
  export function setPointer(document_json: string, pointer: string, value_json: string): string;
  export function parseTag(text: string, start: number): string;
  export function scanTags(text: string, final_frame: boolean): string;
  export function declaredPaths(text: string, data_json: string): string;
}
