import { defaultSettings, type ConsoleEntry } from '@suite/contracts';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { watch } from 'vue';

import {
  byTestId,
  CONNECTION_IDS,
  mountTestApp,
  openConnection,
  settle,
  waitFor,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { sidebarRowHeight } from '#app/shared/row-height';
import feature from '../feature';
import catalog from '../locales/en.json';
import { MAX_ENTRIES, useConsoleLogStore } from '../stores/console';

// The console log (WP 2.3 item 9, acceptance criterion 9).

const entry = (n: number, extra: Partial<ConsoleEntry> = {}): ConsoleEntry => ({
  id: `e${n}`,
  connectionId: 'c1',
  sessionKey: 'tab:1',
  origin: 'editor',
  sql: `SELECT ${n}`,
  startedAt: new Date(Date.UTC(2026, 9, 11, 10, 0, 0, n)).toISOString(),
  durationMs: 3,
  status: 'ok',
  rowCount: 1,
  rowsAffected: null,
  error: null,
  ...extra,
});

describe('console store', () => {
  /** Frames drawn on demand: happy-dom's requestAnimationFrame is a setImmediate, a "frame" after every task. */
  function frames(): { draw(): void; requested(): number } {
    const callbacks = new Map<number, FrameRequestCallback>();
    let next = 0;
    let requested = 0;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      requested++;
      callbacks.set(++next, callback);
      return next;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => void callbacks.delete(id));
    return {
      draw() {
        const due = [...callbacks.values()];
        callbacks.clear();
        for (const callback of due) callback(performance.now());
      },
      requested: () => requested,
    };
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const ids = (from: number, to: number): string[] =>
    Array.from({ length: to - from }, (_, i) => `e${from + i}`);

  // ROB-137: a SQL file's statements arrive one port message (one task) each; applying them one by one redrew the
  // panel 5,000 times.
  it('applies everything that arrived since the last frame at once, in arrival order', async () => {
    setActivePinia(createPinia());
    const store = useConsoleLogStore();
    const frame = frames();
    let updates = 0;
    watch(
      () => store.entries,
      () => updates++,
      { flush: 'sync' },
    );
    for (let n = 0; n < 5000; n++) {
      store.add(entry(n));
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(store.entries).toHaveLength(0);
    expect(frame.requested()).toBe(1);
    frame.draw();
    expect(updates).toBe(1);
    expect(store.entries.map((e) => e.id)).toEqual(ids(0, 5000));
    store.add(entry(5000));
    frame.draw();
    expect(updates).toBe(2);
    expect(store.entries.at(-1)?.id).toBe('e5000');
  });

  it(`keeps at most ${MAX_ENTRIES} entries, dropping the oldest`, () => {
    setActivePinia(createPinia());
    const store = useConsoleLogStore();
    const frame = frames();
    for (let n = 0; n < MAX_ENTRIES + 5; n++) store.add(entry(n));
    frame.draw();
    expect(store.entries).toHaveLength(MAX_ENTRIES);
    expect(store.entries[0]?.id).toBe('e5');
    expect(store.entries.at(-1)?.id).toBe(`e${MAX_ENTRIES + 4}`);
    store.add(entry(MAX_ENTRIES + 5));
    frame.draw();
    expect(store.entries).toHaveLength(MAX_ENTRIES);
    expect(store.entries[0]?.id).toBe('e6');
  });

  it('keeps the newest entries while no frame is drawn (a hidden window)', () => {
    setActivePinia(createPinia());
    const store = useConsoleLogStore();
    const frame = frames();
    for (let n = 0; n < 3 * MAX_ENTRIES + 7; n++) store.add(entry(n));
    frame.draw();
    expect(store.entries.map((e) => e.id)).toEqual(ids(2 * MAX_ENTRIES + 7, 3 * MAX_ENTRIES + 7));
  });

  it('clears one connection, including entries not applied yet', () => {
    setActivePinia(createPinia());
    const store = useConsoleLogStore();
    const frame = frames();
    store.add(entry(1));
    frame.draw();
    store.add(entry(2, { connectionId: 'c2' }));
    store.add(entry(3));
    store.clear('c1');
    expect(store.entries.map((e) => e.id)).toEqual(['e2']);
    frame.draw();
    expect(store.entries.map((e) => e.id)).toEqual(['e2']);
  });
});

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const LOCAL = CONNECTION_IDS.localSqlite;

async function mount(): Promise<TestApp> {
  app = await mountTestApp({ features: [{ feature, applet: 'database' }], catalogs: [catalog] });
  await openConnection(app, LOCAL);
  return app;
}

/** What the core broadcasts for every statement it sends. */
const emit = async (extra: Partial<ConsoleEntry>): Promise<void> => {
  app!.mock.state.console({ ...entry(0, { connectionId: LOCAL }), ...extra });
  await settle();
};

async function openPanel(): Promise<TestApp> {
  await mount();
  await app!.shell.featureContext.commands.execute('consoleLog.toggle');
  await waitFor('console-log.panel');
  return app!;
}

const rows = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[data-testid="console-log.entry"]'),
];

const choose = async (id: string, value: string): Promise<void> => {
  const select = (await waitFor(id)) as HTMLSelectElement;
  select.value = value;
  select.dispatchEvent(new Event('change'));
  await settle();
};

describe('console panel', () => {
  it('consoleLog.toggle (Mod+Shift+L) toggles the bottom panel', async () => {
    await mount();
    const press = (): void =>
      void document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'L',
          code: 'KeyL',
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
        }),
      );
    press();
    await waitFor('shell.panel.bottom.console');
    expect(app!.shell.panels.active('bottom')).toBe('console');
    press();
    await settle();
    expect(byTestId('shell.panel.bottom.console')).toBeNull();
  });

  it('shows the active connection’s entries newest last, with origin, status, duration and SQL', async () => {
    await mount();
    // Received before the panel opens: the feature listens from startup.
    await emit({ sql: 'SELECT 1', origin: 'app', durationMs: 4 });
    await emit({ sql: 'SELECT 2', connectionId: CONNECTION_IDS.prodEu });
    await app!.shell.featureContext.commands.execute('consoleLog.toggle');
    await waitFor('console-log.panel');
    await emit({
      sql: 'SELECT boom',
      origin: 'editor',
      status: 'error',
      error: 'syntax error',
      durationMs: 1500,
    });
    const shown = rows();
    expect(shown).toHaveLength(2);
    expect(shown[0]?.textContent).toContain('SELECT 1');
    expect(shown[0]?.textContent).toContain('4 ms');
    expect(shown[0]?.getAttribute('data-origin')).toBe('app');
    // Theming design §6: status colours come from the theme's tokens.
    expect(shown[0]?.querySelector('[role="img"]')?.classList.contains('text-success')).toBe(true);
    expect(shown[1]?.textContent).toContain('SELECT boom');
    expect(shown[1]?.textContent).toContain('1.5 s');
    expect(shown[1]?.getAttribute('data-status')).toBe('error');
    expect(shown[1]?.textContent).toContain('syntax error');
    // UI-27 (board NebConsole): a failed row is tinted red, and each origin has its dot: grey, amber where data comes in.
    expect(shown[1]?.className).toContain('bg-danger-soft');
    expect(shown[1]?.querySelector('[data-testid="console-log.entry.dot"]')?.className).toContain(
      'bg-text-3',
    );
    // The count is plain text, not a chip (calm-UI pass 17).
    expect(byTestId('console-log.count')?.getAttribute('data-slot')).toBeNull();
  });

  it('shows statements the editor runs', async () => {
    await openPanel();
    await app!.shell.core.client.query.run({
      connectionId: LOCAL,
      sessionKey: 'tab:console-test',
      sql: 'SELECT 1 AS one',
      sqlOffset: 0,
    });
    for (let i = 0; i < 50 && rows().length === 0; i++) await settle(10);
    expect(rows()[0]?.textContent).toContain('SELECT 1 AS one');
    expect(rows()[0]?.getAttribute('data-origin')).toBe('editor');
  });

  it('filters by origin and status', async () => {
    await openPanel();
    await emit({ sql: 'SELECT app', origin: 'app' });
    await emit({ sql: 'SELECT editor', origin: 'editor' });
    await emit({ sql: 'UPDATE grid', origin: 'grid', status: 'error', error: 'nope' });
    await choose('console-log.filter.origin', 'grid');
    expect(rows().map((r) => r.textContent)).toEqual([expect.stringContaining('UPDATE grid')]);
    await choose('console-log.filter.origin', '');
    await choose('console-log.filter.status', 'ok');
    expect(rows()).toHaveLength(2);
  });

  // Database 1.x §7.1 (CONN-11): startup statements have their own origin.
  it('labels startup statements and filters by them', async () => {
    await openPanel();
    await emit({ sql: 'SET search_path = app', origin: 'startup' });
    await emit({ sql: 'SELECT editor', origin: 'editor' });
    const options = [...((await waitFor('console-log.filter.origin')) as HTMLSelectElement).options].map(
      (o) => [o.value, o.textContent?.trim()],
    );
    expect(options).toContainEqual(['startup', 'Startup']);
    await choose('console-log.filter.origin', 'startup');
    expect(rows().map((r) => r.textContent)).toEqual([expect.stringContaining('SET search_path = app')]);
    expect(rows()[0]?.textContent).toContain('Startup');
  });

  // WP 5.18 (MCP-6): an agent's statement over the MCP bridge names the agent, as text, and has its own filter.
  it('labels an agent’s statements "MCP · <agent>" and filters by them', async () => {
    await openPanel();
    await emit({ sql: 'SELECT agent', origin: 'mcp', agent: 'claude-code' });
    await emit({ sql: 'SELECT unnamed', origin: 'mcp', agent: null });
    await emit({ sql: 'SELECT editor', origin: 'editor' });
    await emit({ sql: 'SELECT tag', origin: 'mcp', agent: '<b>x</b>' });
    const options = [...((await waitFor('console-log.filter.origin')) as HTMLSelectElement).options].map(
      (o) => [o.value, o.textContent?.trim()],
    );
    expect(options).toContainEqual(['mcp', 'MCP']);
    await choose('console-log.filter.origin', 'mcp');
    // The label beside the origin's dot is text only: no element is made from an agent's name.
    const pills = [...document.querySelectorAll('[data-testid="console-log.entry.origin"]')].map((el) => [
      el.textContent?.trim(),
      el.lastElementChild?.children.length,
    ]);
    expect(document.querySelector('[data-testid="console-log.list"] b')).toBeNull();
    expect(pills).toEqual([
      ['MCP · claude-code', 0],
      ['MCP', 0],
      ['MCP · <b>x</b>', 0],
    ]);
  });

  // WP 3.6, CONS-2: "No statements yet" contradicted "No statements match these filters".
  it('says no matches, not "yet", when the filters hide every statement', async () => {
    await openPanel();
    await emit({ sql: 'SELECT editor', origin: 'editor' });
    await choose('console-log.filter.origin', 'grid');
    const empty = await waitFor('console-log.empty');
    expect(empty.textContent).toContain('No matches');
    expect(empty.textContent).not.toContain('yet');
    (await waitFor('shared.emptyState.clearFilters')).click();
    await settle();
    expect(byTestId('console-log.empty')).toBeNull();
    expect((byTestId('console-log.filter.origin') as HTMLSelectElement).value).toBe('');
  });

  it('copies the SQL of an entry', async () => {
    await openPanel();
    await emit({ sql: 'SELECT copy_me' });
    const write = vi
      .spyOn(app!.shell.featureContext.platform.clipboard, 'writeText')
      .mockResolvedValue(undefined);
    (await waitFor('console-log.entry.copy')).click();
    await settle();
    expect(write).toHaveBeenCalledWith('SELECT copy_me');
  });

  it('clears the view', async () => {
    await openPanel();
    await emit({ sql: 'SELECT 1' });
    (await waitFor('console-log.clear')).click();
    await settle();
    expect(rows()).toHaveLength(0);
    expect(byTestId('console-log.empty')).not.toBeNull();
    await emit({ sql: 'SELECT 2' });
    expect(rows()).toHaveLength(1);
  });

  it('renders a 5,000-entry log virtualized', async () => {
    await openPanel();
    for (let n = 0; n < MAX_ENTRIES + 10; n++)
      app!.mock.state.console({ ...entry(n, { connectionId: LOCAL }), sql: `SELECT ${n}` });
    await settle();
    expect(byTestId('console-log.count')?.textContent).toContain('5,000');
    expect(rows().length).toBeGreaterThan(0);
    expect(rows().length).toBeLessThan(200);
  });
});

// WP 3.6, CONS-15: rows had a fixed 24 px height whatever the density and UI font size. The console log is a panel
// list like the explorer's tree, not the data grid or an editor (which keep their own sizes, UI design pass §1), so
// its rows follow the UI font: 30 px at the default 14 px since contracts 2.53.0.
describe('console row height', () => {
  it('follows density and the UI font size', async () => {
    await openPanel();
    await emit({ sql: 'SELECT 1' });
    const fontSize = defaultSettings()['appearance.uiFontSize'];
    expect(rows()[0]?.style.height).toBe(`${sidebarRowHeight('compact', fontSize)}px`);
    await app!.shell.core.client.settings.set({ key: 'appearance.density', value: 'comfortable' });
    await app!.shell.core.client.settings.set({ key: 'appearance.uiFontSize', value: 16 });
    await settle();
    expect(rows()[0]?.style.height).toBe('39px'); // 32 px comfortable × 16 / 13 (design-language D2 row heights)
  });
});
