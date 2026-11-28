// Ported from generation/src/littlepress_generation/lpml/catalog_controls.py: only
// `normalize_input_bound`, the ordering key of date and time input bounds.

const DATE_INPUT_BOUND = /^([0-9]{4})-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;
const TIME_INPUT_BOUND = /^((?:[01][0-9]|2[0-3])):([0-5][0-9])(?::([0-5][0-9])(?:\.([0-9]{1,3}))?)?$/;

/** A fixed-width date/time value suitable for ordering, else `null`. */
export function normalizeInputBound(value: string, inputType: string): string | null {
  if (inputType === 'time') {
    const match = TIME_INPUT_BOUND.exec(value);
    if (match === null) return null;
    const [, hour, minute, second, fraction] = match;
    return `${hour}:${minute}:${second || '00'}.${(fraction || '').padEnd(3, '0')}`;
  }
  if (inputType === 'datetime-local') {
    const parts = value.split('T');
    if (parts.length !== 2) return null;
    const date = normalizeInputBound(parts[0], 'date');
    const time = normalizeInputBound(parts[1], 'time');
    return date !== null && time !== null ? `${date}T${time}` : null;
  }
  if (inputType !== 'date') return null;
  const match = DATE_INPUT_BOUND.exec(value);
  if (match === null || match[1] === '0000') return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1] ? value : null;
}
