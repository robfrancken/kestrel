// The forms of dates and timestamps SQL Server reads the same under every DATEFORMAT and LANGUAGE (WP 5.3 plan §2.7,
// §2.9, Review Focus 4): bound parameters (bind.ts) and literals (dialect/literals.ts) both write them.

/** `YYYY-MM-DD` as `YYYYMMDD`; anything else as it is, for the server to judge. */
export const dateText = (text: string): string =>
  /^\d{4}-\d\d-\d\d$/.test(text) ? text.replaceAll('-', '') : text;

/** `YYYY-MM-DD hh:mm:ss[.f…][ ±hh[:mm]]` as ISO 8601 with a `T` and `±hh:mm`; anything else as it is. */
export function timestampText(text: string): string {
  const match = /^(-?\d{4,}-\d\d-\d\d)[ T](\d\d:\d\d(?::\d\d(?:\.\d+)?)?)\s*(Z|[+-]\d\d(?::?\d\d)?)?$/.exec(
    text,
  );
  if (!match) return text;
  const offset = match[3] ?? '';
  // `+02` and `+0530` become `+02:00` and `+05:30`.
  const zone = /^[+-]\d\d$/.test(offset) ? `${offset}:00` : offset.replace(/^([+-]\d\d)(\d\d)$/, '$1:$2');
  return `${match[1]}T${match[2]}${zone}`;
}
