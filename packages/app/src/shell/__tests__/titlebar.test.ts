import type { PreloadApi } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { byTestId, CONNECTION_IDS, mountTestApp, openConnection, settle, type TestApp } from './harness';

// Suite integration §5.1 and §5.6, I4 task 2: the title bar shows only with labs.projects on, and then replaces the
// macOS drag strips; the accent follows the active Project environment unless a connection is active.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  document.documentElement.style.removeProperty('--accent-window');
});

const nothing = () => () => undefined;
const macPreload: PreloadApi = {
  platform: 'darwin',
  versions: { app: '0', electron: '0', chrome: '0', node: '0' },
  windowId: 'w-test',
  isTestBuild: true,
  connectCore: () => Promise.reject(new Error('unused')),
  onCoreRestart: nothing,
  dialogs: {
    openFile: () => Promise.resolve(null),
    saveFile: () => Promise.resolve(null),
    openDirectory: () => Promise.resolve(null),
  },
  shell: { openExternal: () => Promise.resolve(), showItemInFolder: () => undefined },
  menu: { setModel: () => undefined, onCommand: nothing },
  window: {
    setAccent: () => undefined,
    setBackground: () => undefined,
    setTitle: () => undefined,
    newWindow: () => undefined,
    close: () => undefined,
    onOpenRequest: nothing,
  },
};

const accent = (): string => document.documentElement.style.getPropertyValue('--accent-window');

describe('title bar', () => {
  it('is absent with the flag off, and the macOS drag strips are there as before', async () => {
    app = await mountTestApp({ preload: macPreload });
    expect(byTestId('shell.titlebar')).toBeNull();
    expect(byTestId('shell.welcome.drag')).not.toBeNull();
  });

  it('shows with the flag on, clears the traffic lights and replaces the drag strips', async () => {
    app = await mountTestApp({ preload: macPreload, settings: { 'labs.projects': true } });
    const bar = byTestId('shell.titlebar');
    expect(bar).not.toBeNull();
    expect(bar?.className).toContain('pl-[80px]');
    // happy-dom drops -webkit-app-region; the browser test checks the drag regions.
    expect(byTestId('shell.welcome.drag')).toBeNull();
    // Turning it off brings the strips back.
    await app.shell.settings.set('labs.projects', false);
    await settle();
    expect(byTestId('shell.titlebar')).toBeNull();
    expect(byTestId('shell.welcome.drag')).not.toBeNull();
  });

  it('has no traffic-light inset outside macOS', async () => {
    app = await mountTestApp({ settings: { 'labs.projects': true } });
    expect(byTestId('shell.titlebar')?.className).toContain('pl-2');
  });
});

describe('accent', () => {
  it('takes the active environment tag when no connection is active, and the connection wins', async () => {
    app = await mountTestApp({ settings: { 'labs.projects': true } });
    app.shell.workspace.environmentTag = 'staging';
    await settle();
    expect(accent()).toBe('var(--env-staging)');
    await openConnection(app, CONNECTION_IDS.localSqlite);
    await settle();
    expect(accent()).not.toBe('var(--env-staging)');
    expect(accent()).toBe(
      app.shell.connections.active?.color ?? `var(--env-${app.shell.connections.active?.environment})`,
    );
  });

  it('ignores the environment with the flag off', async () => {
    app = await mountTestApp();
    app.shell.workspace.environmentTag = 'production';
    await settle();
    expect(accent()).toBe('');
  });
});
