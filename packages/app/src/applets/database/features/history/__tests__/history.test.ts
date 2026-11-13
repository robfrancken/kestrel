import { suiteError, type HistoryEntry, type HistoryQuery } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  CONNECTION_IDS,
  mountTestApp,
  openConnection,
  settle,
  waitFor,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { defineFeature } from '#app/shell/types';
import { createHistorySearch } from '../composables/search';
import feature from '../feature';
import catalog from '../locales/en.json';

// The history panel (WP 2.3 item 7, acceptance criterion 7).

const entry = (n: number, executedAt: string, extra: Partial<HistoryEntry> = {}): HistoryEntry => ({
  id: `h${n}`,
  connectionId: 'c1',
  connectionName: 'one',
  database: null,
  sql: `SELECT ${n}`,
  executedAt,
  durationMs: 1,
  status: 'ok',
  rowCount: 1,
  rowsAffected: null,
  errorMessage: null,
  origin: 'editor',
  ...extra,
});

/** The core's semantics: newest first, `before` is a strict executedAt bound. */
function fakeSearch(all: HistoryEntry[]) {
  return vi.fn((query: HistoryQuery) =>
    Promise.resolve(
      all
        .filter((e) => query.before === undefined || e.executedAt < query.before)
        .filter((e) => query.text === undefined || e.sql.includes(query.text))
        .sort((a, b) => b.executedAt.localeCompare(a.executedAt) || b.id.localeCompare(a.id))
        .slice(0, query.limit),
    ),
  );
}

describe('history search', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('loads the first page without a cursor', async () => {
    const search = fakeSearch([entry(1, '2026-10-01T10:00:00.000Z'), entry(2, '2026-10-01T11:00:00.000Z')]);
    const history = createHistorySearch(search, { pageSize: 50 });
    await history.refresh();
    expect(search).toHaveBeenCalledWith({ limit: 50 }, expect.anything());
    expect(history.entries.value.map((e) => e.id)).toEqual(['h2', 'h1']);
    expect(history.done.value).toBe(true);
  });

  it('debounces typing into one search with the latest text', async () => {
    vi.useFakeTimers();
    const search = fakeSearch([entry(1, '2026-10-01T10:00:00.000Z')]);
    const history = createHistorySearch(search, { debounceMs: 100 });
    history.setFilters({ text: 'S' });
    history.setFilters({ text: 'SE' });
    history.setFilters({ text: 'SEL' });
    expect(search).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0]?.[0]).toMatchObject({ text: 'SEL' });
  });

  it('passes the connection and status filters and drops empty text', async () => {
    const search = fakeSearch([]);
    const history = createHistorySearch(search, { debounceMs: 0 });
    history.setFilters({ text: '  ', connectionId: 'c1', status: 'error' });
    await history.refresh();
    expect(search.mock.lastCall?.[0]).toEqual({ connectionId: 'c1', status: 'error', limit: 100 });
  });

  it('discards stale results and aborts the stale request', async () => {
    const resolvers: ((value: HistoryEntry[]) => void)[] = [];
    const signals: AbortSignal[] = [];
    const search = vi.fn(
      (_query: HistoryQuery, options: { signal: AbortSignal }) =>
        new Promise<HistoryEntry[]>((resolve) => {
          signals.push(options.signal);
          resolvers.push(resolve);
        }),
    );
    const history = createHistorySearch(search, { debounceMs: 0 });
    const first = history.refresh();
    const second = history.refresh();
    resolvers[1]?.([entry(2, '2026-10-01T11:00:00.000Z')]);
    resolvers[0]?.([entry(1, '2026-10-01T10:00:00.000Z')]);
    await Promise.all([first, second]);
    expect(signals[0]?.aborted).toBe(true);
    expect(history.entries.value.map((e) => e.id)).toEqual(['h2']);
  });

  it('pages with the before cursor without duplicating or skipping entries that share a timestamp', async () => {
    const all = [
      entry(1, '2026-10-01T10:00:00.000Z'),
      entry(2, '2026-10-01T11:00:00.000Z'),
      entry(3, '2026-10-01T11:00:00.000Z'),
      entry(4, '2026-10-01T11:00:00.000Z'),
      entry(5, '2026-10-01T12:00:00.000Z'),
      entry(6, '2026-10-01T13:00:00.000Z'),
    ];
    const history = createHistorySearch(fakeSearch(all), { pageSize: 2 });
    await history.refresh();
    for (let i = 0; i < 10 && !history.done.value; i++) await history.loadMore();
    const ids = history.entries.value.map((e) => e.id);
    expect(ids).toEqual(['h6', 'h5', 'h4', 'h3', 'h2', 'h1']);
    expect(history.done.value).toBe(true);
  });

  it('pages past more same-timestamp entries than fit on one page', async () => {
    const all = [1, 2, 3, 4].map((n) => entry(n, '2026-10-01T11:00:00.000Z'));
    all.push(entry(9, '2026-10-01T09:00:00.000Z'));
    const history = createHistorySearch(fakeSearch(all), { pageSize: 2 });
    await history.refresh();
    for (let i = 0; i < 10 && !history.done.value; i++) await history.loadMore();
    const ids = history.entries.value.map((e) => e.id);
    expect(ids).toEqual(['h4', 'h3', 'h2', 'h1', 'h9']);
    expect(history.done.value).toBe(true);
  });

  it('filters by date range and stops paging at the first older entry', async () => {
    const now = Date.parse('2026-10-11T12:00:00.000Z');
    const all = [
      entry(1, '2026-09-01T10:00:00.000Z'),
      entry(2, '2026-10-08T10:00:00.000Z'),
      entry(3, '2026-10-11T10:00:00.000Z'),
    ];
    const search = fakeSearch(all);
    const history = createHistorySearch(search, { pageSize: 1, now: () => now, debounceMs: 0 });
    history.setFilters({ range: 'week' });
    await history.refresh();
    for (let i = 0; i < 10 && !history.done.value; i++) await history.loadMore();
    expect(history.entries.value.map((e) => e.id)).toEqual(['h3', 'h2']);
    expect(history.done.value).toBe(true);
  });

  it('removes entries locally', async () => {
    const history = createHistorySearch(fakeSearch([entry(1, '2026-10-01T10:00:00.000Z')]));
    await history.refresh();
    history.remove(['h1']);
    expect(history.entries.value).toEqual([]);
  });
});

// The panel, on the mock core with local.sqlite active. The fixture history has three prod-eu entries.

const calls: { id: string; args: unknown }[] = [];
const queryCommands = (ids: string[]) =>
  defineFeature({
    id: 'query-test',
    commands: ids.map((id) => ({
      id,
      title: id,
      run: (args: unknown) => void calls.push({ id, args }),
    })),
  });

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  calls.length = 0;
});

async function openPanel(commands: string[] = ['query.openHistoryEntry', 'query.newTab']): Promise<TestApp> {
  app = await mountTestApp({
    features: [
      { feature, applet: 'database' },
      { feature: queryCommands(commands), applet: 'database' },
    ],
    catalogs: [catalog],
  });
  await openConnection(app, CONNECTION_IDS.localSqlite);
  await app.shell.featureContext.commands.execute('history.show');
  await waitFor('shell.panel.right.history');
  await waitFor('history.entry.0191f0a0-0000-7000-8000-0000000e0001');
  return app;
}

const FIRST = '0191f0a0-0000-7000-8000-0000000e0001';
const SECOND = '0191f0a0-0000-7000-8000-0000000e0002';

const click = async (id: string): Promise<void> => {
  (await waitFor(id)).click();
  await settle();
};

describe('history panel', () => {
  it('registers history.show on Mod+Shift+H, which opens the right panel', async () => {
    app = await mountTestApp({ features: [{ feature, applet: 'database' }], catalogs: [catalog] });
    await openConnection(app, CONNECTION_IDS.localSqlite);
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'H', code: 'KeyH', ctrlKey: true, shiftKey: true, bubbles: true }),
    );
    await waitFor('shell.panel.right.history');
    expect(app.shell.panels.active('right')).toBe('history');
  });

  it('lists entries newest first and searches through history.search', async () => {
    await openPanel();
    const input = (await waitFor('history.search')) as HTMLInputElement;
    input.value = 'custmers';
    input.dispatchEvent(new Event('input'));
    await settle(150);
    expect(byTestId(`history.entry.${SECOND}`)).not.toBeNull();
    expect(byTestId(`history.entry.${FIRST}`)).toBeNull();
  });

  it('filters by status', async () => {
    await openPanel();
    // UI-15: an ok entry says nothing about its status; a failed one says so first, in the danger colour.
    expect(byTestId(`history.entry.${FIRST}.status`)).toBeNull();
    const select = (await waitFor('history.filter.status')) as HTMLSelectElement;
    select.value = 'error';
    select.dispatchEvent(new Event('change'));
    await settle(150);
    expect(byTestId(`history.entry.${SECOND}`)).not.toBeNull();
    expect(byTestId(`history.entry.${FIRST}`)).toBeNull();
    expect(byTestId(`history.entry.${SECOND}.status`)?.textContent).toContain('Failed');
    expect(byTestId(`history.entry.${SECOND}.status`)?.classList.contains('text-danger')).toBe(true);
  });

  // WP 3.6, CONS-2: "No history yet" contradicted "No statements match these filters".
  it('says no matches, not "yet", when the filters hide every entry', async () => {
    await openPanel();
    const search = (await waitFor('history.search')) as HTMLInputElement;
    search.value = 'zzz-nothing-matches';
    search.dispatchEvent(new Event('input'));
    await settle(150);
    const empty = await waitFor('history.empty');
    expect(empty.textContent).toContain('No matches');
    expect(empty.textContent).not.toContain('yet');
    await click('shared.emptyState.clearFilters');
    await settle(150);
    expect(search.value).toBe('');
    expect(byTestId(`history.entry.${FIRST}`)).not.toBeNull();
  });

  it('opens an entry in a new tab through query.openHistoryEntry', async () => {
    await openPanel();
    await click(`history.entry.${FIRST}.open`);
    expect(calls).toEqual([{ id: 'query.openHistoryEntry', args: { historyId: FIRST } }]);
  });

  it('inserts with query.insertText when it exists, else opens a new tab with the SQL', async () => {
    await openPanel(['query.newTab']);
    await click(`history.entry.${FIRST}.insert`);
    expect(calls).toEqual([{ id: 'query.newTab', args: { sql: 'SELECT * FROM customers LIMIT 20' } }]);
    app?.unmount();
    calls.length = 0;
    await openPanel(['query.insertText', 'query.newTab']);
    await click(`history.entry.${FIRST}.insert`);
    expect(calls).toEqual([{ id: 'query.insertText', args: { text: 'SELECT * FROM customers LIMIT 20' } }]);
  });

  it('copies the SQL', async () => {
    await openPanel();
    const write = vi
      .spyOn(app!.shell.featureContext.platform.clipboard, 'writeText')
      .mockResolvedValue(undefined);
    await click(`history.entry.${FIRST}.copy`);
    expect(write).toHaveBeenCalledWith('SELECT * FROM customers LIMIT 20');
  });

  it('deletes an entry through history.delete', async () => {
    await openPanel();
    await click(`history.entry.${FIRST}.delete`);
    expect(byTestId(`history.entry.${FIRST}`)).toBeNull();
    const left = await app!.shell.core.client.history.search({ limit: 10 });
    expect(left.map((e) => e.id)).not.toContain(FIRST);
  });

  it('clears the active connection after confirmation, and cancelling keeps everything', async () => {
    await openPanel();
    const client = app!.shell.core.client;
    const local = {
      connectionId: CONNECTION_IDS.localSqlite,
      connectionName: 'local.sqlite',
      database: null,
      executedAt: '2026-09-30T10:00:00.000Z',
      durationMs: 1,
      status: 'ok' as const,
      rowCount: 1,
      rowsAffected: null,
      errorMessage: null,
      origin: 'editor' as const,
    };
    app!.mock.state.history.push({ ...local, id: 'local-1', sql: 'SELECT 1' });
    await click('history.clear.connection');
    await click('shell.dialog.cancel');
    expect((await client.history.search({ limit: 10 })).map((e) => e.id)).toContain('local-1');
    await click('history.clear.connection');
    expect(byTestId('shell.dialog')?.textContent).toContain('local.sqlite');
    await click('shell.dialog.confirm');
    await settle();
    const left = (await client.history.search({ limit: 10 })).map((e) => e.id);
    expect(left).not.toContain('local-1');
    expect(left).toContain(FIRST);
    expect(byTestId(`history.entry.${FIRST}`)).not.toBeNull();
  });

  it('clears everything after confirmation', async () => {
    await openPanel();
    await click('history.clear.all');
    await click('shell.dialog.confirm');
    await settle();
    expect(byTestId('history.empty')).not.toBeNull();
  });

  it('hides open and insert when no query command exists', async () => {
    await openPanel([]);
    expect(byTestId(`history.entry.${FIRST}.open`)).toBeNull();
    expect(byTestId(`history.entry.${FIRST}.insert`)).toBeNull();
    expect(byTestId(`history.entry.${FIRST}.copy`)).not.toBeNull();
  });

  it('shows a statement run while the panel is open', async () => {
    await openPanel();
    const sql = 'SELECT fresh_statement';
    app!.mock.state.history.push({
      id: 'fresh-1',
      connectionId: CONNECTION_IDS.localSqlite,
      connectionName: 'local.sqlite',
      database: null,
      sql,
      executedAt: '2026-10-11T10:00:00.000Z',
      durationMs: 1,
      status: 'ok',
      rowCount: 1,
      rowsAffected: null,
      errorMessage: null,
      origin: 'editor',
    });
    app!.mock.state.console({
      connectionId: CONNECTION_IDS.localSqlite,
      sessionKey: 'tab:1',
      origin: 'editor',
      sql,
      startedAt: '2026-10-11T10:00:00.000Z',
      durationMs: 1,
      status: 'ok',
      rowCount: 1,
      rowsAffected: null,
      error: null,
    });
    await waitFor('history.entry.fresh-1', 3000);
  });

  it('loads the next page from the list end', async () => {
    await openPanel();
    expect(byTestId('history.loadMore')).toBeNull();
    expect(byTestId('history.end')).not.toBeNull();
  });
});

// WP 3.6, CONS-16: a load error was plain red text, and the first load showed nothing at all.
describe('history panel errors and loading', () => {
  async function mountWith(search: () => Promise<HistoryEntry[]>): Promise<TestApp> {
    app = await mountTestApp({ features: [{ feature, applet: 'database' }], catalogs: [catalog] });
    await openConnection(app, CONNECTION_IDS.localSqlite);
    // The client's namespaces are proxies, so the panel gets a client whose history.search is the test's.
    const client = app.shell.core.client;
    Object.defineProperty(app.shell.core, 'client', {
      configurable: true,
      value: new Proxy(client, {
        get: (target, key) => (key === 'history' ? { search } : (Reflect.get(target, key) as unknown)),
      }),
    });
    await app.shell.featureContext.commands.execute('history.show');
    await waitFor('shell.panel.right.history');
    return app;
  }

  it('shows a load error in an ErrorBlock', async () => {
    await mountWith(() =>
      Promise.reject(suiteError('INTERNAL', 'database is locked', { detail: 'SQLITE_BUSY' })),
    );
    const block = await waitFor('shared.errorBlock');
    expect(byTestId('history.error')?.contains(block)).toBe(true);
    expect(block.textContent).toContain('database is locked');
    expect(byTestId('history.empty')).toBeNull();
  });

  it('retries a failed load', async () => {
    let fail = true;
    const search = vi.fn(() =>
      fail ? Promise.reject(suiteError('INTERNAL', 'database is locked')) : Promise.resolve([]),
    );
    await mountWith(search);
    await waitFor('shared.errorBlock');
    fail = false;
    await click('history.error.retry');
    await waitFor('history.empty');
    expect(byTestId('history.error')).toBeNull();
  });

  it('shows a loading indicator until the first page arrives', async () => {
    let resolve: (entries: HistoryEntry[]) => void = () => undefined;
    await mountWith(() => new Promise((r) => (resolve = r)));
    await waitFor('history.loading');
    expect(byTestId('history.empty')).toBeNull();
    resolve([]);
    await waitFor('history.empty');
    expect(byTestId('history.loading')).toBeNull();
  });
});

describe('history entry: query parameters (WP 5.13, PARAM-4)', () => {
  async function showWith(params: HistoryEntry['params']): Promise<void> {
    app = await mountTestApp({ features: [{ feature, applet: 'database' }], catalogs: [catalog] });
    await openConnection(app, CONNECTION_IDS.localSqlite);
    app.mock.state.history.push(
      entry(99, '2099-01-01T00:00:00.000Z', {
        id: 'with-params',
        connectionId: CONNECTION_IDS.localSqlite,
        params,
      }),
    );
    await app.shell.featureContext.commands.execute('history.show');
    await waitFor('history.entry.with-params');
  }
  const shown = (): string[] =>
    [...document.querySelectorAll('[data-testid="history.entry.with-params.param"]')].map(
      (el) => el.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    );

  it('lists the values under the SQL, a redacted one as hidden', async () => {
    await showWith({ id: 7, name: 'Ada', none: null, password: '[redacted]' });
    expect(shown()).toEqual(['id = 7', 'name = Ada', 'none = NULL', 'password = hidden']);
    expect(byTestId('history.entry.with-params.more')).toBeNull();
  });

  it('shows five, then how many more', async () => {
    await showWith({ a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7 });
    expect(shown()).toHaveLength(5);
    expect(byTestId('history.entry.with-params.more')?.textContent?.trim()).toBe('+2 more');
  });

  it('shows nothing extra for an entry without values', async () => {
    await showWith(null);
    expect(byTestId('history.entry.with-params.params')).toBeNull();
  });
});
