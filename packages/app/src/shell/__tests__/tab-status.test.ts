import { FileText } from '@lucide/vue';
import { afterEach, describe, expect, it } from 'vitest';

import { defineFeature, type TabTypeDefinition } from '../types';
import { fixtureCatalog, fixtureFeature } from './fixtures/everything';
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

// Database 1.x §6.1–§6.2 (WP 10.4): a tab type's status (the modified dot, its tooltip and what screen readers hear),
// other features' `tabContext` menu entries, and tabs that come back with `startup.restoreTabs` off.

interface FilePayload {
  path: string;
  modified: boolean;
}

const revealed: unknown[] = [];

const fileTabs: TabTypeDefinition<FilePayload> = {
  type: 'fixture.file',
  component: () => import('./fixtures/FixtureTab.vue'),
  icon: FileText,
  title: (tab) => tab.payload.path.split('/').pop() ?? tab.payload.path,
  status: (tab) => ({ modified: tab.payload.modified, description: tab.payload.path }),
  restoreAlways: (tab) => tab.payload.modified,
};

const fileFeature = defineFeature({
  id: 'file-fixture',
  tabTypes: [fileTabs],
  commands: [
    {
      id: 'fileFixture.reveal',
      title: 'fileFixture.reveal',
      palette: false,
      run: (args) => void revealed.push(args),
    },
    { id: 'fileFixture.hidden', title: 'fileFixture.hidden', palette: false, run: () => undefined },
    {
      id: 'fileFixture.fail',
      title: 'fileFixture.fail',
      palette: false,
      run: () => Promise.reject(new Error('disk full')),
    },
  ],
  menus: [
    {
      menu: 'tabContext',
      command: 'fileFixture.reveal',
      args: (ctx) => ({ tabId: ctx.target?.tabId }),
      when: (ctx) => ctx.target?.tabId !== undefined,
    },
    { menu: 'tabContext', command: 'fileFixture.hidden', when: () => false },
    { menu: 'tabContext', command: 'fileFixture.fail', group: '9-fail' },
  ],
});

const catalogs = [
  fixtureCatalog,
  { fileFixture: { reveal: 'Reveal in folder', hidden: 'Never shown', fail: 'Save' } },
];

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  revealed.length = 0;
});

async function mount(storage = memoryStorage()): Promise<TestApp> {
  const mounted = await mountTestApp({ storage, features: [fixtureFeature, fileFeature], catalogs });
  await openConnection(mounted, CONNECTION_IDS.localSqlite);
  return mounted;
}

const openFile = (a: TestApp, path: string, modified: boolean): string =>
  a.shell.tabs.open({
    type: 'fixture.file',
    title: path,
    connectionId: CONNECTION_IDS.localSqlite,
    pinned: false,
    payload: { path, modified },
  });

describe('tab status', () => {
  it('shows a dot instead of the close button until hovered, and says "modified" to screen readers', async () => {
    app = await mount();
    const id = openFile(app, '/Users/dev/queries/orders.sql', true);
    await settle();
    const tab = byTestId(`shell.tab.${id}`);
    expect(tab?.getAttribute('title')).toBe('/Users/dev/queries/orders.sql');
    expect(tab?.getAttribute('aria-label')).toBe('orders.sql (modified)');
    const dot = byTestId(`shell.tab.${id}.modified`);
    expect(dot?.getAttribute('aria-hidden')).toBe('true');
    expect(dot?.className).toContain('group-hover:hidden');
    const close = byTestId(`shell.tab.${id}.close`);
    expect(close?.className).toContain('hidden');
    expect(close?.className).toContain('group-hover:inline-flex');
    close?.click();
    await settle();
    expect(app.shell.workspace.tabs.map((t) => t.id)).not.toContain(id);
  });

  it('follows the payload, and leaves tabs without a status as they were', async () => {
    app = await mount();
    const id = openFile(app, '/Users/dev/queries/orders.sql', true);
    const note = app.shell.tabs.open({
      type: 'fixture.note',
      title: 'n',
      connectionId: CONNECTION_IDS.localSqlite,
      pinned: false,
      payload: { text: 'n' },
    });
    await settle();
    app.shell.tabs.update(id, { payload: { path: '/Users/dev/queries/orders.sql', modified: false } });
    await settle();
    expect(byTestId(`shell.tab.${id}.modified`)).toBeNull();
    expect(byTestId(`shell.tab.${id}`)?.hasAttribute('aria-label')).toBe(false);
    expect(byTestId(`shell.tab.${id}`)?.getAttribute('title')).toBe('/Users/dev/queries/orders.sql');
    expect(byTestId(`shell.tab.${id}.close`)?.className).not.toContain('group-hover:inline-flex');
    // UI hunt 4 (#14): a tab with no status says its whole name on hover, as a long name is cut in the strip.
    const noteTab = byTestId(`shell.tab.${note}`);
    expect(noteTab?.getAttribute('title')).toBe(noteTab?.querySelector('span.truncate')?.textContent?.trim());
    expect(byTestId(`shell.tab.${note}.modified`)).toBeNull();
  });

  it('shows the dot on a pinned modified tab, which has no close button', async () => {
    app = await mount();
    const id = openFile(app, '/Users/dev/queries/orders.sql', true);
    app.shell.tabs.update(id, { pinned: true });
    await settle();
    expect(byTestId(`shell.tab.${id}.close`)).toBeNull();
    expect(byTestId(`shell.tab.${id}.modified`)?.className).not.toContain('group-hover:hidden');
  });
});

describe('tab context menu', () => {
  it("lists other features' tabContext entries, which receive the tab id", async () => {
    app = await mount();
    const first = openFile(app, '/Users/dev/queries/orders.sql', false);
    openFile(app, '/Users/dev/queries/monthly.sql', false);
    await settle();
    byTestId(`shell.tab.${first}`)?.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
    );
    const item = await waitFor(`shell.tab.${first}.menu.fileFixture.reveal`);
    expect(item.textContent).toContain('Reveal in folder');
    expect(byTestId(`shell.tab.${first}.menu.fileFixture.hidden`)).toBeNull();
    item.click();
    await settle();
    expect(revealed).toEqual([{ tabId: first }]);
  });

  it('shows a failing entry as a toast', async () => {
    app = await mount();
    const id = openFile(app, '/Users/dev/queries/orders.sql', true);
    await settle();
    const shown: unknown[] = [];
    app.shell.toasts.show = (toast) => void shown.push(toast);
    byTestId(`shell.tab.${id}`)?.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
    );
    (await waitFor(`shell.tab.${id}.menu.fileFixture.fail`)).click();
    await settle();
    expect(shown).toEqual([{ kind: 'error', title: "Couldn't run Save", reason: 'disk full' }]);
  });
});

describe('tabs that always restore', () => {
  it('come back with startup.restoreTabs off; the window opens on the welcome view', async () => {
    const storage = memoryStorage();
    app = await mount(storage);
    openFile(app, '/Users/dev/queries/clean.sql', false);
    const kept = openFile(app, '/Users/dev/queries/orders.sql', true);
    await app.shell.settings.set('startup.restoreTabs', false);
    await settle(650);
    app.unmount();

    app = await mountTestApp({ storage, features: [fixtureFeature, fileFeature], catalogs });
    expect(app.shell.workspace.activeConnectionId).toBeNull();
    expect(byTestId('shell.welcome')).not.toBeNull();
    expect(app.shell.workspace.connections.flatMap((c) => c.tabs.map((t) => t.id))).toEqual([kept]);
    await openConnection(app, CONNECTION_IDS.localSqlite);
    expect(app.shell.workspace.activeTab?.id).toBe(kept);
  });
});
