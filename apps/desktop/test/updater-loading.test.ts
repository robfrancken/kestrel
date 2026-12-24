import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { InstallKind } from '../src/main/updater/install-kind';

// electron-updater (and its fs-extra, js-yaml, semver, lodash…) loads only when update checks are on: never in
// development, test or unpackaged builds (PERF-2, #62: about 5 MB of the main process's private memory).

const state = vi.hoisted(() => ({ isPackaged: false, updaterLoaded: false, listeners: [] as string[] }));

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return state.isPackaged;
    },
    getVersion: () => '1.0.0',
  },
  BrowserWindow: { getFocusedWindow: () => null },
  dialog: {},
  Notification: { isSupported: () => false },
  shell: {},
}));

// The shape Node's ESM loader really gives this CommonJS module: `autoUpdater` is a getter its export scan can't see,
// so only `default` (module.exports) holds it. A named `autoUpdater` here once hid an updater that never started.
vi.mock('electron-updater', () => {
  state.updaterLoaded = true;
  return {
    default: {
      autoUpdater: {
        on: (event: string) => state.listeners.push(event),
        checkForUpdates: () => Promise.resolve(),
        logger: null,
      },
    },
  };
});

const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const deps = (testBuild: boolean, installKind: InstallKind = 'self-update') => ({
  log: log as never,
  dataDir: '/tmp/none',
  testBuild,
  installKind,
  callCore: () => Promise.reject(new Error('no core')),
  openCoreClient: () => null,
});

describe('initUpdater', () => {
  beforeEach(() => {
    vi.resetModules();
    state.listeners = [];
    Object.defineProperty(process, 'resourcesPath', { value: '/tmp/none', configurable: true });
  });

  it('never loads electron-updater in an unpackaged or test build', async () => {
    const { initUpdater } = await import('../src/main/updater');
    state.isPackaged = false;
    await initUpdater(deps(false));
    state.isPackaged = true;
    await initUpdater(deps(true));
    expect(state.updaterLoaded).toBe(false);
  });

  // Before the test that loads it: the module stays loaded once it has been.
  it('never loads it in a Flatpak or an AUR install, which their package managers update', async () => {
    const { initUpdater } = await import('../src/main/updater');
    state.isPackaged = true;
    await initUpdater(deps(false, 'flatpak'));
    await initUpdater(deps(false, 'pacman'));
    expect(state.updaterLoaded).toBe(false);
    expect(log.info).toHaveBeenCalledWith('Updates come from the package manager', { installKind: 'pacman' });
  });

  it('loads it when update checks can run', async () => {
    const { initUpdater } = await import('../src/main/updater');
    state.isPackaged = true;
    await initUpdater(deps(false));
    expect(state.listeners).toContain('update-available');
  });
});
