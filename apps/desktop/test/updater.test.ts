import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CHECK_INTERVAL_MS,
  STARTUP_DELAY_MS,
  startUpdater,
  type UpdateSettings,
  type UpdaterDeps,
  type UpdaterLike,
} from '../src/main/updater/controller';
import { checksForUpdates, detectInstallKind, releasePageUrl } from '../src/main/updater/install-kind';
import {
  compareVersions,
  createLastRunStore,
  readWhatsNew,
  shouldShowWhatsNew,
} from '../src/main/updater/whats-new';

type Listener = (payload: { version: string }) => void;

class FakeUpdater implements UpdaterLike {
  autoDownload = true;
  autoInstallOnAppQuit = false;
  allowPrerelease = false;
  allowDowngrade = false;
  channel: string | null = null;
  checks = 0;
  installs = 0;
  failNextCheck: Error | null = null;
  private listeners = new Map<string, Listener[]>();
  checkForUpdates(): Promise<unknown> {
    this.checks += 1;
    const failure = this.failNextCheck;
    this.failNextCheck = null;
    return failure ? Promise.reject(failure) : Promise.resolve(null);
  }
  quitAndInstall(): void {
    this.installs += 1;
  }
  on(event: string, listener: (payload: never) => void): unknown {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener as Listener]);
    return this;
  }
  emit(event: string, payload: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener(payload as { version: string });
  }
  /** The events something listens to. */
  events(): string[] {
    return [...this.listeners.keys()];
  }
}

interface Harness {
  updater: FakeUpdater;
  deps: UpdaterDeps;
  settings: UpdateSettings;
  changeSettings(next: Partial<UpdateSettings>): void;
  notifications: { title: string; body: string; click: () => void }[];
  dialogs: { message: string; detail: string; buttons: string[] }[];
  dialogAnswer: number;
  opened: string[];
  logs: { level: string; message: string; fields?: Record<string, unknown> }[];
  lastRun: string | null;
}

function harness(overrides: Partial<UpdaterDeps> = {}, settings: Partial<UpdateSettings> = {}): Harness {
  const updater = new FakeUpdater();
  const watchers: ((settings: UpdateSettings) => void)[] = [];
  const h: Harness = {
    updater,
    settings: { autoCheck: true, channel: 'stable', ...settings },
    changeSettings(next) {
      h.settings = { ...h.settings, ...next };
      for (const watcher of [...watchers]) watcher(h.settings);
    },
    notifications: [],
    dialogs: [],
    dialogAnswer: 0,
    opened: [],
    logs: [],
    lastRun: '1.0.0',
    deps: undefined as unknown as UpdaterDeps,
  };
  h.deps = {
    updater,
    enabled: true,
    installKind: 'self-update',
    appVersion: '1.0.0',
    releasePage: (version) => `https://example.test/releases/tag/v${version}`,
    readSettings: () => Promise.resolve(h.settings),
    watchSettings(handler) {
      watchers.push(handler);
      return () => watchers.splice(watchers.indexOf(handler), 1);
    },
    notify: (notification) => h.notifications.push(notification),
    showMessage: (options) => {
      h.dialogs.push(options);
      return Promise.resolve(h.dialogAnswer);
    },
    openExternal: (url) => h.opened.push(url),
    lastRun: {
      read: () => h.lastRun,
      write: (version) => (h.lastRun = version),
    },
    whatsNew: () => '- Faster grids',
    log: {
      info: (message, fields) => h.logs.push({ level: 'info', message, fields }),
      warn: (message, fields) => h.logs.push({ level: 'warn', message, fields }),
    },
    ...overrides,
  };
  return h;
}

/** Lets pending promise callbacks run without moving the fake clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);

describe('startUpdater', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('never checks when disabled (dev, test builds, unpackaged runs)', async () => {
    const h = harness({ enabled: false });
    startUpdater(h.deps);
    await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS + 2 * CHECK_INTERVAL_MS);
    expect(h.updater.checks).toBe(0);
  });

  it('never checks while updates.autoCheck is off', async () => {
    const h = harness({}, { autoCheck: false });
    startUpdater(h.deps);
    await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS + 2 * CHECK_INTERVAL_MS);
    expect(h.updater.checks).toBe(0);
  });

  it('checks shortly after startup and then every 6 hours', async () => {
    const h = harness();
    startUpdater(h.deps);
    await settle();
    expect(h.updater.checks).toBe(0);
    await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS);
    expect(h.updater.checks).toBe(1);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(h.updater.checks).toBe(2);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(h.updater.checks).toBe(3);
    expect(CHECK_INTERVAL_MS).toBe(6 * 60 * 60 * 1000);
  });

  it('re-reads the setting before every scheduled check', async () => {
    const h = harness();
    startUpdater(h.deps);
    await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS);
    h.settings = { ...h.settings, autoCheck: false }; // changed while no settings.changed arrived
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(h.updater.checks).toBe(1);
  });

  it('starts checking when settings.changed turns autoCheck on, and stops when it turns it off', async () => {
    const h = harness({}, { autoCheck: false });
    startUpdater(h.deps);
    await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS);
    h.changeSettings({ autoCheck: true });
    await settle();
    expect(h.updater.checks).toBe(1);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(h.updater.checks).toBe(2);
    h.changeSettings({ autoCheck: false });
    await vi.advanceTimersByTimeAsync(3 * CHECK_INTERVAL_MS);
    expect(h.updater.checks).toBe(2);
  });

  it('maps the stable channel to electron-updater’s latest, without prereleases or downgrades', async () => {
    const h = harness();
    startUpdater(h.deps);
    await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS);
    expect(h.updater).toMatchObject({ channel: 'latest', allowPrerelease: false, allowDowngrade: false });
  });

  it('maps the beta channel to channel beta with prereleases', async () => {
    const h = harness({}, { channel: 'beta' });
    startUpdater(h.deps);
    await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS);
    expect(h.updater).toMatchObject({ channel: 'beta', allowPrerelease: true, allowDowngrade: false });
  });

  it('applies a channel change from settings.changed before the next check', async () => {
    const h = harness();
    startUpdater(h.deps);
    await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS);
    h.changeSettings({ channel: 'beta' });
    await settle();
    expect(h.updater).toMatchObject({ channel: 'beta', allowPrerelease: true });
    expect(h.updater.checks).toBe(2);
  });

  it('downloads in the background on a self-updating install', () => {
    const h = harness();
    startUpdater(h.deps);
    expect(h.updater).toMatchObject({ autoDownload: true, autoInstallOnAppQuit: true });
  });

  it('offers “Restart to update” once the update is downloaded; accepting installs it', async () => {
    const h = harness();
    startUpdater(h.deps);
    h.updater.emit('update-downloaded', { version: '1.1.0' });
    expect(h.notifications).toHaveLength(1);
    expect(h.notifications[0]?.title).toBe('Restart to update');
    expect(h.notifications[0]?.body).toContain('1.1.0');
    h.notifications[0]?.click();
    await settle();
    expect(h.dialogs[0]?.buttons).toEqual(['Restart now', 'Later']);
    expect(h.updater.installs).toBe(1);
  });

  it('does not install when the restart prompt is declined', async () => {
    const h = harness();
    h.dialogAnswer = 1;
    startUpdater(h.deps);
    h.updater.emit('update-downloaded', { version: '1.1.0' });
    h.notifications[0]?.click();
    await settle();
    expect(h.updater.installs).toBe(0);
  });

  it('only notifies with the release link on a deb or rpm install, and never downloads', () => {
    const h = harness({ installKind: 'notify-only' });
    startUpdater(h.deps);
    expect(h.updater.autoDownload).toBe(false);
    expect(h.updater.autoInstallOnAppQuit).toBe(false);
    h.updater.emit('update-available', { version: '1.1.0' });
    h.updater.emit('update-available', { version: '1.1.0' }); // the next 6-hourly check finds it again
    expect(h.notifications).toHaveLength(1);
    h.notifications[0]?.click();
    expect(h.opened).toEqual(['https://example.test/releases/tag/v1.1.0']);
    h.updater.emit('update-downloaded', { version: '1.1.0' });
    expect(h.updater.installs).toBe(0);
  });

  it('never checks from a Flatpak, and leaves What’s new to the software centre', async () => {
    const h = harness({ installKind: 'flatpak', appVersion: '1.1.0' });
    startUpdater(h.deps);
    await vi.advanceTimersByTimeAsync(7 * 60 * 60 * 1000);
    expect(h.updater.checks).toBe(0);
    expect(h.updater.events()).toEqual([]);
    // FakeUpdater's defaults, untouched.
    expect(h.updater).toMatchObject({ autoDownload: true, autoInstallOnAppQuit: false, channel: null });
    expect(vi.getTimerCount()).toBe(0);
    expect(h.dialogs).toHaveLength(0);
    expect(h.logs).toContainEqual({
      level: 'info',
      message: 'Updates come from the package manager',
      fields: { installKind: 'flatpak' },
    });
  });

  it('never checks from an AUR install, which has no updater, and shows What’s new once', async () => {
    const h = harness({ installKind: 'pacman', updater: null, appVersion: '1.1.0' });
    startUpdater(h.deps);
    await vi.advanceTimersByTimeAsync(7 * 60 * 60 * 1000);
    expect(vi.getTimerCount()).toBe(0);
    expect(h.dialogs).toHaveLength(1);
    expect(h.dialogs[0]?.message).toContain('1.1.0');
    startUpdater({ ...h.deps });
    await settle();
    expect(h.dialogs).toHaveLength(1);
  });

  it('shows What’s new once after an update', async () => {
    const h = harness({ appVersion: '1.1.0' });
    startUpdater(h.deps);
    await settle();
    expect(h.dialogs).toHaveLength(1);
    expect(h.dialogs[0]?.message).toContain('1.1.0');
    expect(h.dialogs[0]?.detail).toBe('- Faster grids');
    expect(h.lastRun).toBe('1.1.0');
    startUpdater({ ...h.deps });
    await settle();
    expect(h.dialogs).toHaveLength(1);
  });

  it('does not show What’s new on a first run or without an excerpt', async () => {
    const first = harness({ appVersion: '1.1.0' });
    first.lastRun = null;
    startUpdater(first.deps);
    await settle();
    expect(first.dialogs).toHaveLength(0);
    expect(first.lastRun).toBe('1.1.0');

    const empty = harness({ appVersion: '1.1.0', whatsNew: () => null });
    startUpdater(empty.deps);
    await settle();
    expect(empty.dialogs).toHaveLength(0);
  });

  it('logs update errors with the message only, and keeps checking', async () => {
    const h = harness();
    startUpdater(h.deps);
    h.updater.failNextCheck = new Error('net::ERR_INTERNET_DISCONNECTED');
    await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS);
    h.updater.emit('error', new Error('bad sha512'));
    expect(h.logs.filter((entry) => entry.level === 'warn')).toEqual([
      { level: 'warn', message: 'Update check failed', fields: { error: 'net::ERR_INTERNET_DISCONNECTED' } },
      { level: 'warn', message: 'Update failed', fields: { error: 'bad sha512' } },
    ]);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(h.updater.checks).toBe(2);
  });

  it('survives settings that cannot be read', async () => {
    const h = harness({ readSettings: () => Promise.reject(new Error('The core is not running.')) });
    startUpdater(h.deps);
    await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS);
    expect(h.updater.checks).toBe(0);
    expect(h.logs).toContainEqual({
      level: 'warn',
      message: 'Could not read the update settings',
      fields: { error: 'The core is not running.' },
    });
  });

  it('stop() ends the schedule and the settings subscription', async () => {
    const h = harness();
    const updater = startUpdater(h.deps);
    updater.stop();
    await vi.advanceTimersByTimeAsync(STARTUP_DELAY_MS + CHECK_INTERVAL_MS);
    h.changeSettings({ autoCheck: true });
    await settle();
    expect(h.updater.checks).toBe(0);
  });
});

describe('detectInstallKind', () => {
  const RESOURCES = '/opt/app/resources';
  const PACKAGE_TYPE = path.join(RESOURCES, 'package-type');
  const FLATPAK_INFO = { '/.flatpak-info': '[Application]\nname=org.example.App\n' };

  /** An install on `platform` with these files (path → contents); any other file is missing. */
  const detect = (
    platform: NodeJS.Platform,
    {
      env = {},
      files = {},
      signed = false,
    }: { env?: Record<string, string>; files?: Record<string, string>; signed?: boolean } = {},
  ) =>
    detectInstallKind({
      platform,
      env,
      macBundleSigned: () => signed,
      isFile: (file) => file in files,
      readText: (file) => files[file] ?? null,
      resourcesPath: RESOURCES,
    });

  it('self-updates on Windows', () => {
    expect(detect('win32')).toBe('self-update');
  });

  it('self-updates a signed macOS app, and only notifies from an unsigned one (Squirrel.Mac rejects it)', () => {
    expect(detect('darwin', { signed: true })).toBe('self-update');
    expect(detect('darwin')).toBe('notify-only');
  });

  it('never reads the Linux markers on macOS or Windows', () => {
    const files = { ...FLATPAK_INFO, [PACKAGE_TYPE]: 'pacman' };
    expect(detect('darwin', { files, signed: true })).toBe('self-update');
    expect(detect('win32', { files })).toBe('self-update');
  });

  it('self-updates an AppImage', () => {
    expect(detect('linux', { env: { APPIMAGE: '/opt/app.AppImage' } })).toBe('self-update');
  });

  it('leaves a Flatpak to Flatpak, even an AppImage run inside one', () => {
    expect(detect('linux', { files: FLATPAK_INFO })).toBe('flatpak');
    expect(detect('linux', { files: FLATPAK_INFO, env: { APPIMAGE: '/opt/app.AppImage' } })).toBe('flatpak');
  });

  it('leaves an AUR install to pacman: its package writes pacman into resources/package-type', () => {
    expect(detect('linux', { files: { [PACKAGE_TYPE]: 'pacman\n' } })).toBe('pacman');
  });

  it('only notifies for deb, rpm or any other Linux install', () => {
    expect(detect('linux', { files: { [PACKAGE_TYPE]: 'deb\n' } })).toBe('notify-only');
    expect(detect('linux', { files: { [PACKAGE_TYPE]: 'rpm\n' } })).toBe('notify-only');
    // No marker, or one that can't be read (readText answers null for either).
    expect(detect('linux')).toBe('notify-only');
  });
});

describe('checksForUpdates', () => {
  it('is true only for installs whose updates the app checks', () => {
    expect(checksForUpdates('self-update')).toBe(true);
    expect(checksForUpdates('notify-only')).toBe(true);
    expect(checksForUpdates('flatpak')).toBe(false);
    expect(checksForUpdates('pacman')).toBe(false);
  });
});

describe('releasePageUrl', () => {
  it('links to the tag on the GitHub repository electron-builder wrote into app-update.yml', () => {
    const yml = 'owner: acme\nrepo: tools\nprovider: github\n';
    expect(releasePageUrl(yml, 'https://example.test')('1.2.0')).toBe(
      'https://github.com/acme/tools/releases/tag/v1.2.0',
    );
  });

  it('falls back to the website when there is no GitHub feed', () => {
    expect(releasePageUrl(null, 'https://example.test')('1.2.0')).toBe('https://example.test');
  });
});

describe('versions and What’s new', () => {
  it.each([
    ['1.0.0', '1.0.1', -1],
    ['1.10.0', '1.9.0', 1],
    ['1.1.0-beta.1', '1.1.0', -1],
    ['1.1.0-beta.2', '1.1.0-beta.10', -1],
    ['2.0.0', '2.0.0', 0],
  ])('compareVersions(%s, %s) = %i', (a, b, expected) => {
    expect(Math.sign(compareVersions(a, b))).toBe(expected);
  });

  it('shows What’s new only when the last run was older', () => {
    expect(shouldShowWhatsNew('1.0.0', '1.1.0')).toBe(true);
    expect(shouldShowWhatsNew('1.1.0', '1.1.0')).toBe(false);
    expect(shouldShowWhatsNew('1.2.0', '1.1.0')).toBe(false);
    expect(shouldShowWhatsNew(null, '1.1.0')).toBe(false);
  });

  describe('files', () => {
    let dir = '';
    beforeEach(() => (dir = mkdtempSync(path.join(tmpdir(), 'suite-updater-'))));
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('stores the last-run version in a small JSON file', () => {
      const store = createLastRunStore(path.join(dir, 'updater.json'));
      expect(store.read()).toBeNull();
      store.write('1.2.3');
      expect(createLastRunStore(path.join(dir, 'updater.json')).read()).toBe('1.2.3');
    });

    it('treats a damaged last-run file as missing', () => {
      writeFileSync(path.join(dir, 'updater.json'), '{oops');
      expect(createLastRunStore(path.join(dir, 'updater.json')).read()).toBeNull();
    });

    it('reads the bundled excerpt, or null when it is missing or empty', () => {
      writeFileSync(path.join(dir, 'whats-new.md'), '\n- One\n- Two\n');
      expect(readWhatsNew(path.join(dir, 'whats-new.md'))).toBe('- One\n- Two');
      writeFileSync(path.join(dir, 'empty.md'), '  \n');
      expect(readWhatsNew(path.join(dir, 'empty.md'))).toBeNull();
      expect(readWhatsNew(path.join(dir, 'missing.md'))).toBeNull();
    });
  });
});
