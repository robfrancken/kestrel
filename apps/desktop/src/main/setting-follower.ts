import type { SettingKey, Settings } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

// One setting the main process follows (WP 5.22 §3.4): read through a long-lived core client of its own, then followed
// through `settings.changed`. While the core is down nothing is reported, so the caller keeps the last value; after a
// core restart, restart() opens a new client (the old one died with its core).

export interface SettingFollowerDeps<K extends SettingKey> {
  /** A long-lived core client for the subscription, or null while the core is down. */
  openCoreClient(): CoreClient | null;
  key: K;
  /** The setting's value, on each read and each settings change (which may leave it as it was). */
  onValue(value: Settings[K]): void;
  log: { warn(message: string, fields?: Record<string, unknown>): void };
}

export interface SettingFollower {
  start(): void;
  /** After a core restart: the old client died with its core. */
  restart(): void;
  stop(): void;
}

export function followSetting<K extends SettingKey>(deps: SettingFollowerDeps<K>): SettingFollower {
  let client: CoreClient | null = null;
  let off: (() => void) | null = null;

  function stop(): void {
    off?.();
    off = null;
    client?.close();
    client = null;
  }

  function start(): void {
    stop();
    client = deps.openCoreClient();
    if (!client) return;
    const current = client;
    off = current.on('settings.changed', ({ settings }) => deps.onValue(settings[deps.key]));
    current.settings
      .get()
      .then((settings) => {
        if (client === current) deps.onValue(settings[deps.key]);
      })
      .catch((error: unknown) => deps.log.warn(`Could not read ${deps.key}`, { error: String(error) }));
  }

  return { start, restart: start, stop };
}
