export const literalFrame = 'lp.present({state_revision:0,summary:"Ready",primitives:[],targets:[]});\n';
/** Many distinct bindings, not padding alone, so AST materialization does real work. */
export function sizedSource(bytes, { dense = false, malformed = false } = {}) {
  const parts = [literalFrame];
  let count = Buffer.byteLength(literalFrame), index = 0;
  while (true) {
    const line = dense ? `let x${index++}=0;\n` : `const value_${String(index++).padStart(6,'0')} = "bounded-source-sample";\n`;
    if (count + line.length + 32 > bytes) break;
    parts.push(line); count += line.length;
  }
  const ending = malformed ? '\nconst broken = ;' : '\n';
  return parts.join('') + ' '.repeat(bytes-count-ending.length) + ending;
}
