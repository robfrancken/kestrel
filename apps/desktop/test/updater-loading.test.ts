import { beforeEach, describe, expect, it, vi } from 'vitest';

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

vi.mock('electron-updater', () => {
  state.updaterLoaded = true;
  return {
    autoUpdater: {
      on: (event: string) => state.listeners.push(event),
      checkForUpdates: () => Promise.resolve(),
      logger: null,
    },
  };
});

const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const deps = (testBuild: boolean) => ({
  log: log as never,
  dataDir: '/tmp/none',
  testBuild,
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

  it('loads it when update checks can run', async () => {
    const { initUpdater } = await import('../src/main/updater');
    state.isPackaged = true;
    await initUpdater(deps(false));
    expect(state.listeners).toContain('update-available');
  });
});
