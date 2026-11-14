import type { SessionState } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { defineFeature } from '#app/shell/types';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  eventually,
  key,
  memoryStorage,
  mod,
  mountExplorer,
  openInExplorer,
  settle,
  testIds,
  waitFor,
  type TestApp,
  useLayoutStub,
} from './helpers';

// WP 2.1 items 1 (sidebar panel, header, database switcher, schema filter) and acceptance criterion 2.

useLayoutStub();
let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const bucket = (a: TestApp, id: string) => a.shell.workspace.connections.find((c) => c.connectionId === id);
const topLevel = (): string[] =>
  testIds('explorer.node.').filter((id) => /^explorer\.node\.(schema|database)\./.test(id));

/** Unmounts after the workspace autosave (500 ms) has run, then mounts again on the same storage. */
async function reload(a: TestApp, storage: ReturnType<typeof memoryStorage>): Promise<TestApp> {
  await settle(600);
  a.unmount();
  const next = await mountExplorer({ storage });
  return next;
}

describe('sidebar panel and connection header', () => {
  it('is the first sidebar panel', async () => {
    const other = defineFeature({
      id: 'aaa',
      panels: [
        {
          id: 'aaa.panel',
          location: 'sidebar',
          title: 'fixture.tree',
          icon: { render: () => null },
          component: () => import('#app/shell/__tests__/fixtures/FixturePanel.vue'),
        },
      ],
    });
    app = await mountExplorer({ features: [{ feature: other, applet: 'database' }] });
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    expect(testIds('shell.sidebar.').filter((id) => id.split('.').length === 4)[0]).toBe(
      'shell.sidebar.explorer.tree',
    );
  });

  it('shows the way back, the connection name, its environment in words with a dot, and the server version', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    const header = await waitFor('explorer.header');
    expect(byTestId('explorer.header.name')?.textContent).toContain('prod-eu');
    // Plain text, as the database list says it: the title bar and the status bar carry the loud cue (UI design pass).
    const environment = byTestId('explorer.header.environment');
    expect(environment?.textContent?.trim()).toBe('Production');
    expect(
      environment?.querySelector('[data-testid="shared.connectionColorDot"]')?.getAttribute('style'),
    ).toContain('var(--env-production)');
    expect(header.querySelector('[data-testid^="shared.environmentBadge."]')).toBeNull();
    expect(header.querySelector('[data-testid="explorer.back"]')).not.toBeNull();
    expect(byTestId('explorer.header.version')?.textContent).toContain('PostgreSQL 17.2');
  });
});

/**
 * Mod+Shift+O: the switcher's shortcut since Mod+K went to the command palette (design language D3); Mod+Shift+K stays
 * the SQL editor's delete-line.
 */
const switchDatabase = (): void => key('O', { code: 'KeyO', ctrlKey: true, shiftKey: true });

describe('database switcher (explorer.switchDatabase, Mod+Shift+O)', () => {
  it('leaves Mod+K to the command palette and Mod+Shift+K to the editor', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    key('K', { code: 'KeyK', ctrlKey: true, shiftKey: true });
    await settle();
    expect(byTestId('explorer.switcher')).toBeNull();
    mod('k');
    await settle();
    expect(app.shell.palette.value).toBe(true);
    expect(byTestId('explorer.switcher')).toBeNull();
  });

  it('lists the databases and switches the tree, the tab set and the browse session', async () => {
    app = await mountExplorer();
    const sessions: SessionState[] = [];
    app.shell.core.client.on('session.state', (s) => void sessions.push(s));
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    await eventually(() =>
      expect(topLevel()).toEqual(['explorer.node.schema.analytics', 'explorer.node.schema.public']),
    );
    expect(byTestId('explorer.header.database')?.textContent).toContain('shop');

    switchDatabase();
    await waitFor('explorer.switcher');
    expect(testIds('explorer.switcher.item.')).toEqual([
      'explorer.switcher.item.postgres',
      'explorer.switcher.item.shop',
    ]);
    await click('explorer.switcher.item.postgres');

    await eventually(() => expect(topLevel()).toEqual(['explorer.node.schema.public']));
    expect(byTestId('explorer.switcher')).toBeNull();
    expect(byTestId('explorer.header.database')?.textContent).toContain('postgres');
    expect(bucket(app, CONNECTION_IDS.prodEu)?.database).toBe('postgres');
    await eventually(() =>
      expect(sessions.filter((s) => s.sessionKey === 'browse').at(-1)?.database).toBe('postgres'),
    );
  });

  it('keeps existing tabs on their own database', async () => {
    app = await mountExplorer();
    const sessions: SessionState[] = [];
    app.shell.core.client.on('session.state', (s) => void sessions.push(s));
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    const tabId = app.shell.tabs.open({
      type: 'fixture.note',
      title: 'q',
      connectionId: CONNECTION_IDS.prodEu,
      pinned: false,
      payload: { text: 'q', database: 'shop' },
    });
    await app.shell.featureContext.commands.execute('explorer.switchDatabase');
    await click('explorer.switcher.item.postgres');
    await eventually(() => expect(bucket(app as TestApp, CONNECTION_IDS.prodEu)?.database).toBe('postgres'));
    expect(app.shell.tabs.find((t) => t.id === tabId)?.payload).toEqual({ text: 'q', database: 'shop' });
    expect(sessions.every((s) => s.sessionKey === 'browse')).toBe(true);
  });

  it('keeps the chosen database across a reload', async () => {
    const storage = memoryStorage();
    app = await mountExplorer({ storage });
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    switchDatabase();
    await click('explorer.switcher.item.postgres');
    await eventually(() => expect(topLevel()).toEqual(['explorer.node.schema.public']));

    app = await reload(app, storage);
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    expect(bucket(app, CONNECTION_IDS.prodEu)?.database).toBe('postgres');
    await eventually(() => expect(topLevel()).toEqual(['explorer.node.schema.public']));
    expect(byTestId('explorer.header.database')?.textContent).toContain('postgres');
  });

  it('shows the databases as the top level on engines without schemas', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.stagingShop);
    await eventually(() =>
      expect(topLevel()).toEqual(['explorer.node.database.shop', 'explorer.node.database.shop_archive']),
    );
    expect(byTestId('explorer.schemaFilter.trigger')).toBeNull();
    switchDatabase();
    await click('explorer.switcher.item.shop_archive');
    await eventually(() =>
      expect(bucket(app as TestApp, CONNECTION_IDS.stagingShop)?.database).toBe('shop_archive'),
    );
  });

  it('has no switcher on single-database engines', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.localSqlite);
    expect(byTestId('explorer.header.database')).toBeNull();
    expect(app.shell.context.view.commandExists('explorer.switchDatabase')).toBe(true);
    expect(app.shell.commands.enabled('explorer.switchDatabase')).toBe(false);
  });
});

describe('schema filter', () => {
  it('hides system schemas by default and keeps the choice in uiState', async () => {
    const storage = memoryStorage();
    app = await mountExplorer({ storage });
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    await eventually(() =>
      expect(topLevel()).toEqual(['explorer.node.schema.analytics', 'explorer.node.schema.public']),
    );

    await click('explorer.schemaFilter.trigger');
    const system = await waitFor('explorer.schemaFilter.item.pg_catalog');
    expect(system.getAttribute('aria-checked')).toBe('false');
    expect(byTestId('explorer.schemaFilter.item.public')?.getAttribute('aria-checked')).toBe('true');
    await click('explorer.schemaFilter.item.pg_catalog');
    await click('explorer.schemaFilter.item.analytics');
    await eventually(() =>
      expect(topLevel()).toEqual(['explorer.node.schema.pg_catalog', 'explorer.node.schema.public']),
    );
    const key = `explorer.schemas:${CONNECTION_IDS.prodEu}:shop`;
    await eventually(async () =>
      expect((await (app as TestApp).shell.core.client.uiState.get({ key })).value).toEqual({
        visible: ['pg_catalog', 'public'],
      }),
    );

    app = await reload(app, storage);
    await openInExplorer(app, CONNECTION_IDS.prodEu);
    await eventually(() =>
      expect(topLevel()).toEqual(['explorer.node.schema.pg_catalog', 'explorer.node.schema.public']),
    );
  });
});
