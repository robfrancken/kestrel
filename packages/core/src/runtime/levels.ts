import type { ConnectionConfig, SafeModeLevel, Settings } from '@suite/contracts';

/**
 * A connection's effective safe-mode level (spec 02 §2.8): its own, or `safety.defaultLevels` for its environment.
 * Shared by the connection runtime (ConnectionInfo, read-only sessions) and the safety gate (WP 1.6c).
 */
export function effectiveLevel(
  config: Pick<ConnectionConfig, 'safeMode' | 'environment'>,
  settings: Pick<Settings, 'safety.defaultLevels'>,
): { level: SafeModeLevel; source: 'connection' | 'environmentDefault' } {
  if (config.safeMode !== 'default') return { level: config.safeMode, source: 'connection' };
  return { level: settings['safety.defaultLevels'][config.environment], source: 'environmentDefault' };
}
