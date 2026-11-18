import type { MenuModel, PreloadApi } from '@suite/contracts';
import { PanelRight } from '@lucide/vue';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { defineFeature } from '../types';
import { calls, confirmations, fixtureCatalog, fixtureFeature } from './fixtures/everything';
import {
  byTestId,
  CONNECTION_IDS,
  memoryStorage,
  mountTestApp,
  openConnection,
  settle,
  waitFor,
  type TestApp,
} from './harness';

// WP 0.4 acceptance criteria 1–7, through the real shell on the mock core.

let app: TestApp | null = null;
beforeEach(() => {
  calls.length = 0;
  confirmations.length = 0;
});
afterEach(() => {
  app?.unmount();
  app = null;
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
});

const key = (k: string, extra: Partial<KeyboardEventInit> & { code?: string } = {}): void => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
};
// Mod is Ctrl in happy-dom (its user agent isn't a Mac).
const modAlt = (letter: string): void =>
  key(letter, { code: `Key${letter.toUpperCase()}`, ctrlKey: true, altKey: true });

describe('extension points (criterion 1)', () => {
  it('shows the welcome view until a connection is active, then the workspace', async () => {
    app = await mountTestApp();
    expect(byTestId('shell.welcome')).not.toBeNull();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    expect(byTestId('shell.workspace')).not.toBeNull();
  });

  it('renders the sidebar panel and status bar item, and opens the tab type', async () => {
    app = await mountTestApp();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    await settle();
    expect(byTestId('shell.sidebar.fixture.tree')?.textContent).toContain('Fixture tree');
    await waitFor('fixture.status.body');
    const id = app.shell.tabs.open({
      type: 'fixture.note',
      title: 'n',
      connectionId: CONNECTION_IDS.localSqlite,
      pinned: false,
      payload: { text: 'hello' },
    });
    await settle();
    expect(byTestId(`shell.tab.${id}`)?.textContent).toContain('Note hello');
    expect((await waitFor('fixture.tab.body')).textContent).toBe('hello');
  });

  it('opens the right and bottom panels', async () => {
    app = await mountTestApp();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    app.shell.panels.open('fixture.detail');
    app.shell.panels.open('fixture.log');
    await waitFor('shell.panel.right.fixture.detail');
    await waitFor('shell.panel.bottom.fixture.log');
    app.shell.panels.close('right');
    await settle();
    expect(byTestId('shell.panel.right')).toBeNull();
  });

  // UI design pass v2, board NebSnippets: two features' right panels are tabs of one card (as Snippets and History),
  // joined by the shell, so neither feature imports the other; the bottom panel keeps its underlined tabs.
  it('draws the right panel as a card whose segmented tabs come from different features', async () => {
    const other = defineFeature({
      id: 'other-panel',
      panels: [
        {
          id: 'other.notes',
          location: 'right',
          title: 'fixture.log',
          icon: PanelRight,
          component: () => import('./fixtures/FixturePanel.vue'),
        },
      ],
    });
    app = await mountTestApp({ features: [fixtureFeature, other] });
    await openConnection(app, CONNECTION_IDS.localSqlite);
    app.shell.panels.open('fixture.detail');
    await waitFor('shell.panel.right.fixture.detail');
    const tabs = byTestId('shell.panel.right')?.querySelector('[role="tablist"]');
    expect(tabs?.className).toContain('bg-neutral-soft');
    expect(
      [...(tabs?.querySelectorAll('[role="tab"]') ?? [])].map((tab) => tab.getAttribute('data-testid')),
    ).toEqual(['shell.panel.right.tab.fixture.detail', 'shell.panel.right.tab.other.notes']);
    byTestId('shell.panel.right.tab.other.notes')?.click();
    await waitFor('shell.panel.right.other.notes');
    expect(byTestId('shell.panel.right.tab.other.notes')?.getAttribute('aria-selected')).toBe('true');
    app.shell.panels.open('fixture.log');
    await waitFor('shell.panel.bottom.fixture.log');
    expect(byTestId('shell.panel.bottom')?.querySelector('[role="tablist"]')?.className).not.toContain(
      'bg-neutral-soft',
    );
  });

  it('runs the command from its keybinding, lists the settings section, and uses the replaced service', async () => {
    app = await mountTestApp();
    modAlt('h');
    await settle();
    expect(calls).toEqual([{ command: 'fixture.hello', source: 'keybinding' }]);
    expect(app.shell.registry.settingsSections.map((s) => s.id)).toEqual(['fixture.settings']);
    await app.shell.services.get('executionConfirm').confirm({
      status: 'needsConfirmation',
      token: 't',
      level: 'confirmWrites',
      environment: 'production',
      connectionName: 'prod-eu',
      statements: [],
      requireTypedName: false,
      origin: 'editor',
    });
    expect(confirmations).toHaveLength(1);
  });
});

describe('landmarks (WP 3.6, A11Y-9, A11Y-10)', () => {
  it('puts the applet in a main landmark with one level-one heading, on the welcome view and in a workspace', async () => {
    app = await mountTestApp();
    expect(document.querySelectorAll('main')).toHaveLength(1);
    await openConnection(app, CONNECTION_IDS.localSqlite);
    expect(document.querySelectorAll('main')).toHaveLength(1);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
  });
});

describe('tab strip (WP 3.6, A11Y-4)', () => {
  it('has no focusable control inside a tab; its close button is for the mouse, Mod+W for the keyboard', async () => {
    app = await mountTestApp();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    const id = app.shell.tabs.open({
      type: 'fixture.note',
      title: 'x',
      connectionId: CONNECTION_IDS.localSqlite,
      pinned: false,
      payload: { text: 'x' },
    });
    await settle();
    const tab = byTestId(`shell.tab.${id}`);
    expect(tab?.querySelectorAll('button, input, a[href], [tabindex]:not([tabindex="-1"])')).toHaveLength(0);
    byTestId(`shell.tab.${id}.close`)?.click();
    await settle();
    expect(app.shell.workspace.tabs.map((t) => t.id)).not.toContain(id);
  });
});

describe('panel tab lists (WP 3.6, A11Y-2)', () => {
  it('hold only tabs; Close sits beside the list', async () => {
    app = await mountTestApp();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    app.shell.panels.open('fixture.log');
    await waitFor('shell.panel.bottom.fixture.log');
    const lists = [...document.querySelectorAll('[data-testid^="shell.panel."] [role="tablist"]')];
    expect(lists.length).toBeGreaterThan(0);
    for (const list of lists) expect(list.querySelectorAll('button:not([role="tab"])')).toHaveLength(0);
  });
});

describe('palette and keybindings (criterion 2)', () => {
  // WP 3.6, A11Y-3: a combobox needs aria-expanded (axe aria-required-attr) and a name.
  it('marks its input as an expanded, named combobox', async () => {
    app = await mountTestApp();
    key('k', { code: 'KeyK', ctrlKey: true });
    await settle();
    const input = byTestId('shell.palette.input');
    expect(input?.getAttribute('aria-expanded')).toBe('true');
    expect(input?.getAttribute('aria-label')).toBeTruthy();
  });

  it('lists commands with shortcuts, filters fuzzily, and runs the chosen one', async () => {
    app = await mountTestApp();
    key('k', { code: 'KeyK', ctrlKey: true });
    await settle();
    expect(byTestId('shell.palette')).not.toBeNull();
    expect(byTestId('shell.palette.item.fixture.hello')?.textContent).toContain('Ctrl+Alt+H');
    const input = byTestId('shell.palette.input') as HTMLInputElement;
    input.value = 'fxhel';
    input.dispatchEvent(new Event('input'));
    await settle();
    const items = [...document.querySelectorAll('[data-testid^="shell.palette.item."]')].map((el) =>
      el.getAttribute('data-testid'),
    );
    expect(items[0]).toBe('shell.palette.item.fixture.hello');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle();
    expect(calls).toEqual([{ command: 'fixture.hello', source: 'palette' }]);
    expect(app.shell.palette.value).toBe(false);
  });

  it('respects when clauses, user overrides and typing in inputs', async () => {
    app = await mountTestApp();
    modAlt('j');
    expect(calls).toEqual([]);
    await app.shell.settings.set('keymap.overrides', { 'fixture.hello': { key: 'Mod+Alt+K' } });
    modAlt('h');
    modAlt('k');
    await settle();
    expect(calls).toEqual([{ command: 'fixture.hello', source: 'keybinding' }]);
    await app.shell.settings.set('keymap.overrides', { 'fixture.hello': null });
    modAlt('k');
    expect(calls).toHaveLength(1);
  });

  it('reports conflicting bindings', async () => {
    app = await mountTestApp();
    await app.shell.settings.set('keymap.overrides', { 'fixture.hello': { key: 'Mod+B' } });
    expect(app.shell.keymap.value.conflicts()).toEqual([
      { chord: 'ctrl+b', commandIds: ['app.toggleSidebar', 'fixture.hello'] },
    ]);
  });
});

describe('tabs and layout persist (criteria 3 and 4)', () => {
  it('restores tabs and layout after a reload, and keeps tabs per connection', async () => {
    const storage = memoryStorage();
    app = await mountTestApp({ storage });
    await openConnection(app, CONNECTION_IDS.localSqlite);
    const first = app.shell.tabs.open({
      type: 'fixture.note',
      title: 'a',
      connectionId: CONNECTION_IDS.localSqlite,
      pinned: false,
      payload: { text: 'a' },
    });
    app.shell.tabs.open({
      type: 'fixture.note',
      title: 'b',
      connectionId: CONNECTION_IDS.localSqlite,
      pinned: false,
      payload: { text: 'b' },
    });
    app.shell.tabs.update(first, { pinned: true });
    await openConnection(app, CONNECTION_IDS.stagingShop);
    app.shell.tabs.open({
      type: 'fixture.note',
      title: 'c',
      connectionId: CONNECTION_IDS.stagingShop,
      pinned: false,
      payload: { text: 'c' },
    });
    await app.shell.commands.execute('app.toggleBottomPanel');
    app.shell.workspace.layout.sidebarWidth = 300;
    await settle(650);
    app.unmount();

    app = await mountTestApp({ storage });
    await settle();
    expect(app.shell.workspace.activeConnectionId).toBe(CONNECTION_IDS.stagingShop);
    expect(app.shell.workspace.tabs.map((t) => t.title)).toEqual(['c']);
    expect(app.shell.workspace.layout).toMatchObject({
      sidebarWidth: 300,
      bottomPanel: { open: true, view: 'fixture.log' },
    });
    app.shell.workspace.setActiveConnection(CONNECTION_IDS.localSqlite);
    expect(app.shell.workspace.tabs.map((t) => [t.title, t.pinned])).toEqual([
      ['a', true],
      ['b', false],
    ]);
  });

  it('reopens the restored connection, which the new core has not opened (C2 gap 2)', async () => {
    const storage = memoryStorage();
    app = await mountTestApp({ storage });
    await openConnection(app, CONNECTION_IDS.localSqlite);
    await settle(650);
    app.unmount();

    app = await mountTestApp({ storage });
    await settle(50);
    expect(app.shell.workspace.activeConnectionId).toBe(CONNECTION_IDS.localSqlite);
    // It opens on Home (home design H4), and the reopen waits for the database applet to be on screen (UI hunt 4).
    expect(app.shell.workspace.home).toBe(true);
    expect(app.mock.state.open.get(CONNECTION_IDS.localSqlite)?.state).not.toBe('ready');
    await app.shell.commands.execute('app.switchApplet', { appletId: 'database' });
    await settle(50);
    expect(app.shell.connections.infos[CONNECTION_IDS.localSqlite]).toMatchObject({ engine: 'sqlite' });
    expect(app.mock.state.open.get(CONNECTION_IDS.localSqlite)?.state).toBe('ready');
  });

  it('starts without tabs when startup.restoreTabs is off', async () => {
    const storage = memoryStorage();
    app = await mountTestApp({ storage });
    await openConnection(app, CONNECTION_IDS.localSqlite);
    app.shell.tabs.open({
      type: 'fixture.note',
      title: 'a',
      connectionId: CONNECTION_IDS.localSqlite,
      pinned: false,
      payload: { text: 'a' },
    });
    await app.shell.settings.set('startup.restoreTabs', false);
    await settle(650);
    app.unmount();
    app = await mountTestApp({ storage });
    expect(app.shell.workspace.activeConnectionId).toBeNull();
    expect(app.shell.workspace.connections).toEqual([]);
  });
});

describe('closing a tab whose canClose throws', () => {
  it('keeps the tab and shows the error as a toast', async () => {
    app = await mountTestApp();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    const shown: unknown[] = [];
    app.shell.toasts.show = (toast) => void shown.push(toast);
    const id = app.shell.tabs.open({
      type: 'fixture.note',
      title: 'x',
      connectionId: CONNECTION_IDS.localSqlite,
      pinned: false,
      payload: { text: 'x', explode: true },
    });
    await settle();
    byTestId(`shell.tab.${id}.close`)?.click();
    await settle();
    expect(app.shell.workspace.tabs.map((t) => t.id)).toEqual([id]);
    expect(shown).toEqual([{ kind: 'error', title: "Couldn't close the tab", reason: 'canClose failed' }]);
  });
});

describe('a single-use transport', () => {
  it('stops retrying once it closes, and says the app needs a restart', async () => {
    const { createMemoryPair } = await import('@suite/rpc');
    const { createMockCore } = await import('@suite/mock-core/testing');
    const { mountApp } = await import('../mount');
    const mock = createMockCore({ storage: memoryStorage() });
    const [client, server] = createMemoryPair();
    mock.connect(server);
    const el = document.createElement('div');
    document.body.append(el);
    const mounted = await mountApp(el, { transport: client, preload: null, features: [], catalogs: [] });
    try {
      client.close();
      mounted.shell.core.reconnect();
      await settle(50);
      expect(mounted.shell.core.status.value).toBe('failed');
      expect(byTestId('shell.reconnecting')?.textContent).toContain('Lost the connection to the core');
      await expect(mounted.shell.core.client.app.info()).rejects.toMatchObject({ code: 'CORE_RESTARTED' });
    } finally {
      mounted.unmount();
      mock.close();
      el.remove();
    }
  });
});

describe('reconnecting (criterion 5)', () => {
  it('shows the banner while the transport is down and recovers without losing tabs', async () => {
    app = await mountTestApp();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    app.shell.tabs.open({
      type: 'fixture.note',
      title: 'kept',
      connectionId: CONNECTION_IDS.localSqlite,
      pinned: false,
      payload: { text: 'kept' },
    });
    const seen: string[] = [];
    app.shell.core.client.on('settings.changed', () => seen.push('changed'));
    app.setCoreDown(true);
    app.transport().close();
    await settle(50);
    expect(app.shell.core.status.value).toBe('reconnecting');
    expect(byTestId('shell.reconnecting')).not.toBeNull();
    app.setCoreDown(false);
    await settle(600);
    expect(app.shell.core.status.value).toBe('ready');
    expect(byTestId('shell.reconnecting')).toBeNull();
    expect(app.shell.workspace.tabs.map((t) => t.title)).toEqual(['kept']);
    await app.shell.core.client.settings.set({ key: 'grid.nullText', value: '∅' });
    await settle();
    expect(seen).toEqual(['changed']);
  });
});

describe('accent (criterion 6)', () => {
  it('follows the connection color, or its environment color', async () => {
    app = await mountTestApp();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    expect(document.documentElement.style.getPropertyValue('--accent-window')).toBe('var(--env-local)');
    const config = await app.shell.core.client.connections.get({ id: CONNECTION_IDS.localSqlite });
    app.shell.connections.upsert(
      await app.shell.core.client.connections.save({ draft: { ...config, color: '#ff00aa' } }),
    );
    await settle();
    expect(document.documentElement.style.getPropertyValue('--accent-window')).toBe('#ff00aa');
    app.shell.workspace.setActiveConnection(null);
    await settle();
    expect(document.documentElement.style.getPropertyValue('--accent-window')).toBe('');
  });
});

// The UI design pass (UI-1): Home, the welcome view and the workspace sit on one white, rounded content panel right
// of the sidebar; tabs carry a selection-bar underline.
describe('content panel and tabs', () => {
  it('puts Home and the welcome view on the content panel', async () => {
    app = await mountTestApp();
    const panel = (): HTMLElement | null | undefined =>
      byTestId('shell.switcher')?.nextElementSibling as HTMLElement;
    expect(panel()?.tagName).toBe('MAIN');
    expect(panel()?.className).toContain('bg-surface-2');
    expect(panel()?.className).toContain('rounded-[calc(var(--suite-radius-panel)+4px)]');
    expect(panel()?.querySelector('[data-testid="shell.home"]')).not.toBeNull();
    await app.shell.commands.execute('app.switchApplet', { appletId: 'database' });
    await settle();
    expect(panel()?.querySelector('[data-testid="shell.welcome"]')).not.toBeNull();
  });

  // UI clarity audit 2, item 32: the panel toggles are on only where the applet on screen shows that panel.
  it('offers the right and bottom panel toggles only in a connection workspace', async () => {
    app = await mountTestApp();
    const on = (id: string): boolean | undefined =>
      app!.shell.registry.commands.get(id)?.when?.(app!.shell.context.view);
    const toggles = ['app.toggleRightPanel', 'app.toggleBottomPanel'];
    for (const id of toggles) expect(on(id), id).toBe(false);
    await openConnection(app, CONNECTION_IDS.localSqlite);
    for (const id of toggles) expect(on(id), id).toBe(true);
    app.shell.workspace.setActiveApplet('sites');
    await settle();
    for (const id of toggles) expect(on(id), id).toBe(false);
  });

  it('puts the workspace sidebar, the tabs, the panels and the status bar on the content panel', async () => {
    app = await mountTestApp();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    await app.shell.commands.execute('app.toggleBottomPanel');
    await settle();
    const main = byTestId('shell.applet.database');
    for (const id of [
      'shell.sidebar',
      'shell.tabs',
      'shell.tabContent',
      'shell.panel.bottom',
      'shell.statusbar',
    ])
      expect(main?.querySelector(`[data-testid="${id}"]`), id).not.toBeNull();
    // A hairline divides the workspace sidebar from the centre.
    expect(byTestId('shell.inset')?.className).toContain('border-s');
    expect(byTestId('shell.inset')?.querySelector('[data-testid="shell.sidebar"]')).toBeNull();
  });

  it('underlines the active tab with the selection bar', async () => {
    app = await mountTestApp();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    const open = (text: string): string =>
      app!.shell.tabs.open({
        type: 'fixture.note',
        title: text,
        connectionId: CONNECTION_IDS.localSqlite,
        pinned: false,
        payload: { text },
      });
    const first = open('one');
    const second = open('two');
    await settle();
    const tab = (id: string) => byTestId(`shell.tab.${id}`);
    expect(tab(second)?.getAttribute('aria-selected')).toBe('true');
    expect(tab(second)?.querySelector('[data-testid="shell.tab.underline"]')?.className).toContain(
      'bg-selection-bar',
    );
    expect(tab(first)?.getAttribute('aria-selected')).toBe('false');
    expect(tab(first)?.querySelector('[data-testid="shell.tab.underline"]')).toBeNull();
  });
});

// Design language D3 (§3 item 7): the shell's own empty states offer one next action with its shortcut.
describe('empty states', () => {
  it('offers a new query tab when no tab is open, once the query feature is there', async () => {
    app = await mountTestApp();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    expect(byTestId('shared.emptyState.action')).toBeNull();
    app.unmount();
    const opened: string[] = [];
    const query = defineFeature({
      id: 'query',
      commands: [{ id: 'query.newTab', title: 'fixture.hello', run: () => void opened.push('new') }],
    });
    app = await mountTestApp({ features: [fixtureFeature, query], catalogs: [fixtureCatalog] });
    await openConnection(app, CONNECTION_IDS.localSqlite);
    const action = byTestId('shared.emptyState.action');
    expect(action?.textContent?.trim()).toBe('Say hello');
    action?.click();
    await settle();
    expect(opened).toEqual(['new']);
  });

  it('offers the command palette on the fallback welcome view', async () => {
    app = await mountTestApp({ features: [] });
    expect(byTestId('shell.welcome')?.textContent).toContain('Open a connection to start.');
    const action = byTestId('shared.emptyState.action');
    expect(action?.textContent?.trim()).toBe('Show command palette');
    action?.click();
    await settle();
    expect(app.shell.palette.value).toBe(true);
  });
});

/** A preload API that records every menu model the app sends, and hands back the menu's command callback. */
function menuPreload(): {
  preload: PreloadApi;
  models: MenuModel[];
  onCommand: () => ((id: string, args?: unknown) => void) | null;
} {
  const models: MenuModel[] = [];
  let onCommand: ((id: string, args?: unknown) => void) | null = null;
  const nothing = () => () => undefined;
  const preload = {
    platform: 'linux',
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
      setModel: (model: MenuModel) => models.push(model),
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
      close: () => undefined,
      onOpenRequest: nothing,
    },
  } satisfies PreloadApi;
  return { preload, models, onCommand: () => onCommand };
}

describe('native menu (criterion 7)', () => {
  it('sends the menu model when registrations change and runs commands from the menu', async () => {
    const { preload, models, onCommand } = menuPreload();
    app = await mountTestApp({ preload });
    await settle(150);
    const view = models.at(-1)?.menus.find((m) => m.id === 'app.view');
    expect(view?.label).toBe('View');
    expect(view?.items).toContainEqual({
      type: 'command',
      commandId: 'fixture.hello',
      label: 'Say hello',
      accelerator: 'CmdOrCtrl+Alt+H',
      enabled: true,
    });
    const sent = models.length;
    await app.shell.settings.set('keymap.overrides', { 'fixture.hello': { key: 'Mod+Alt+Y' } });
    await settle(150);
    expect(models.length).toBe(sent + 1);
    onCommand()?.('fixture.hello');
    await settle();
    expect(calls).toEqual([{ command: 'fixture.hello', source: 'menu' }]);
  });

  it('a language switch re-sends the menu model with translated labels (WP 5.22)', async () => {
    const { preload, models } = menuPreload();
    app = await mountTestApp({ preload });
    // The first model goes out in English; nothing else changes after it.
    await settle(150);
    const sent = models.length;
    expect(models.at(-1)?.menus.find((m) => m.id === 'app.view')?.label).toBe('View');
    app.shell.i18n.global.setLocaleMessage('de', {
      fixture: { hello: 'Sag hallo' },
      shell: { menu: { view: 'Ansicht' } },
    } as unknown as Record<string, string>);
    app.shell.i18n.global.locale.value = 'de';
    await settle(150);
    expect(models.length).toBeGreaterThan(sent);
    const view = models.at(-1)?.menus.find((m) => m.id === 'app.view');
    expect(view?.label).toBe('Ansicht');
    expect(view?.items).toContainEqual(
      expect.objectContaining({ commandId: 'fixture.hello', label: 'Sag hallo' }),
    );
    // English for what German lacks.
    expect(models.at(-1)?.menus.find((m) => m.id === 'app.help')?.label).toBe('Help');
  });
});
