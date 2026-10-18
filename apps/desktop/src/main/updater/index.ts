import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { brand } from '@suite/brand';
import type { CoreClient } from '@suite/rpc';
import { app, BrowserWindow, dialog, Notification } from 'electron';

import type { MainLogger } from '../logging';
import { openExternalUrl } from '../open-external';
import { t } from '../strings';
import { startUpdater, type UpdateSettings } from './controller';
import { detectInstallKind, releasePageUrl } from './install-kind';
import { createLastRunStore, readWhatsNew } from './whats-new';

// The auto-update hook (WP 1.8 item 12, implemented by WP 3.4): electron-updater against GitHub Releases, wired to
// the core's settings and to native notifications and message boxes. The logic lives in controller.ts.

export interface InitUpdaterDeps {
  log: MainLogger;
  dataDir: string;
  testBuild: boolean;
  /** One short-lived core client for a single call (index.ts `callCore`). */
  callCore<T>(call: (client: CoreClient) => Promise<T>): Promise<T>;
  /** A long-lived core client for the `settings.changed` subscription, or null while the core is down. */
  openCoreClient(): CoreClient | null;
}

const readOptional = (file: string): string | null => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

export async function initUpdater(deps: InitUpdaterDeps): Promise<void> {
  const { log } = deps;
  const enabled = app.isPackaged && !deps.testBuild && !process.env['ELECTRON_RENDERER_URL'];
  if (!enabled) {
    log.info('Update checks are off in development, test and unpackaged builds');
    return;
  }
  // Loaded only when checks can run: electron-updater and its dependencies cost the main process about 5 MB
  // (PERF-2, #62).
  const { autoUpdater } = await import('electron-updater');
  const toUpdateSettings = (settings: {
    'updates.autoCheck': boolean;
    'updates.channel': 'stable' | 'beta';
  }): UpdateSettings => ({ autoCheck: settings['updates.autoCheck'], channel: settings['updates.channel'] });

  // electron-updater's own log lines, as messages only (spec 01 §7: no secrets in logs).
  autoUpdater.logger = {
    info: (message?: unknown) => log.debug('Updater', { message: String(message) }),
    debug: (message: string) => log.debug('Updater', { message }),
    warn: (message?: unknown) => log.warn('Updater', { message: String(message) }),
    error: (message?: unknown) =>
      log.warn('Updater', { message: message instanceof Error ? message.message : String(message) }),
  };

  const showMessage = async (options: { message: string; detail: string; buttons: string[] }) => {
    const parent = BrowserWindow.getFocusedWindow();
    const box = { type: 'info' as const, defaultId: 0, cancelId: options.buttons.length - 1, ...options };
    return (parent ? await dialog.showMessageBox(parent, box) : await dialog.showMessageBox(box)).response;
  };

  let subscription: CoreClient | null = null;
  const shown = new Set<Notification>();
  startUpdater({
    updater: autoUpdater,
    enabled,
    installKind: detectInstallKind({
      platform: process.platform,
      env: process.env,
      // Contents/_CodeSignature/CodeResources exists only once electron-builder signed the bundle.
      macBundleSigned: () =>
        existsSync(path.join(process.resourcesPath, '..', '_CodeSignature', 'CodeResources')),
    }),
    appVersion: app.getVersion(),
    releasePage: releasePageUrl(
      readOptional(path.join(process.resourcesPath, 'app-update.yml')),
      brand.website,
    ),
    readSettings: () => deps.callCore(async (client) => toUpdateSettings(await client.settings.get())),
    watchSettings(handler) {
      // A core restart closes this client; the 6-hourly check re-reads the settings either way.
      subscription = deps.openCoreClient();
      const off = subscription?.on('settings.changed', ({ settings }) => handler(toUpdateSettings(settings)));
      return () => {
        off?.();
        subscription?.close();
        subscription = null;
      };
    },
    notify({ title, body, click }) {
      if (!Notification.isSupported()) {
        void showMessage({
          message: title,
          detail: body,
          buttons: [t('update.open'), t('update.later')],
        }).then((choice) => choice === 0 && click());
        return;
      }
      // Held until it is dismissed: a collected Notification no longer delivers its click.
      const notification = new Notification({ title, body });
      shown.add(notification);
      notification.on('click', click);
      notification.on('close', () => shown.delete(notification));
      notification.show();
    },
    showMessage,
    openExternal: (url) => void openExternalUrl(url),
    lastRun: createLastRunStore(path.join(deps.dataDir, 'updater.json')),
    whatsNew: () => readWhatsNew(path.join(process.resourcesPath, 'whats-new.md')),
    log,
  });
}
