import { t } from '../strings';
import { checksForUpdates, type InstallKind } from './install-kind';
import { shouldShowWhatsNew } from './whats-new';

// The update logic (WP 3.4 item 4), behind small interfaces so it runs in unit tests without Electron or the
// network: check shortly after startup and every 6 hours while `updates.autoCheck` is on, follow
// `updates.channel`, download in the background and offer a restart, or, on a deb/rpm install, only point at the
// release page (deb/rpm, unsigned macOS). A Flatpak or an AUR install never checks: Flatpak and pacman update it.
// Contracts carry no update events, so the prompts are native (a notification, then a message box).

/** The part of electron-updater's AppUpdater this uses. Signature and checksum verification stay at their defaults. */
export interface UpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  channel: string | null;
  checkForUpdates(): Promise<unknown>;
  quitAndInstall(): void;
  on(event: 'update-available' | 'update-downloaded', listener: (info: { version: string }) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export interface UpdateSettings {
  autoCheck: boolean;
  channel: 'stable' | 'beta';
}

export interface UpdaterDeps {
  /** Null only for the installs a package manager updates (`checksForUpdates` is false): nothing loads it. */
  updater: UpdaterLike | null;
  /** False in development, test builds (SUITE_TEST=1) and unpackaged runs: no checks, no What's new. */
  enabled: boolean;
  installKind: InstallKind;
  appVersion: string;
  /** The release page for a version, for installs that update through a package manager. */
  releasePage(version: string): string;
  readSettings(): Promise<UpdateSettings>;
  /** Subscribes to `settings.changed`; returns the unsubscribe function. */
  watchSettings(handler: (settings: UpdateSettings) => void): () => void;
  notify(notification: { title: string; body: string; click: () => void }): void;
  /** A native message box; resolves with the index of the button chosen. */
  showMessage(options: { message: string; detail: string; buttons: string[] }): Promise<number>;
  openExternal(url: string): void;
  lastRun: { read(): string | null; write(version: string): void };
  whatsNew(): string | null;
  log: {
    info(message: string, fields?: Record<string, unknown>): void;
    warn(message: string, fields?: Record<string, unknown>): void;
  };
}

export const STARTUP_DELAY_MS = 10_000;
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** Only the message: an update error never carries a token or a URL with credentials into the log. */
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function startUpdater(deps: UpdaterDeps): { stop(): void } {
  if (!deps.enabled) {
    deps.log.info('Update checks are off in development, test and unpackaged builds');
    return { stop: () => undefined };
  }

  // A Flatpak is built from source, so its excerpt is the committed placeholder; software centres show the
  // release notes from its AppStream metadata instead.
  if (deps.installKind !== 'flatpak')
    void showWhatsNew(deps).catch((error: unknown) =>
      deps.log.warn('Could not show What’s new', { error: messageOf(error) }),
    );

  const { updater } = deps;
  if (!updater || !checksForUpdates(deps.installKind)) {
    deps.log.info('Updates come from the package manager', { installKind: deps.installKind });
    return { stop: () => undefined };
  }
  const selfUpdates = deps.installKind === 'self-update';
  updater.autoDownload = selfUpdates;
  updater.autoInstallOnAppQuit = selfUpdates;

  const notified = new Set<string>();
  const notifyOnce = (key: string, notification: Parameters<UpdaterDeps['notify']>[0]): void => {
    if (notified.has(key)) return;
    notified.add(key);
    deps.notify(notification);
  };

  updater.on('update-available', ({ version }) => {
    if (selfUpdates) return;
    notifyOnce(`available:${version}`, {
      title: t('update.available.title', { version }),
      body: t('update.available.body'),
      click: () => deps.openExternal(deps.releasePage(version)),
    });
  });
  updater.on('update-downloaded', ({ version }) => {
    if (!selfUpdates) return;
    notifyOnce(`downloaded:${version}`, {
      title: t('update.ready.title'),
      body: t('update.ready.body', { version }),
      click: () => void promptRestart(deps, updater, version),
    });
  });
  updater.on('error', (error) => deps.log.warn('Update failed', { error: messageOf(error) }));

  let stopped = false;
  let autoCheck = false;
  let channel: UpdateSettings['channel'] | null = null;

  const apply = (settings: UpdateSettings): void => {
    autoCheck = settings.autoCheck;
    if (settings.channel === channel) return;
    channel = settings.channel;
    // Setting `channel` makes electron-updater allow downgrades; switching beta → stable waits for a newer stable.
    updater.channel = channel === 'beta' ? 'beta' : 'latest';
    updater.allowPrerelease = channel === 'beta';
    updater.allowDowngrade = false;
  };

  const check = async (): Promise<void> => {
    if (stopped || !autoCheck) return;
    try {
      await updater.checkForUpdates();
    } catch (error) {
      deps.log.warn('Update check failed', { error: messageOf(error) });
    }
  };

  const scheduledCheck = async (): Promise<void> => {
    try {
      apply(await deps.readSettings());
    } catch (error) {
      deps.log.warn('Could not read the update settings', { error: messageOf(error) });
      return;
    }
    await check();
  };

  const unwatch = deps.watchSettings((settings) => {
    const wasOn = autoCheck;
    const previousChannel = channel;
    apply(settings);
    if ((autoCheck && !wasOn) || (autoCheck && previousChannel !== null && previousChannel !== channel))
      void check();
  });

  let interval: ReturnType<typeof setInterval> | null = null;
  const startup = setTimeout(() => {
    void scheduledCheck();
    interval = setInterval(() => void scheduledCheck(), CHECK_INTERVAL_MS);
  }, STARTUP_DELAY_MS);

  return {
    stop() {
      stopped = true;
      clearTimeout(startup);
      if (interval) clearInterval(interval);
      unwatch();
    },
  };
}

async function promptRestart(deps: UpdaterDeps, updater: UpdaterLike, version: string): Promise<void> {
  const choice = await deps.showMessage({
    message: t('update.ready.title'),
    detail: t('update.ready.body', { version }),
    buttons: [t('update.restartNow'), t('update.later')],
  });
  if (choice === 0) updater.quitAndInstall();
}

async function showWhatsNew(deps: UpdaterDeps): Promise<void> {
  const previous = deps.lastRun.read();
  deps.lastRun.write(deps.appVersion);
  if (!shouldShowWhatsNew(previous, deps.appVersion)) return;
  const excerpt = deps.whatsNew();
  if (!excerpt) return;
  await deps.showMessage({
    message: t('whatsNew.title', { version: deps.appVersion }),
    detail: excerpt,
    buttons: [t('whatsNew.ok')],
  });
}
