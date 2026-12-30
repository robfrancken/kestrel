import type { HandoffEnvelope, ObjectRef } from '@suite/contracts';
import { PROJECT_IDS } from '@suite/mock-core/testing';
import { flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createLatestSearch } from '#app/shared/composables/latest-search';
import { fixtureCatalog, fixtureFeature } from '#app/shell/__tests__/fixtures/everything';
import {
  byTestId,
  CONNECTION_IDS,
  memoryStorage,
  mountTestApp,
  openConnection,
  settle,
  waitFor,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { defineFeature, type FeatureDefinition } from '#app/shell/types';
import { pushRecent, recentKey } from '../composables/recent';
import { objectAction } from '../composables/sources';
import openAnything from '../feature';
import catalog from '../locales/en.json';

// WP 2.1 items 8 and 9, acceptance criterion 5: Open Anything (Mod+P) and recent objects.

// These tests mount the whole app; in a full parallel run the first one also compiles the lazily loaded
// components, which can pass Vitest's 5 s default on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

const SAVED = { topCustomers: '0191f0a0-0000-7000-8000-00000000d001' };

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.useRealTimers();
});

const calls: { id: string; args: unknown }[] = [];
const recorder = (ids: string[]): FeatureDefinition =>
  defineFeature({
    id: 'recorder',
    commands: ids.map((id) => ({
      id,
      title: 'fixture.hello',
      palette: false,
      run: (args: unknown) => void calls.push({ id, args }),
    })),
  });

async function mount(commands: string[] = [], storage = memoryStorage()): Promise<TestApp> {
  calls.length = 0;
  const a = await mountTestApp({
    storage,
    features: [
      { feature: openAnything, applet: 'database' },
      { feature: fixtureFeature, applet: 'database' },
      ...(commands.length ? [{ feature: recorder(commands), applet: 'database' }] : []),
    ],
    catalogs: [catalog, fixtureCatalog],
  });
  const client = a.shell.core.client;
  client.on('prompt.request', (request) => {
    if (request.kind === 'hostKey')
      void client.prompts.respond({
        promptId: request.promptId,
        response: { kind: 'hostKey', decision: 'acceptOnce' },
      });
  });
  return a;
}

const modP = (): void =>
  void document.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', ctrlKey: true, bubbles: true, cancelable: true }),
  );
const input = (): HTMLInputElement => byTestId('openAnything.input') as HTMLInputElement;
async function type(text: string): Promise<void> {
  input().value = text;
  input().dispatchEvent(new Event('input', { bubbles: true }));
  await flushPromises();
}
const press = (key: string, extra: KeyboardEventInit = {}): void =>
  void input().dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }),
  );
const items = (): string[] =>
  [...document.querySelectorAll('[data-testid^="openAnything.item."]')].map(
    (el) => el.getAttribute('data-testid') ?? '',
  );

async function eventually(check: () => void | Promise<void>, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  for (;;) {
    await flushPromises();
    try {
      await check();
      return;
    } catch (error) {
      if (Date.now() - started > timeoutMs) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

async function openPalette(): Promise<void> {
  modP();
  await waitFor('openAnything.input');
}

describe('Open Anything', () => {
  it('opens with Mod+P and lists connections without one open', async () => {
    app = await mount();
    await openPalette();
    expect(items()).toContain(`openAnything.item.connection.${CONNECTION_IDS.prodEu}`);
  });

  it('finds a table by fuzzy input, with highlights from schema.search', async () => {
    app = await mount(['tableBrowser.open']);
    await openConnection(app, CONNECTION_IDS.prodEu);
    await openPalette();
    await type('ordit');
    await eventually(() => expect(items()[0]).toBe('openAnything.item.object.public.order_items'));
    const marks = [
      ...(byTestId('openAnything.item.object.public.order_items')?.querySelectorAll('[data-match]') ?? []),
    ];
    expect(marks.map((m) => m.textContent).join('')).toBe('ordit');
    press('Enter');
    await settle();
    expect(calls).toEqual([
      {
        id: 'tableBrowser.open',
        args: {
          ref: {
            connectionId: CONNECTION_IDS.prodEu,
            database: 'shop',
            schema: 'public',
            name: 'order_items',
            kind: 'table',
          },
        },
      },
    ]);
    expect(byTestId('openAnything.input')).toBeNull();
  });

  it('finds a saved query and opens it with query.openSaved', async () => {
    app = await mount(['query.openSaved']);
    await openConnection(app, CONNECTION_IDS.prodEu);
    await openPalette();
    await type('top cust');
    await eventually(() => expect(items()[0]).toBe(`openAnything.item.savedQuery.${SAVED.topCustomers}`));
    // Enter waits for schema.search to answer the current text before it runs the top row.
    press('Enter');
    await eventually(() =>
      expect(calls).toEqual([{ id: 'query.openSaved', args: { savedQueryId: SAVED.topCustomers } }]),
    );
  });

  it('falls back to query.newTab with the SQL when query.openSaved does not exist', async () => {
    app = await mount(['query.newTab']);
    await openConnection(app, CONNECTION_IDS.prodEu);
    await openPalette();
    await type('top cust');
    await eventually(() => expect(items()[0]).toBe(`openAnything.item.savedQuery.${SAVED.topCustomers}`));
    press('Enter');
    await eventually(() =>
      expect(calls).toEqual([
        {
          id: 'query.newTab',
          args: { sql: 'SELECT * FROM customers LIMIT 20;', connectionId: CONNECTION_IDS.prodEu },
        },
      ]),
    );
  });

  it('opens a connection with connections.open, and in a new window with Mod+Enter', async () => {
    app = await mount(['connections.open']);
    await openPalette();
    await type('staging');
    await eventually(() =>
      expect(items()[0]).toBe(`openAnything.item.connection.${CONNECTION_IDS.stagingShop}`),
    );
    press('Enter');
    await eventually(() => expect(calls).toHaveLength(1));
    await openPalette();
    await type('staging');
    await eventually(() =>
      expect(items()[0]).toBe(`openAnything.item.connection.${CONNECTION_IDS.stagingShop}`),
    );
    press('Enter', { ctrlKey: true });
    await eventually(() => expect(calls).toHaveLength(2));
    expect(calls).toEqual([
      { id: 'connections.open', args: { connectionId: CONNECTION_IDS.stagingShop, newWindow: false } },
      { id: 'connections.open', args: { connectionId: CONNECTION_IDS.stagingShop, newWindow: true } },
    ]);
  });

  it('opens the connection in this window when connections.open does not exist yet', async () => {
    app = await mount();
    await openPalette();
    await type('local.sq');
    await eventually(() =>
      expect(items()[0]).toBe(`openAnything.item.connection.${CONNECTION_IDS.localSqlite}`),
    );
    press('Enter');
    await eventually(() => expect(app?.shell.workspace.activeConnectionId).toBe(CONNECTION_IDS.localSqlite));
    expect(app.shell.connections.infos[CONNECTION_IDS.localSqlite]).toBeDefined();
  });

  it('switches to the command palette when the query starts with >', async () => {
    app = await mount();
    await openPalette();
    await type('>');
    await eventually(() => expect(app?.shell.palette.value).toBe(true));
    expect(byTestId('openAnything.input')).toBeNull();
  });

  it('opens routines with explorer.showDdl', async () => {
    app = await mount(['explorer.showDdl', 'tableBrowser.open']);
    await openConnection(app, CONNECTION_IDS.prodEu);
    await openPalette();
    await type('order_tot');
    await eventually(() =>
      expect(items()[0]).toBe('openAnything.item.object.public.order_total(order_id integer)'),
    );
    press('Enter');
    await settle();
    expect(calls.map((c) => c.id)).toEqual(['explorer.showDdl']);
  });
});

// Design language D4: Open Anything draws on the shared palette frame (design-language design §3 item 6) and keeps
// its behaviour (review focus 4).
describe('on the shared palette frame', () => {
  const item = (key: string): HTMLElement | null => byTestId(`openAnything.item.${key}`);
  const hint = (name: string): string | null => byTestId(`openAnything.hint.${name}`)?.textContent ?? null;
  const modEnter = (): string => (app?.shell.platform.platform === 'darwin' ? '⌘↵' : 'Ctrl+↵');

  it('draws each group with its label, and each item with an icon tile, its title and its subtitle', async () => {
    app = await mount(['tableBrowser.open']);
    await openConnection(app, CONNECTION_IDS.prodEu);
    await openPalette();
    expect(byTestId('openAnything')?.contains(input())).toBe(true);
    expect(input().getAttribute('aria-controls')).toBe(byTestId('openAnything.list')?.id);

    await type('ordit');
    await eventually(() => expect(items()[0]).toBe('openAnything.item.object.public.order_items'));
    const table = item('object.public.order_items');
    expect(table?.closest('[role="group"]')?.getAttribute('aria-label')).toBe('Objects');
    expect(table?.querySelector('[data-testid="shared.palette.icon"]')).not.toBeNull();
    expect(table?.textContent).toContain('public · Table');
    // v2 (board ShellOpen): the icon bare in grey (principle 8; calm-UI pass 20: no tile), where and what on the right.
    const icon = table?.querySelector<HTMLElement>('[data-testid="shared.palette.icon"]');
    expect(icon?.classList.contains('text-text-2')).toBe(true);
    expect(icon?.style.color).toBe('');
    expect(table?.lastElementChild?.textContent?.trim()).toBe('public · Table');
    expect([...(table?.querySelectorAll('[data-match]') ?? [])].map((m) => m.textContent)).toEqual([
      'ord',
      'it',
    ]);

    await type('top cust');
    const saved = `savedQuery.${SAVED.topCustomers}`;
    await eventually(() => expect(items()[0]).toBe(`openAnything.item.${saved}`));
    expect(item(saved)?.closest('[role="group"]')?.getAttribute('aria-label')).toBe('Saved queries');
    expect(item(saved)?.textContent).toContain('Saved query');
    expect(item(saved)?.querySelector('[data-testid="shared.palette.icon"]')).not.toBeNull();

    await type('staging');
    const staging = `connection.${CONNECTION_IDS.stagingShop}`;
    await eventually(() => expect(items()).toContain(`openAnything.item.${staging}`));
    expect(item(staging)?.closest('[role="group"]')?.getAttribute('aria-label')).toBe('Connections');
    expect(item(staging)?.textContent).toContain('staging-db.example.com');
    expect(item(staging)?.querySelector('[data-testid="shared.engineIcon.mysql"]')).not.toBeNull();
  });

  it("names each connection's host or file and its environment", async () => {
    app = await mount();
    await openPalette();
    const subtitle = (id: string): string | null | undefined =>
      item(`connection.${id}`)?.querySelector('span.truncate.text-xs')?.textContent;
    expect(subtitle(CONNECTION_IDS.prodEu)).toBe('db-eu-private.internal · Production');
    expect(subtitle(CONNECTION_IDS.localSqlite)).toBe('~/Projects/shop/local.sqlite · Local');
  });

  it('lists recent objects first, in their own group, while the query is empty', async () => {
    app = await mount(['tableBrowser.open']);
    await openConnection(app, CONNECTION_IDS.prodEu);
    await openPalette();
    await type('ordit');
    await eventually(() => expect(items()[0]).toBe('openAnything.item.object.public.order_items'));
    press('Enter');
    await settle();
    await openPalette();
    await eventually(() => expect(items()[0]).toBe('openAnything.item.recent.public.order_items'));
    const recent = item('recent.public.order_items');
    expect(recent?.closest('[role="group"]')?.getAttribute('aria-label')).toBe('Recent');
    expect(recent?.getAttribute('aria-selected')).toBe('true');
    expect(input().getAttribute('aria-activedescendant')).toBe(recent?.id);
  });

  it('shows the effective environment as the scope pill', async () => {
    app = await mount();
    await openPalette();
    expect(byTestId('openAnything.scope')).toBeNull();
    await openConnection(app, CONNECTION_IDS.prodEu);
    const scope = await waitFor('openAnything.scope');
    expect(scope.textContent).toContain('prod-eu · Production');
    expect(scope.querySelector('[data-testid="shared.environmentBadge.production"]')).not.toBeNull();
  });

  it('names what Enter, Mod+Enter and > do for the highlighted item in the footer', async () => {
    app = await mount(['tableBrowser.open', 'query.openSaved', 'connections.open']);
    await openConnection(app, CONNECTION_IDS.prodEu);
    await openPalette();
    await type('ordit');
    await eventually(() => expect(items()[0]).toBe('openAnything.item.object.public.order_items'));
    expect(hint('open')).toContain('↵');
    expect(hint('open')).toContain('Open');
    expect(hint('newTab')).toContain(modEnter());
    expect(hint('newTab')).toContain('New tab');
    expect(hint('newWindow')).toBeNull();
    expect(hint('commands')).toContain('>');
    expect(hint('commands')).toContain('Commands');

    // A saved query opens the same way with either key.
    await type('top cust');
    await eventually(() => expect(items()[0]).toBe(`openAnything.item.savedQuery.${SAVED.topCustomers}`));
    expect(hint('open')).toContain('Open');
    expect(hint('newTab')).toBeNull();
    expect(hint('newWindow')).toBeNull();

    // A connection opens in a new window with Mod+Enter.
    await type('staging-sh');
    await eventually(() =>
      expect(items()[0]).toBe(`openAnything.item.connection.${CONNECTION_IDS.stagingShop}`),
    );
    expect(hint('newWindow')).toContain(modEnter());
    expect(hint('newWindow')).toContain('New window');
    expect(hint('newTab')).toBeNull();
    expect(hint('commands')).toContain('Commands');
  });

  it('opens a table in a new tab with Mod+Enter', async () => {
    app = await mount(['tableBrowser.open']);
    await openConnection(app, CONNECTION_IDS.prodEu);
    await openPalette();
    await type('ordit');
    await eventually(() => expect(items()[0]).toBe('openAnything.item.object.public.order_items'));
    press('Enter', { ctrlKey: true });
    await eventually(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({
      id: 'tableBrowser.open',
      args: { ref: { name: 'order_items', kind: 'table' }, newTab: true },
    });
  });

  it('moves the highlight with the arrow keys, wrapping, and runs the clicked item', async () => {
    app = await mount(['connections.open']);
    await openPalette();
    await eventually(() => expect(items().length).toBeGreaterThan(1));
    const options = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    press('ArrowUp');
    await flushPromises();
    const last = options().at(-1);
    expect(last?.getAttribute('aria-selected')).toBe('true');
    expect(input().getAttribute('aria-activedescendant')).toBe(last?.id);
    press('ArrowDown');
    await flushPromises();
    expect(options()[0]?.getAttribute('aria-selected')).toBe('true');

    item(`connection.${CONNECTION_IDS.devMaria}`)?.click();
    await eventually(() =>
      expect(calls).toEqual([
        { id: 'connections.open', args: { connectionId: CONNECTION_IDS.devMaria, newWindow: false } },
      ]),
    );
    expect(byTestId('openAnything.input')).toBeNull();
  });

  it('lets the input take the keys once it has focus', async () => {
    app = await mount();
    await openPalette();
    // The typeahead holds keys (in the window's capture phase) only until the input has focus; afterwards a key is
    // the input's to handle: nothing cancels it on the way.
    input().blur();
    await flushPromises();
    const held = new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true });
    document.body.dispatchEvent(held);
    expect(held.defaultPrevented).toBe(true);
    input().focus();
    await flushPromises();
    const passed = new KeyboardEvent('keydown', { key: 'y', bubbles: true, cancelable: true });
    input().dispatchEvent(passed);
    expect(passed.defaultPrevented).toBe(false);
  });
});

describe('recent objects', () => {
  it('shows objects opened from the palette or in a tab first while the query is empty, and keeps them', async () => {
    const storage = memoryStorage();
    app = await mount(['tableBrowser.open'], storage);
    await openConnection(app, CONNECTION_IDS.prodEu);
    await openPalette();
    await type('ordit');
    await eventually(() => expect(items()[0]).toBe('openAnything.item.object.public.order_items'));
    press('Enter');
    await settle();

    // A tab whose payload names an object counts as opening it.
    const customers: ObjectRef = {
      connectionId: CONNECTION_IDS.prodEu,
      database: 'shop',
      schema: 'public',
      name: 'customers',
      kind: 'table',
    };
    app.shell.tabs.open({
      type: 'fixture.note',
      title: 'customers',
      connectionId: CONNECTION_IDS.prodEu,
      pinned: false,
      payload: { text: 'x', ref: customers },
    });
    const key = recentKey(CONNECTION_IDS.prodEu);
    await eventually(async () =>
      expect(
        ((await app?.shell.core.client.uiState.get({ key }))?.value as ObjectRef[]).map((r) => r.name),
      ).toEqual(['customers', 'order_items']),
    );

    await openPalette();
    expect(items().slice(0, 2)).toEqual([
      'openAnything.item.recent.public.customers',
      'openAnything.item.recent.public.order_items',
    ]);
  });

  it('pushRecent puts the newest first, without duplicates, capped', () => {
    const r = (name: string): ObjectRef => ({
      connectionId: 'c',
      database: 'd',
      schema: 's',
      name,
      kind: 'table',
    });
    expect(pushRecent([r('a'), r('b')], r('b'), 20).map((x) => x.name)).toEqual(['b', 'a']);
    expect(pushRecent([r('a'), r('b')], r('c'), 2).map((x) => x.name)).toEqual(['c', 'a']);
  });
});

describe('search requests', () => {
  it('debounces to 100 ms and never lets a stale response overwrite a fresh one', async () => {
    vi.useFakeTimers();
    const resolvers = new Map<string, (value: string) => void>();
    const searched: string[] = [];
    const aborted: string[] = [];
    const applied: (string | null)[] = [];
    const search = createLatestSearch<string>(
      (text, signal) =>
        new Promise((resolve) => {
          searched.push(text);
          signal.addEventListener('abort', () => aborted.push(text));
          resolvers.set(text, resolve);
        }),
      (value) => void applied.push(value),
    );
    search.set('o');
    search.set('or');
    await vi.advanceTimersByTimeAsync(99);
    expect(searched).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(searched).toEqual(['or']);
    search.set('ord');
    await vi.advanceTimersByTimeAsync(100);
    expect(aborted).toEqual(['or']);
    resolvers.get('ord')?.('fresh');
    resolvers.get('or')?.('stale');
    await vi.advanceTimersByTimeAsync(0);
    expect(applied).toEqual(['fresh']);
  });

  it('objectAction opens data where it can, else the DDL viewer', () => {
    const ref: ObjectRef = { connectionId: 'c', database: 'd', schema: 's', name: 't', kind: 'view' };
    expect(objectAction(ref, (id) => id === 'tableBrowser.open', false)).toEqual({
      command: 'tableBrowser.open',
      args: { ref },
    });
    expect(objectAction(ref, (id) => id === 'tableBrowser.open', true)).toEqual({
      command: 'tableBrowser.open',
      args: { ref, newTab: true },
    });
    expect(objectAction(ref, (id) => id === 'explorer.showDdl', false)?.command).toBe('explorer.showDdl');
    expect(objectAction({ ...ref, kind: 'sequence' }, () => true, false)?.command).toBe('explorer.showDdl');
    expect(objectAction(ref, () => false, false)).toBeNull();
  });
});

describe('the open verb (suite principles §5.4)', () => {
  const opened: HandoffEnvelope[] = [];
  /** database.openEnvironmentConnection as the connections feature runs it: opening makes the target active. */
  const connections = (target: () => TestApp | null) =>
    defineFeature({
      id: 'environment-connections',
      commands: [
        {
          id: 'database.openEnvironmentConnection',
          title: 'fixture.hello',
          palette: false,
          run: (args: unknown) => {
            const envelope = args as HandoffEnvelope;
            opened.push(envelope);
            if (envelope.targetId) target()?.shell.workspace.setActiveConnection(envelope.targetId);
          },
        },
      ],
    });
  const verb = { projectId: PROJECT_IDS.shop, environmentKey: 'staging', payload: {}, query: 'cust' };

  async function mountVerbs(active: string): Promise<TestApp> {
    opened.length = 0;
    const mounted = await mountTestApp({
      scenario: 'projects',
      features: [
        { feature: openAnything, applet: 'database' },
        { feature: connections(() => app), applet: 'database' },
      ],
      catalogs: [catalog, fixtureCatalog],
    });
    await openConnection(mounted, active);
    return mounted;
  }

  it("searches the environment's connection when it is the window's", async () => {
    app = await mountVerbs(CONNECTION_IDS.stagingShop);
    await app.shell.commands.execute('openAnything.show', verb);
    await waitFor('openAnything.input');
    expect(input().value).toBe('cust');
    expect(opened).toEqual([]);
  });

  it("opens the environment's connection first when the window shows another", async () => {
    app = await mountVerbs(CONNECTION_IDS.localSqlite);
    await app.shell.commands.execute('openAnything.show', verb);
    expect(opened).toEqual([
      {
        projectId: PROJECT_IDS.shop,
        environmentKey: 'staging',
        targetId: CONNECTION_IDS.stagingShop,
        payload: {},
      },
    ]);
    await waitFor('openAnything.input');
    expect(input().value).toBe('cust');
    expect(app.shell.workspace.activeConnectionId).toBe(CONNECTION_IDS.stagingShop);
  });

  it('never picks one of several linked connections: the hand-off asks, and nothing is searched', async () => {
    app = await mountVerbs(CONNECTION_IDS.localSqlite);
    await app.shell.core.client.projects.link({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'staging',
      applet: 'database',
      kind: 'connection',
      targetId: CONNECTION_IDS.devMaria,
    });
    await app.shell.commands.execute('openAnything.show', verb);
    await settle();
    expect(opened).toEqual([{ projectId: PROJECT_IDS.shop, environmentKey: 'staging', payload: {} }]);
    expect(byTestId('openAnything.input')).toBeNull();
  });
});
