import { resolveLanguage } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

// The main process's language (WP 5.22 §3.4): `general.language`, read through a long-lived core client of its own and
// followed through `settings.changed`, resolved with the same contract helper as the renderer, so both show the same
// language without asking each other. Before the core answers, and while it is down, the last one stays ('system' at
// start). Behind small interfaces so it unit-tests without Electron.

export interface LanguageFollowerDeps {
  /** A long-lived core client for the subscription, or null while the core is down. */
  openCoreClient(): CoreClient | null;
  /** The OS's preferred languages: app.getPreferredSystemLanguages(). */
  preferred(): readonly string[];
  /** The languages the main process has text for (mainLanguages). */
  available: readonly string[];
  /** Shows a newly resolved language: setLanguage, then rebuild the menus. */
  apply(tag: string): void;
  log: { warn(message: string, fields?: Record<string, unknown>): void };
}

export interface LanguageFollower {
  start(): void;
  /** After a core restart: the old client died with its core. */
  restart(): void;
  stop(): void;
}

export function createLanguageFollower(deps: LanguageFollowerDeps): LanguageFollower {
  let client: CoreClient | null = null;
  let off: (() => void) | null = null;
  let setting = 'system';
  let shown: string | null = null;

  const follow = (next: string = setting): void => {
    setting = next;
    const tag = resolveLanguage(setting, deps.preferred(), deps.available);
    if (tag === shown) return;
    shown = tag;
    deps.apply(tag);
  };

  function stop(): void {
    off?.();
    off = null;
    client?.close();
    client = null;
  }

  function start(): void {
    stop();
    follow();
    client = deps.openCoreClient();
    if (!client) return;
    const current = client;
    off = current.on('settings.changed', ({ settings }) => follow(settings['general.language']));
    current.settings
      .get()
      .then((settings) => {
        if (client === current) follow(settings['general.language']);
      })
      .catch((error: unknown) => deps.log.warn('Could not read general.language', { error: String(error) }));
  }

  return { start, restart: start, stop };
}
