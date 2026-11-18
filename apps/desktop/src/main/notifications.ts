import type { OpenRequest, SuiteNotification } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

// OS notifications (suite principles §7): the core posts one when a long job finishes; while no app window is focused
// and `notifications.os` is on, the main process shows it with the OS. A click focuses a window and, when the
// notification carries one of the app's links, hands it over as an OpenRequest, so the renderer shows the link's
// confirmation sheet. Behind small interfaces so it unit-tests without Electron.

/** An Electron Notification, as far as the notifier uses it. */
export interface OsNotification {
  onClick(cb: () => void): void;
  onClose(cb: () => void): void;
  show(): void;
}

export interface NotifierDeps {
  /** The brand's executableName: only the app's own links are handed over. */
  scheme: string;
  /** A long-lived core client for the subscriptions, or null while the core is down. */
  openCoreClient(): CoreClient | null;
  /** Notification.isSupported(). */
  supported(): boolean;
  anyWindowFocused(): boolean;
  create(options: { title: string; body: string }): OsNotification;
  /** Restores and focuses the last focused window (or opens one). */
  focusWindow(): void;
  openRequest(request: OpenRequest): void;
  log: {
    info(message: string, fields?: Record<string, unknown>): void;
    warn(message: string, fields?: Record<string, unknown>): void;
  };
}

export interface Notifier {
  start(): void;
  /** After a core restart: the old client died with its core. */
  restart(): void;
  stop(): void;
}

export function createNotifier(deps: NotifierDeps): Notifier {
  let client: CoreClient | null = null;
  let offs: (() => void)[] = [];
  let enabled = true;
  // Held until dismissed: a collected Notification no longer delivers its click.
  const held = new Set<OsNotification>();

  const isAppLink = (link: string | null): link is string =>
    link !== null && link.toLowerCase().startsWith(`${deps.scheme.toLowerCase()}://`);

  function show(notification: SuiteNotification): void {
    if (!enabled || !deps.supported() || deps.anyWindowFocused()) return;
    const shown = deps.create({ title: notification.title, body: notification.body });
    held.add(shown);
    shown.onClick(() => {
      deps.focusWindow();
      if (isAppLink(notification.link))
        deps.openRequest({ kind: 'url', url: notification.link, source: 'notification' });
    });
    shown.onClose(() => held.delete(shown));
    shown.show();
  }

  function stop(): void {
    for (const off of offs) off();
    offs = [];
    client?.close();
    client = null;
  }

  function start(): void {
    stop();
    client = deps.openCoreClient();
    if (!client) {
      deps.log.warn('OS notifications are off until the core runs');
      return;
    }
    const current = client;
    offs = [
      current.on('notification.posted', ({ notification }) => show(notification)),
      current.on('settings.changed', ({ settings }) => (enabled = settings['notifications.os'])),
    ];
    current.settings
      .get()
      .then((settings) => {
        if (client === current) enabled = settings['notifications.os'];
      })
      .catch((error: unknown) => deps.log.warn('Could not read notifications.os', { error: String(error) }));
  }

  return { start, restart: start, stop };
}
