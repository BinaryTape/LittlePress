// Split a finished code block into coloured tokens, so renderers need no highlighter.
//
// Renderers only colour each token by its kind with the style pack's colours; the kinds are the ten in
// `LPCodeBlock_Default`. Tokens always spell the code exactly; if they would not (an unknown language, a
// lexer that rewrites text, too many tokens) the block gets none and is drawn plain.
//
// Python uses pygments; this port uses highlight.js, so token boundaries may differ from Python's.
//
// highlight.js ships about 190 languages (1.8 MB bundled). The compiler registers its common set (36,
// from `highlight.js/lib/common`) plus the extras below that answers often use; any other language is
// unknown and its block is drawn plain.
import hljs from 'highlight.js/lib/common';
import apache from 'highlight.js/lib/languages/apache';
import armasm from 'highlight.js/lib/languages/armasm';
import clojure from 'highlight.js/lib/languages/clojure';
import cmake from 'highlight.js/lib/languages/cmake';
import dart from 'highlight.js/lib/languages/dart';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import elixir from 'highlight.js/lib/languages/elixir';
import erlang from 'highlight.js/lib/languages/erlang';
import fortran from 'highlight.js/lib/languages/fortran';
import fsharp from 'highlight.js/lib/languages/fsharp';
import gradle from 'highlight.js/lib/languages/gradle';
import groovy from 'highlight.js/lib/languages/groovy';
import haskell from 'highlight.js/lib/languages/haskell';
import http from 'highlight.js/lib/languages/http';
import julia from 'highlight.js/lib/languages/julia';
import latex from 'highlight.js/lib/languages/latex';
import lisp from 'highlight.js/lib/languages/lisp';
import mathematica from 'highlight.js/lib/languages/mathematica';
import matlab from 'highlight.js/lib/languages/matlab';
import nginx from 'highlight.js/lib/languages/nginx';
import nix from 'highlight.js/lib/languages/nix';
import ocaml from 'highlight.js/lib/languages/ocaml';
import pgsql from 'highlight.js/lib/languages/pgsql';
import powershell from 'highlight.js/lib/languages/powershell';
import properties from 'highlight.js/lib/languages/properties';
import protobuf from 'highlight.js/lib/languages/protobuf';
import scala from 'highlight.js/lib/languages/scala';
import scheme from 'highlight.js/lib/languages/scheme';
import verilog from 'highlight.js/lib/languages/verilog';
import vhdl from 'highlight.js/lib/languages/vhdl';
import vim from 'highlight.js/lib/languages/vim';
import x86asm from 'highlight.js/lib/languages/x86asm';

const EXTRA_LANGUAGES = { apache, armasm, clojure, cmake, dart, dockerfile, elixir, erlang, fortran, fsharp, gradle, groovy, haskell, http, julia, latex, lisp, mathematica, matlab, nginx, nix, ocaml, pgsql, powershell, properties, protobuf, scala, scheme, verilog, vhdl, vim, x86asm };
for (const [name, language] of Object.entries(EXTRA_LANGUAGES)) hljs.registerLanguage(name, language);

export const MAX_TOKENS = 8000;

export interface CodeToken {
  text: string;
  kind: string;
}

const CACHE_SIZE = 256;

/** highlight.js scope (without the `hljs-` prefix) to token kind; unlisted scopes inherit their parent's kind. */
const SCOPE_KINDS: Record<string, string> = {
  comment: 'comment',
  doctag: 'comment',
  quote: 'comment',
  meta: 'comment',
  keyword: 'keyword',
  literal: 'keyword',
  'selector-tag': 'keyword',
  type: 'type',
  built_in: 'function',
  string: 'string',
  regexp: 'string',
  'meta-string': 'string',
  number: 'number',
  variable: 'variable',
  'template-variable': 'variable',
  attr: 'variable',
  attribute: 'variable',
  property: 'variable',
  name: 'variable',
  symbol: 'variable',
  'selector-id': 'variable',
  'selector-class': 'variable',
  'selector-attr': 'variable',
  operator: 'operator',
  punctuation: 'punctuation',
};

function scopeKind(classes: string): string | null {
  const names = classes.split(/\s+/).filter(Boolean);
  const scope = names.find((name) => name.startsWith('hljs-'))?.slice(5) ?? '';
  if (scope === 'title') {
    // `title function_` is a function name, `title class_` a type name; a bare title reads as a function.
    return names.includes('class_') ? 'type' : 'function';
  }
  if (scope === 'keyword' && names.includes('type_')) return 'type';
  return SCOPE_KINDS[scope] ?? null;
}

function unescapeHtml(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|#x27);/g, (_, name: string) =>
    ({ amp: '&', lt: '<', gt: '>', quot: '"', '#x27': "'" })[name] as string);
}

const cache = new Map<string, CodeToken[] | null>();

function tokenize(code: string, language: string): CodeToken[] | null {
  if (!hljs.getLanguage(language)) return null;
  let html: string;
  try {
    html = hljs.highlight(code, { language, ignoreIllegals: true }).value;
  } catch {
    return null;
  }
  const merged: CodeToken[] = [];
  const stack: (string | null)[] = [];
  const push = (text: string): void => {
    if (!text) return;
    let kind = 'plain';
    for (let index = stack.length - 1; index >= 0; index -= 1) {
      const candidate = stack[index];
      if (candidate) {
        kind = candidate;
        break;
      }
    }
    const last = merged[merged.length - 1];
    if (last && last.kind === kind) last.text += text;
    else merged.push({ text, kind });
  };
  const pattern = /<span class="([^"]*)">|<\/span>|[^<]+/g;
  for (const match of html.matchAll(pattern)) {
    if (match[1] !== undefined) stack.push(scopeKind(match[1]));
    else if (match[0] === '</span>') stack.pop();
    else push(unescapeHtml(match[0]));
  }
  if (merged.length > MAX_TOKENS || merged.map((token) => token.text).join('') !== code) return null;
  return merged;
}

/** The tokens of `code` in `language`, or null when it should be drawn plain. */
export function codeTokens(code: string, language: string | null | undefined): CodeToken[] | null {
  if (!language) return null;
  const key = `${language.toLowerCase()}\u0000${code}`;
  let tokens = cache.get(key);
  if (tokens === undefined) {
    tokens = tokenize(code, language.toLowerCase());
    if (cache.size >= CACHE_SIZE) cache.delete(cache.keys().next().value as string);
    cache.set(key, tokens);
  }
  return tokens === null ? null : tokens.map((token) => ({ ...token }));
}
