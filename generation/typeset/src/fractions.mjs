// RaTeX 0.1.16 spaces a fraction as an Inner atom, so `a\frac12` and `\frac12,` get a thin space
// that LaTeX and KaTeX do not add (LaTeX's \frac expands to a braced group, an Ord atom). Until
// RaTeX changes, the typesetter wraps each fraction it can identify for certain in braces, which
// RaTeX then spaces like KaTeX. Only the engine sees the rewritten TeX; labels keep the original.
//
// A fraction is rewritten only when all of this holds, and anything else is left as written:
// - the formula defines no macros (`\def`, `\newcommand`, … could redefine anything) and has no
//   `%` comment;
// - the command is `\frac`, `\dfrac` or `\tfrac`, followed by exactly two arguments, each a
//   balanced `{…}` group, one plain character, or one control word that takes no argument;
// - it is not itself the argument of something before it: the token before it is the start of a
//   group, a plain character other than `^` and `_`, a control symbol such as `\,`, a control word
//   that takes no argument, or a group that follows one of those (so `x^{2}\frac12` is rewritten but
//   `\overset{n}\frac12`, where the fraction would be the second argument, is not);
// - it is not inside the argument of a text command (`\text{…}`, `\textbf{…}`, `\operatorname*{…}`,
//   `\mbox{…}`, …) or inside `\verb|…|`.
const FRACTIONS = new Set(['\\frac', '\\dfrac', '\\tfrac']);
const DEFINITIONS = /\\(?:def|gdef|edef|xdef|let|futurelet|newcommand|renewcommand|providecommand|DeclareMathOperator|newenvironment|renewenvironment)(?![A-Za-z])/;
/** Commands whose argument is text, copied as written; a starred form (`\\operatorname*`) too. */
const TEXT_COMMANDS = new Set(['\\text', '\\textrm', '\\textsf', '\\texttt', '\\textnormal', '\\textbf', '\\textit',
  '\\textup', '\\textmd', '\\textsc', '\\textsl', '\\emph', '\\mbox', '\\hbox', '\\operatorname', '\\tag']);
/** Control words that take no argument: a fraction after one is not its argument. */
const NO_ARGUMENT = new Set([
  'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon', 'zeta', 'eta', 'theta', 'vartheta', 'iota', 'kappa',
  'lambda', 'mu', 'nu', 'xi', 'pi', 'varpi', 'rho', 'varrho', 'sigma', 'varsigma', 'tau', 'upsilon', 'phi', 'varphi',
  'chi', 'psi', 'omega', 'Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Pi', 'Sigma', 'Upsilon', 'Phi', 'Psi', 'Omega',
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'coth', 'log', 'ln',
  'lg', 'exp', 'lim', 'liminf', 'limsup', 'max', 'min', 'sup', 'inf', 'det', 'gcd', 'deg', 'dim', 'ker', 'arg', 'Pr',
  'hom', 'sum', 'prod', 'int', 'iint', 'iiint', 'oint', 'bigcup', 'bigcap', 'coprod',
  'cdot', 'times', 'div', 'pm', 'mp', 'ast', 'star', 'circ', 'bullet', 'cap', 'cup', 'wedge', 'vee', 'oplus', 'otimes',
  'le', 'ge', 'leq', 'geq', 'neq', 'ne', 'approx', 'equiv', 'sim', 'simeq', 'cong', 'propto', 'to', 'gets',
  'rightarrow', 'leftarrow', 'Rightarrow', 'Leftarrow', 'Leftrightarrow', 'leftrightarrow', 'iff', 'implies',
  'mapsto', 'in', 'notin', 'subset', 'supset', 'subseteq', 'supseteq', 'mid', 'parallel', 'perp', 'll', 'gg',
  'quad', 'qquad', 'cdots', 'ldots', 'dots', 'infty', 'partial', 'nabla', 'ell', 'hbar',
  'displaystyle', 'textstyle', 'scriptstyle',
].map((name) => `\\${name}`));
const SPECIAL = new Set(['{', '}', '^', '_', '&', '#', '%', '$', '~', "'"]);

// `\verb|…|` and `\verb*|…|` are one token: everything up to the closing delimiter is verbatim.
const VERBATIM = /^\\verb\*?([^A-Za-z*\s])/;

function tokenize(tex) {
  const tokens = tex.match(/\\verb\*?([^A-Za-z*\s])[^]*?\1|\\[A-Za-z]+|\\[^A-Za-z]|\\$|\s+|[^]/gu) ?? [];
  // An unclosed \verb leaves the command alone: the formula is not rewritten at all.
  return tokens.includes('\\verb') ? null : tokens;
}

const isSpace = (token) => /^\s+$/.test(token);
const isWord = (token) => /^\\[A-Za-z]+$/.test(token);
const isSymbol = (token) => token.length === 2 && token[0] === '\\' && !isWord(token);

/** The end (exclusive) of the group opening at `start`, or -1. */
function groupEnd(tokens, start, end) {
  let depth = 0;
  for (let i = start; i < end; i++) {
    if (tokens[i] === '{') depth++;
    else if (tokens[i] === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

/** One argument starting at or after `start` (spaces skipped): `{from, to}`, or null when unsure. */
function argument(tokens, start, end) {
  let i = start;
  while (i < end && isSpace(tokens[i])) i++;
  if (i >= end) return null;
  const token = tokens[i];
  if (token === '{') {
    const to = groupEnd(tokens, i, end);
    return to < 0 ? null : { from: i, to, group: true };
  }
  if (isWord(token)) return NO_ARGUMENT.has(token) ? { from: i, to: i + 1, group: false } : null;
  if (isSymbol(token) || SPECIAL.has(token) || isSpace(token)) return null;
  return { from: i, to: i + 1, group: false };
}

/** Whether a fraction after `previous` (and, for a group, what came before that group) stands alone. */
function standsAlone(previous, beforeGroup) {
  // After a group, look at what came before the group: `x^{2}\frac12` stands alone,
  // `\overset{n}\frac12` and `{a}{b}\frac12` may not.
  if (previous === '}') return beforeGroup !== '}' && (beforeGroup === '^' || beforeGroup === '_' || standsAlone(beforeGroup, null));
  if (previous === null || previous === '{') return true;
  if (previous === '^' || previous === '_') return false;
  if (isWord(previous)) return NO_ARGUMENT.has(previous);
  if (isSymbol(previous)) return true;
  return !SPECIAL.has(previous) || previous === '&';
}

function rewrite(tokens, start, end) {
  let out = '';
  let previous = null;
  let beforeGroup = null;
  const opened = [];
  for (let i = start; i < end; i++) {
    const token = tokens[i];
    if (VERBATIM.test(token)) {
      out += token;
      previous = token;
      continue;
    }
    if (TEXT_COMMANDS.has(token)) {
      // Text is copied as written, whatever it holds.
      if (tokens[i + 1] === '*') {
        out += token;
        i++;
      }
      const text = argument(tokens, i + 1, end);
      const to = text?.group ? text.to : i + 1;
      out += tokens.slice(i, to).join('');
      i = to - 1;
      previous = text?.group ? '}' : token;
      beforeGroup = token;
      continue;
    }
    if (FRACTIONS.has(token) && standsAlone(previous, beforeGroup)) {
      const numerator = argument(tokens, i + 1, end);
      const denominator = numerator && argument(tokens, numerator.to, end);
      if (numerator && denominator) {
        const part = (arg) => (arg.group ? `{${rewrite(tokens, arg.from + 1, arg.to - 1)}}` : tokens[arg.from]);
        out += `{${token}${tokens.slice(i + 1, numerator.from).join('')}${part(numerator)}`
          + `${tokens.slice(numerator.to, denominator.from).join('')}${part(denominator)}}`;
        i = denominator.to - 1;
        previous = '}';
        beforeGroup = '{';
        continue;
      }
    }
    out += token;
    if (isSpace(token)) continue;
    if (token === '{') {
      opened.push(previous);
      previous = '{';
    } else if (token === '}') {
      beforeGroup = opened.length ? opened.pop() : null;
      previous = '}';
    } else {
      previous = token;
    }
  }
  return out;
}

/** `tex` with each fraction that certainly stands alone wrapped in braces; otherwise unchanged. */
export function braceFractions(tex) {
  if (!/\\[dt]?frac(?![A-Za-z])/.test(tex) || DEFINITIONS.test(tex)) return tex;
  const tokens = tokenize(tex);
  if (!tokens || tokens.includes('%')) return tex;
  return rewrite(tokens, 0, tokens.length);
}
