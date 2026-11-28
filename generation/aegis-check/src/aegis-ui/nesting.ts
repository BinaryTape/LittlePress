/**
 * The JSX compiler and parser are native code that recurse once per nesting level. A few
 * thousand levels overflow their stack and end the whole Node process, which no `try` can
 * catch, so the source is measured with one linear pass before either of them sees it.
 *
 * The pass is a light tokenizer, not a parser: it skips comments, strings, template text,
 * regular expressions and JSX text, and counts open brackets, open JSX elements and type
 * argument brackets. Other shapes nest without brackets: right-associative operators (`=`,
 * `=>`, `?`, `:`, `**`), `new`, calls and tagged templates on a call's result, and `if`, `for`,
 * `while` or a label without a block. A run of those without a `;`, `,`, `{` or `}` in between
 * is counted as well, against its own, higher limit: a program written without semicolons has
 * long runs of `const name: Type = value` lines that are not nested at all, and 300 of them
 * must not be refused.
 *
 * The limits sit about five times below where the compiler gives out (measured on Node 24,
 * macOS arm64: 2560 nested JSX elements, 5120 brackets, 9216 chained arrows, more for every
 * other chain), and real programs stay far below them.
 *
 * This is a courtesy to the author, not the defence. A light tokenizer can be led astray (a
 * regular expression after `)` is read as a division, and what follows it is then skipped),
 * and long chains of ordinary operators (`1+1+1+…`, `!!!…x`) are not counted at all. Source
 * that is not trusted must be checked in a process of its own: `scripts/ui-check.mjs` is that
 * entry, and a caller treats a killed check as an error, not as a verdict on the program.
 */
export const UI_NESTING_LIMIT = 512;
export const UI_CHAIN_LIMIT = 2048;

export interface NestingProblem {
  /** Offset in the source where the limit was passed. */
  offset: number;
  kind: "nesting" | "operators";
}

type Context = "(" | "[" | "{" | "${" | "template" | "tag" | "children";

const EXPRESSION_KEYWORDS = new Set(["return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "yield", "await", "instanceof"]);
const CHAIN_KEYWORDS = new Set(["new", "if", "for", "while", "with"]);
const isWord = (code: number) => (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 36 || code === 95 || code > 127;
const isSpace = (char: string) => char === " " || char === "\t" || char === "\n" || char === "\r" || char === "\f" || char === "\v";

/** `<T,>` or `<T extends X>` before a generic arrow function, which is not a JSX element. */
function typeParameters(source: string, index: number): boolean {
  while (index < source.length && isWord(source.charCodeAt(index))) index++;
  while (index < source.length && isSpace(source[index])) index++;
  return source[index] === "," || source.startsWith("extends", index);
}

export function findNestingProblem(source: string, limit = UI_NESTING_LIMIT, chainLimit = UI_CHAIN_LIMIT): NestingProblem | null {
  const stack: Context[] = [];
  const length = source.length;
  // What came before the current position in code: decides whether `/` starts a regular
  // expression and whether `<` starts a JSX element.
  let previous: "start" | "word" | "keyword" | "close" | "punctuator" = "start";
  let angles = 0, operators = 0;
  let index = 0;
  const deep = () => stack.length + angles > limit;
  const separate = () => { operators = 0; angles = 0; };
  const expressionStart = () => previous === "start" || previous === "punctuator" || previous === "keyword";

  while (index < length) {
    const top = stack[stack.length - 1];
    const char = source[index];

    if (top === "template") {
      if (char === "\\") { index += 2; continue; }
      if (char === "`") { stack.pop(); index++; previous = "close"; continue; }
      if (char === "$" && source[index + 1] === "{") { stack.push("${"); index += 2; previous = "punctuator"; separate(); if (deep()) return { offset: index, kind: "nesting" }; continue; }
      index++; continue;
    }
    if (top === "children") {
      if (char === "{") { stack.push("{"); index++; previous = "punctuator"; separate(); if (deep()) return { offset: index, kind: "nesting" }; continue; }
      if (char === "<") {
        if (source[index + 1] === "/") {
          const end = source.indexOf(">", index);
          index = end < 0 ? length : end + 1;
          stack.pop(); previous = "close"; continue;
        }
        index++;
        if (source[index] === ">") { stack.push("children"); index++; } else stack.push("tag");
        if (deep()) return { offset: index, kind: "nesting" };
        continue;
      }
      index++; continue;
    }
    if (top === "tag") {
      if (char === "\"" || char === "'") { const end = source.indexOf(char, index + 1); index = end < 0 ? length : end + 1; continue; }
      if (char === "{") { stack.push("{"); index++; previous = "punctuator"; separate(); if (deep()) return { offset: index, kind: "nesting" }; continue; }
      if (char === "/" && source[index + 1] === ">") { stack.pop(); index += 2; previous = "close"; continue; }
      if (char === ">") { stack[stack.length - 1] = "children"; index++; continue; }
      index++; continue;
    }

    // Code.
    // A `<` after a name may open type arguments or be a comparison. Type arguments that nest
    // deeply are written on one line; comparisons on separate lines are separate statements.
    if (isSpace(char)) { if (char === "\n") angles = 0; index++; continue; }
    const code = source.charCodeAt(index);
    if (isWord(code)) {
      const start = index;
      while (index < length && isWord(source.charCodeAt(index))) index++;
      const word = source.slice(start, index);
      previous = EXPRESSION_KEYWORDS.has(word) ? "keyword" : "word";
      if (CHAIN_KEYWORDS.has(word) && ++operators > chainLimit) return { offset: index, kind: "operators" };
      continue;
    }
    const next = source[index + 1];
    if (char === "/" && next === "/") { const end = source.indexOf("\n", index); index = end < 0 ? length : end + 1; angles = 0; continue; }
    if (char === "/" && next === "*") { const end = source.indexOf("*/", index + 2); index = end < 0 ? length : end + 2; continue; }
    if (char === "\"" || char === "'") {
      index++;
      while (index < length && source[index] !== char && source[index] !== "\n") index += source[index] === "\\" ? 2 : 1;
      index++; previous = "close"; continue;
    }
    if ((char === "`" || char === "(") && previous === "close" && ++operators > chainLimit) return { offset: index, kind: "operators" };
    if (char === "`") { stack.push("template"); index++; if (deep()) return { offset: index, kind: "nesting" }; continue; }
    if (char === "/" && expressionStart()) {
      index++;
      let inClass = false;
      while (index < length && source[index] !== "\n") {
        const at = source[index];
        if (at === "\\") { index += 2; continue; }
        if (at === "[") inClass = true; else if (at === "]") inClass = false; else if (at === "/" && !inClass) break;
        index++;
      }
      index++;
      while (index < length && isWord(source.charCodeAt(index))) index++;
      previous = "close"; continue;
    }
    if (char === "(" || char === "[" || char === "{") {
      stack.push(char); index++; previous = "punctuator";
      if (char === "{") separate();
      if (deep()) return { offset: index, kind: "nesting" };
      continue;
    }
    if (char === ")" || char === "]" || char === "}") {
      const open = top === "(" || top === "[" || top === "{" || top === "${";
      if (open) stack.pop();
      if (char === "}") separate(); else if (char === ")") angles = 0;
      index++; previous = "close"; continue;
    }
    if (char === "<") {
      if (expressionStart() && (next === ">" || (next !== undefined && isWord(next.charCodeAt(0)))) && !typeParameters(source, index + 1)) {
        index++;
        if (source[index] === ">") { stack.push("children"); index++; } else stack.push("tag");
        if (deep()) return { offset: index, kind: "nesting" };
        continue;
      }
      if (next === "=" || next === "<") { index += 2; previous = "punctuator"; continue; }
      // `Name<Type>`: type arguments nest like brackets.
      if (previous === "word") { angles++; if (deep()) return { offset: index, kind: "nesting" }; }
      index++; previous = "punctuator"; continue;
    }
    if (char === ">") {
      if (next === "=") { index += 2; previous = "punctuator"; continue; }
      if (angles > 0) angles--;
      index++; previous = "punctuator"; continue;
    }
    if (char === "=") {
      if (next === "=") { index += source[index + 2] === "=" ? 3 : 2; previous = "punctuator"; continue; }
      index += next === ">" ? 2 : 1;
      previous = "punctuator";
      if (++operators > chainLimit) return { offset: index, kind: "operators" };
      continue;
    }
    if (char === "!" && next === "=") { index += source[index + 2] === "=" ? 3 : 2; previous = "punctuator"; continue; }
    if (char === "?") {
      if (next === "?") { index += source[index + 2] === "=" ? 3 : 2; previous = "punctuator"; continue; }
      if (next === "." && !/[0-9]/.test(source[index + 2] ?? "")) { index += 2; previous = "punctuator"; continue; }
      index++; previous = "punctuator";
      if (++operators > chainLimit) return { offset: index, kind: "operators" };
      continue;
    }
    if (char === "*" && next === "*") {
      index += 2; previous = "punctuator";
      if (++operators > chainLimit) return { offset: index, kind: "operators" };
      continue;
    }
    if (char === ":" && ++operators > chainLimit) return { offset: index + 1, kind: "operators" };
    if ((char === "+" || char === "-") && next === char && (previous === "word" || previous === "close")) { index += 2; previous = "close"; continue; }
    if (char === ";" || char === ",") separate();
    // Compound assignments such as `+=` reach the `=` branch on the next character.
    index++;
    previous = "punctuator";
  }
  return null;
}
