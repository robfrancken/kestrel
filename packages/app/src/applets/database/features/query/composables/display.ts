// Numbers and durations as spec 03 §8 writes them: locale grouping ("1,000,000"), "120 ms" or "3.4 s". The numbers
// follow the system's regional format (WP 5.22 Q5); the units come from the locale file.

const integer = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const seconds = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const formatCount = (n: number): string => integer.format(n);

export function formatDuration(
  ms: number,
  t: (key: string, params: Record<string, unknown>) => string,
): string {
  return ms < 1000
    ? t('query.duration.ms', { value: integer.format(Math.round(ms)) })
    : t('query.duration.seconds', { value: seconds.format(ms / 1000) });
}

const oneDecimal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

type Translate = (key: string, params: Record<string, unknown>) => string;

/** In steps of `base`, the largest that fits: "12.3 M"; a count under the first step stays whole. */
function scaled(n: number, base: number, keys: readonly string[], t: Translate, whole: string): string {
  let unit = -1;
  let value = n;
  while (unit < keys.length - 1 && value >= base) {
    value /= base;
    unit++;
  }
  return unit < 0
    ? t(whole, { value: integer.format(n) })
    : t(`query.units.${keys[unit]}`, { value: oneDecimal.format(value) });
}

/** A large count, short (WP 5.5's read progress): "950", "12.3 K", "12.3 M", "2 B". */
export const formatShortCount = (n: number, t: Translate): string =>
  n < 1000 ? integer.format(n) : scaled(n, 1000, ['thousand', 'million', 'billion'], t, '');

/** Bytes in binary units: "512 B", "1.5 KiB", "96 MiB". */
export const formatBinaryBytes = (n: number, t: Translate): string =>
  scaled(n, 1024, ['kib', 'mib', 'gib', 'tib'], t, 'query.units.bytes');

/** One line of a statement, for lists. */
export function snippet(sql: string, max = 120): string {
  const line = sql.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
