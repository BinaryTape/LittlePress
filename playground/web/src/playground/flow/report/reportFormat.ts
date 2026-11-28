/** Dates and times as the Report page writes them, in the interface language's locale. */

export function formatClock(value: Date, locale: string) {
  return new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(value);
}

export function formatSavedDay(value: string, locale: string) {
  const time = Date.parse(value);
  return Number.isNaN(time) ? value : new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(time));
}
