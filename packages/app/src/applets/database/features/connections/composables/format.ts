import type { ConnectionConfig } from '@suite/contracts';

// Small text helpers for rows and lists.

/** What a connection points at: the file for SQLite, else host/database. */
export function targetOf(connection: Pick<ConnectionConfig, 'host' | 'database' | 'file'>): string {
  if (connection.file) return connection.file;
  return [connection.host, connection.database].filter((part) => part !== null && part !== '').join('/');
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
];

/** "3 days ago", "just now"; '' for null. */
export function relativeTime(iso: string | null, now: Date, justNow: string): string {
  if (iso === null) return '';
  const seconds = Math.round((Date.parse(iso) - now.getTime()) / 1000);
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  for (const [unit, size] of UNITS)
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
  return justNow;
}

/** "120 ms", "3.4 s" (spec 03 §8). */
export function formatDuration(ms: number): string {
  const format = (value: number, digits: number): string =>
    value.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits });
  return ms < 1000 ? `${format(Math.round(ms), 0)} ms` : `${format(ms / 1000, 1)} s`;
}
