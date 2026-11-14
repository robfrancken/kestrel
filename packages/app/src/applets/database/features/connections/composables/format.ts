import type { ConnectionConfig, EnvironmentTag, SafeModeLevel, Settings } from '@suite/contracts';

// Small text helpers for rows and lists.

/** Environments as the start page lists them (a section's environments): most protected first. */
export const ENVIRONMENT_ORDER: readonly EnvironmentTag[] = [
  'production',
  'staging',
  'testing',
  'development',
  'local',
];

/** The safe-mode level a connection runs at: its own, or `safety.defaultLevels` for its environment. */
export function effectiveSafety(
  connection: Pick<ConnectionConfig, 'safeMode' | 'environment'>,
  defaults: Settings['safety.defaultLevels'],
): SafeModeLevel {
  return connection.safeMode === 'default' ? defaults[connection.environment] : connection.safeMode;
}

/** Two-letter engine badges, monochrome (home design H6); an engine without one gets its id's first two letters. */
const BADGES: Record<string, string> = { postgres: 'PG', mysql: 'MY', mariadb: 'MA', sqlite: 'LT' };

export const engineBadge = (engine: string): string => BADGES[engine] ?? engine.slice(0, 2).toUpperCase();

/** The first SSH hop's alias or host, which a connection goes through, or undefined without SSH hops. */
export function sshHopOf(connection: Pick<ConnectionConfig, 'ssh'>): string | undefined {
  const hop = connection.ssh?.hops[0];
  return hop?.alias ?? hop?.host ?? undefined;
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
  const through = sshHopOf(connection);
  return through ? via(address, through) : address;
}

/** "120 ms", "3.4 s" (spec 03 §8). */
export function formatDuration(ms: number): string {
  const format = (value: number, digits: number): string =>
    value.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits });
  return ms < 1000 ? `${format(Math.round(ms), 0)} ms` : `${format(ms / 1000, 1)} s`;
}
