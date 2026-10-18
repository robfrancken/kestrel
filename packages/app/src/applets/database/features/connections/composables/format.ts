import type { ConnectionConfig } from '@suite/contracts';

// Small text helpers for rows and lists.

/** What a connection points at: the file for SQLite, else host/database. */
export function targetOf(connection: Pick<ConnectionConfig, 'host' | 'database' | 'file'>): string {
  if (connection.file) return connection.file;
  return [connection.host, connection.database].filter((part) => part !== null && part !== '').join('/');
}

/**
 * Where a connection points, for Home's Databases panel: the file for SQLite, else user@host:port, phrased by `via`
 * when it goes through SSH (its first hop's alias or host).
 */
export function whereOf(
  connection: Pick<ConnectionConfig, 'file' | 'user' | 'host' | 'port' | 'ssh'>,
  via: (address: string, hop: string) => string,
): string {
  if (connection.file) return connection.file;
  const { user, host, port } = connection;
  const address = `${user ? `${user}@` : ''}${host ?? ''}${port === null ? '' : `:${port}`}`;
  const hop = connection.ssh?.hops[0];
  const through = hop?.alias ?? hop?.host;
  return through ? via(address, through) : address;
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
