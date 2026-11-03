import { afterEach, describe, expect, it } from 'vitest';

import { CONNECTION_IDS, mountTestApp, openConnection, settle, type TestApp } from './harness';

// C2 gap 10 (APP-4): bulk tab closing and pinning are commands, so they're in the palette and can be bound.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function withTabs(count: number): Promise<{ app: TestApp; ids: string[] }> {
  const mounted = await mountTestApp();
  await openConnection(mounted, CONNECTION_IDS.localSqlite);
  const ids = Array.from({ length: count }, (_, i) =>
    mounted.shell.tabs.open({
      type: 'fixture.note',
      title: `n${i}`,
      connectionId: CONNECTION_IDS.localSqlite,
      pinned: false,
      payload: { text: String(i) },
    }),
  );
  await settle();
  return { app: mounted, ids };
}

const titles = (a: TestApp): string[] => a.shell.workspace.tabs.map((t) => t.title);

describe('tab commands', () => {
  it('are in the palette and the Window menu, enabled only with a tab open', async () => {
    app = await mountTestApp();
    for (const id of ['app.closeOtherTabs', 'app.closeTabsToRight', 'app.closeAllTabs', 'app.togglePinTab']) {
      const command = app.shell.registry.commands.get(id);
      expect(command, id).toBeDefined();
      expect(command?.palette ?? true, id).toBe(true);
      expect(command?.when?.({ ...app.shell.context.view, 'tab.id': null }), id).toBe(false);
      expect(
        app.shell.registry.menus.some((m) => m.menu === 'app.window' && m.command === id),
        id,
      ).toBe(true);
    }
  });

  it('close the others, the ones to the right, or all of them, on the active tab or the one given', async () => {
    const opened = await withTabs(4);
    app = opened.app;
    const [a, b, c] = opened.ids as [string, string, string, string];
    app.shell.tabs.activate(b);
    await app.shell.commands.execute('app.closeTabsToRight');
    expect(titles(app)).toEqual(['n0', 'n1']);
    await app.shell.commands.execute('app.closeOtherTabs', { tabId: a });
    expect(titles(app)).toEqual(['n0']);
    expect(c).toBeDefined();
  });

  it('pins and unpins, and closing all keeps pinned tabs', async () => {
    const opened = await withTabs(3);
    app = opened.app;
    const [, b] = opened.ids as [string, string, string];
    await app.shell.commands.execute('app.togglePinTab', { tabId: b });
    expect(app.shell.workspace.tabs[0]).toMatchObject({ id: b, pinned: true });
    await app.shell.commands.execute('app.closeAllTabs');
    expect(titles(app)).toEqual(['n1']);
    await app.shell.commands.execute('app.togglePinTab', { tabId: b });
    expect(app.shell.workspace.tabs[0]?.pinned).toBe(false);
    await app.shell.commands.execute('app.closeAllTabs');
    expect(titles(app)).toEqual([]);
  });

  // Database 1.x §6.1 (WP 10.4): Cancel in a tab's close prompt stops a bulk close.
  it('stop at the first tab that refuses to close', async () => {
    const opened = await withTabs(4);
    app = opened.app;
    const [a, b, , d] = opened.ids as [string, string, string, string];
    app.shell.tabs.update(b, { payload: { text: '1', locked: true } });
    await app.shell.commands.execute('app.closeTabsToRight', { tabId: a });
    expect(titles(app)).toEqual(['n0', 'n1', 'n2', 'n3']);
    await app.shell.commands.execute('app.closeOtherTabs', { tabId: d });
    expect(titles(app)).toEqual(['n1', 'n2', 'n3']);
    await app.shell.commands.execute('app.closeAllTabs');
    expect(titles(app)).toEqual(['n1', 'n2', 'n3']);
    app.shell.tabs.update(b, { payload: { text: '1' } });
    await app.shell.commands.execute('app.closeAllTabs');
    expect(titles(app)).toEqual([]);
  });

  // UI clarity audit 2, item 2: Reopen closed tab is on only where it can reopen one, and never loses the closed tab.
  it('reopen closed tab is off outside the database applet and with nothing to reopen', async () => {
    const opened = await withTabs(1);
    app = opened.app;
    const reopen = app.shell.registry.commands.get('app.reopenClosedTab');
    const can = (): boolean | undefined => reopen?.when?.(app!.shell.context.view);
    expect(can()).toBe(false);
    await app.shell.tabs.close(opened.ids[0]!);
    expect(can()).toBe(true);
    app.shell.workspace.setActiveApplet('sites');
    await settle();
    expect(can()).toBe(false);
    app.shell.workspace.setActiveApplet('database');
    await settle();
    await app.shell.commands.execute('app.reopenClosedTab');
    expect(titles(app)).toEqual(['n0']);
  });
});
