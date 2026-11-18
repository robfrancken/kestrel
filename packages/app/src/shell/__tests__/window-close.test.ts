import type { PreloadApi } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { closingAsks } from './fixtures/everything';
import { CONNECTION_IDS, mountTestApp, openConnection, settle, type TestApp } from './harness';

// Hunt 5 F11, F12: before the window closes or the app quits, main asks the page (`app.closeWindow`). The page asks
// about each tab's unsaved work, with the tab on screen, and answers with window.close() only when nothing is kept.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});
beforeEach(() => {
  closingAsks.length = 0;
});

/** A preload that counts window.close() and hands back the command callback main's questions arrive on. */
function closingPreload(): {
  preload: PreloadApi;
  closes: () => number;
  send: (id: string, args?: unknown) => void;
} {
  let closes = 0;
  let onCommand: ((id: string, args?: unknown) => void) | null = null;
  const nothing = () => () => undefined;
  const preload = {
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
    menu: {
      setModel: () => undefined,
      onCommand: (cb: (id: string, args?: unknown) => void) => {
        onCommand = cb;
        return () => undefined;
      },
    },
    window: {
      setAccent: () => undefined,
      setBackground: () => undefined,
      setTitle: () => undefined,
      newWindow: () => undefined,
      close: () => void closes++,
      onOpenRequest: nothing,
    },
  } satisfies PreloadApi;
  return { preload, closes: () => closes, send: (id, args) => onCommand?.(id, args) };
}

function note(a: TestApp, connectionId: string, text: string, extra: Record<string, unknown> = {}): string {
  return a.shell.tabs.open({
    type: 'fixture.note',
    title: text,
    connectionId,
    pinned: false,
    payload: { text, ...extra },
  });
}

describe('closing the window (app.closeWindow)', () => {
  it('closes at once when no tab would lose anything', async () => {
    const { preload, closes, send } = closingPreload();
    app = await mountTestApp({ preload });
    await openConnection(app, CONNECTION_IDS.localSqlite);
    note(app, CONNECTION_IDS.localSqlite, 'a');
    note(app, CONNECTION_IDS.localSqlite, 'b', { unsaved: ['window'] });
    send('app.closeWindow', { reason: 'quit' });
    await settle();
    expect(closes()).toBe(1);
    expect(closingAsks).toEqual([]);
  });

  it('asks each tab with unsaved work, on screen, and closes once every one agreed', async () => {
    const { preload, closes, send } = closingPreload();
    app = await mountTestApp({ preload });
    await openConnection(app, CONNECTION_IDS.localSqlite);
    const a = note(app, CONNECTION_IDS.localSqlite, 'a', { unsaved: ['window'] });
    note(app, CONNECTION_IDS.localSqlite, 'b');
    const c = note(app, CONNECTION_IDS.localSqlite, 'c', { unsaved: ['window', 'quit'] });
    send('app.closeWindow', { reason: 'window' });
    await settle();
    expect(closingAsks.map((ask) => [ask.tabId, ask.activeTab, ask.reason])).toEqual([
      [a, a, 'window'],
      [c, c, 'window'],
    ]);
    expect(closes()).toBe(1);
  });

  it('keeps the window when a tab keeps its work, and asks no further', async () => {
    const { preload, closes, send } = closingPreload();
    app = await mountTestApp({ preload });
    await openConnection(app, CONNECTION_IDS.localSqlite);
    const a = note(app, CONNECTION_IDS.localSqlite, 'a', { unsaved: ['quit'], keep: true });
    note(app, CONNECTION_IDS.localSqlite, 'b', { unsaved: ['quit'] });
    send('app.closeWindow', { reason: 'quit' });
    await settle();
    expect(closingAsks.map((ask) => ask.tabId)).toEqual([a]);
    expect(closes()).toBe(0);
  });

  it('brings a tab of another connection forward, past Home, before asking', async () => {
    const { preload, closes, send } = closingPreload();
    app = await mountTestApp({ preload });
    await openConnection(app, CONNECTION_IDS.localSqlite);
    const a = note(app, CONNECTION_IDS.localSqlite, 'a', { unsaved: ['window'] });
    await openConnection(app, CONNECTION_IDS.stagingShop);
    note(app, CONNECTION_IDS.stagingShop, 'b');
    app.shell.workspace.home = true;
    send('app.closeWindow', { reason: 'window' });
    await settle();
    expect(closingAsks).toEqual([
      { tabId: a, reason: 'window', activeTab: a, connection: CONNECTION_IDS.localSqlite, covered: false },
    ]);
    expect(closes()).toBe(1);
  });

  it('asks once while a question is open, however often main asks', async () => {
    const { preload, closes, send } = closingPreload();
    app = await mountTestApp({ preload });
    await openConnection(app, CONNECTION_IDS.localSqlite);
    note(app, CONNECTION_IDS.localSqlite, 'a', { unsaved: ['window'] });
    send('app.closeWindow', { reason: 'window' });
    send('app.closeWindow', { reason: 'window' });
    await settle();
    expect(closingAsks).toHaveLength(1);
    expect(closes()).toBe(1);
  });

  it('treats a close without a reason as the window’s own', async () => {
    const { preload, send } = closingPreload();
    app = await mountTestApp({ preload });
    await openConnection(app, CONNECTION_IDS.localSqlite);
    note(app, CONNECTION_IDS.localSqlite, 'a', { unsaved: ['window'] });
    send('app.closeWindow', { reason: 'nonsense' });
    await settle();
    expect(closingAsks.map((ask) => ask.reason)).toEqual(['window']);
  });
});
