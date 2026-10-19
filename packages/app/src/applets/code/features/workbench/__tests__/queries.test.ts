import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONNECTION_IDS } from '#app/shell/__tests__/harness';
import { runLens } from '../composables/lens';
import { editorArgs } from '../composables/origins';
import { useRunsStore } from '../stores/runs';
import { useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore } from '../stores/tabs';
import {
  byTestId,
  click,
  editorView,
  mountCode,
  openScratchpad,
  PROJECT_IDS,
  settle,
  until,
  waitFor,
  watchMethod,
  watchToasts,
  type TestApp,
} from './helpers';

// Run-code C4 task 5: the Queries tab's "Open in {applet.database}", shown only when the run's environment links a
// database connection and the database applet's query.newTab is there. Code C8a task 2, Review Focus 5: the lens in
// the Queries tab (summary, badges, filters, sort, N+1 groups, origins) and the status line, re-badged when the slow
// threshold changes, and fed only by the shown run's own events.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

async function runAndShowQueries(name: string): Promise<void> {
  await openScratchpad(app as TestApp, name);
  // The mock runs the showcase (three queries) for this code.
  const tab = useWorkbenchTabsStore().active;
  if (tab) useScratchpadsStore().editCode(tab.ref, 'User::latest()->first();');
  await click('code.toolbar.run');
  const tabId = useWorkbenchTabsStore().activeId ?? '';
  await until(() => useRunsStore().current(tabId)?.finished != null);
  await click('code.output.tab.queries');
  await waitFor('code.queries.0.sql');
  await settle(20);
}

describe('Open in the database applet', () => {
  it("opens the query in a new tab on the environment's linked connection", async () => {
    app = await mountCode();
    const execute = vi.spyOn(app.shell.commands, 'execute');
    await runAndShowQueries('users');
    await click('code.queries.0.open');
    expect(execute).toHaveBeenCalledWith('query.newTab', {
      sql: 'select * from `users` order by `created_at` desc limit 1',
      connectionId: CONNECTION_IDS.localSqlite,
    });
    await until(() => app?.shell.workspace.activeApplet === 'database');
  });

  it('is hidden when the run had no environment', async () => {
    app = await mountCode();
    await runAndShowQueries('scratch');
    expect(byTestId('code.queries.0.open')).toBeNull();
  });

  it('is hidden without the database applet’s query tabs', async () => {
    app = await mountCode({ without: ['query'] });
    await runAndShowQueries('users');
    expect(byTestId('code.queries.0.open')).toBeNull();
  });
});

const N_PLUS_ONE = 'User::all()->each(fn ($u) => $u->posts->count());';
const REPORT = 'return Reports::activeUsers();';
const tabId = (): string => useWorkbenchTabsStore().activeId ?? '';

/** Runs `code` in the shown tab and opens its Queries tab. */
async function runCode(code: string): Promise<void> {
  const tab = useWorkbenchTabsStore().active;
  if (tab) useScratchpadsStore().editCode(tab.ref, code);
  const before = useRunsStore().current(tabId())?.runId;
  await click('code.toolbar.run');
  await until(() => {
    const record = useRunsStore().current(tabId());
    return record !== null && record.runId !== before && record.finished !== null;
  });
  await click('code.output.tab.queries');
  await waitFor('code.queries.summary');
}

describe('the query lens', () => {
  it('sums the N+1 run up, and folds its posts queries into one group that opens to its members', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    await runCode(N_PLUS_ONE);
    expect(byTestId('code.queries.summary')?.textContent).toBe(
      '4 queries · 2 duplicates (N+1 on posts) · 2 ms',
    );
    expect(byTestId('code.status.lens')?.textContent).toBe('4 queries · 2 duplicates (N+1 on posts) · 2 ms');
    expect(byTestId('code.queries.0.sql')).not.toBeNull();
    expect(byTestId('code.queries.1')).toBeNull();
    expect(byTestId('code.queries.group.0.label')?.textContent).toBe('posts · ×3 · 1.5 ms');
    expect(byTestId('code.queries.group.0.origin')?.textContent?.trim()).toBe('line 1');
    await click('code.queries.group.0.toggle');
    for (const index of [1, 2, 3]) expect(byTestId(`code.queries.${index}.badge.n1`)).not.toBeNull();
    expect(byTestId('code.queries.2.badge.duplicate')).toBeNull();
    expect(byTestId('code.queries.0.badge.n1')).toBeNull();
  });

  it('badges a slow query, filters by chip, and sorts slowest first', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    await runCode(REPORT);
    expect(byTestId('code.queries.summary')?.textContent).toBe('1 query · 1 slow · 250 ms');
    expect(byTestId('code.queries.0.badge.slow')).not.toBeNull();
    expect(byTestId('code.queries.0.bar')?.getAttribute('style')).toContain('width: 100%');
    await runCode(N_PLUS_ONE);
    await click('code.queries.filter.slow');
    expect(byTestId('code.queries.filteredOut')).not.toBeNull();
    await click('code.queries.filter.n1');
    expect(byTestId('code.queries.group.0')).not.toBeNull();
    expect(byTestId('code.queries.0')).toBeNull();
    await click('code.queries.filter.slow');
    await click('code.queries.filter.n1');
    const rows = (): (string | null)[] =>
      [...document.querySelectorAll('li[data-testid^="code.queries."]')].map((li) =>
        li.getAttribute('data-testid'),
      );
    expect(rows()).toEqual(['code.queries.0', 'code.queries.group.0']);
    await click('code.queries.sort');
    expect(rows()).toEqual(['code.queries.group.0', 'code.queries.0']);
  });

  it('re-badges an open run when the slow threshold changes, without running it again', async () => {
    app = await mountCode();
    const runsSent = watchMethod(app, 'code.run');
    await openScratchpad(app, 'users');
    await runCode(REPORT);
    expect(byTestId('code.queries.0.badge.slow')).not.toBeNull();
    await app.shell.settings.set('code.lens.slowQueryMs', 300);
    await until(() => byTestId('code.queries.0.badge.slow') === null);
    expect(byTestId('code.queries.summary')?.textContent).toBe('1 query · 250 ms');
    await app.shell.settings.set('code.lens.slowQueryMs', 250);
    await until(() => byTestId('code.queries.0.badge.slow') !== null);
    expect(runsSent).toHaveLength(1);
  });

  it("never lets an older run's events feed the shown run's lens", async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    const runs = useRunsStore();
    const meta = { scratchpad: 'personal:x', target: { kind: 'none' } as const };
    await runs.run(tabId(), { code: N_PLUS_ONE, level: 'write' }, meta);
    const older = runs.current(tabId());
    await runs.run(tabId(), { code: 'return 2;', level: 'write' }, meta);
    const newer = runs.current(tabId());
    await until(() => older?.finished != null && newer?.finished != null);
    expect(newer && runLens(newer, 100).counts.queries).toBe(0);
    expect(older && runLens(older, 100).counts.queries).toBe(4);
    await click('code.output.tab.queries');
    expect(await waitFor('code.queries.empty')).not.toBeNull();
    expect(byTestId('code.status.lens')).toBeNull();
  });

  it('offers the slow threshold in the code section of Settings', async () => {
    app = await mountCode();
    const section = app.shell.registry.settingsSections.find((candidate) => candidate.id === 'code');
    expect(section?.keys).toContain('code.lens.slowQueryMs');
  });
});

describe('the origin chip', () => {
  it('moves the editor to a scratchpad line', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    await runCode(`\n\n${N_PLUS_ONE}`);
    const view = await editorView();
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).not.toBe(3);
    await click('code.queries.0.origin');
    await until(() => view.state.doc.lineAt(view.state.selection.main.head).number === 3);
  });

  it("opens an app file through shell.openInEditor, relative to the run's Project", async () => {
    app = await mountCode();
    const execute = vi.spyOn(app.shell.commands, 'execute');
    await openScratchpad(app, 'users');
    await runCode(REPORT);
    expect(byTestId('code.queries.0.origin')?.textContent?.trim()).toBe('app/Support/Reports.php:14');
    await click('code.queries.0.origin');
    await until(() => execute.mock.calls.some(([id]) => id === 'shell.openInEditor'));
    expect(execute).toHaveBeenCalledWith('shell.openInEditor', {
      projectId: PROJECT_IDS.shop,
      payload: { path: 'app/Support/Reports.php', line: 14 },
    });
  });

  it('keeps an origin inside the run’s Project or folder', () => {
    const origin = (file: string) => ({ file, line: 7 });
    const env = { kind: 'environment', projectId: 'shop', environmentKey: 'local' } as const;
    const folder = { kind: 'folder', path: '/tmp/app/' } as const;
    // The core maps a Project's relative path onto its folder and refuses one that leaves it.
    expect(editorArgs(origin('app/A.php'), env)).toEqual({
      projectId: 'shop',
      payload: { path: 'app/A.php', line: 7 },
    });
    expect(editorArgs(origin('app/A.php'), folder)).toEqual({
      payload: { path: '/tmp/app/app/A.php', line: 7 },
    });
    expect(editorArgs(origin('../../etc/passwd'), folder)).toBeNull();
    expect(editorArgs(origin('app\\..\\..\\x.php'), folder)).toBeNull();
    expect(editorArgs(origin('app/A.php'), { kind: 'none' })).toBeNull();
  });

  it('never opens an absolute origin outside the picked folder: it is copied instead', () => {
    const origin = (file: string) => ({ file, line: 7 });
    const env = { kind: 'environment', projectId: 'shop', environmentKey: 'production' } as const;
    const folder = { kind: 'folder', path: '/tmp/app/' } as const;
    // Spec §3.2: an absolute origin is outside the run's root, and on a server or in Docker it's that machine's path.
    for (const file of [
      '/srv/app/A.php',
      '\\\\attacker\\share\\a.php',
      '//attacker/share/a.php',
      '\\\\?\\C:\\x.php',
      'C:\\Users\\x.php',
      '/net/attacker/a.php',
    ]) {
      expect(editorArgs(origin(file), env), file).toBeNull();
      expect(editorArgs(origin(file), { kind: 'none' }), file).toBeNull();
      expect(editorArgs(origin(file), folder), file).toBeNull();
    }
    // A local folder's own files open, unless a `..` segment climbs out of it.
    expect(editorArgs(origin('/tmp/app/app/A.php'), folder)).toEqual({
      payload: { path: '/tmp/app/app/A.php', line: 7 },
    });
    expect(editorArgs(origin('/tmp/app/../etc/passwd'), folder)).toBeNull();
    expect(editorArgs(origin('/tmp/application/A.php'), folder)).toBeNull();
  });

  it('copies path:line when nothing opens files', async () => {
    app = await mountCode({ without: ['handoffs'] });
    const toasts = watchToasts(app);
    const copy = vi.spyOn(app.shell.platform.clipboard, 'writeText').mockResolvedValue(undefined);
    await openScratchpad(app, 'users');
    await runCode(REPORT);
    await click('code.queries.0.origin');
    await until(() => copy.mock.calls.length === 1);
    expect(copy).toHaveBeenCalledWith('app/Support/Reports.php:14');
    expect(toasts).toEqual([{ kind: 'success', title: 'Copied app/Support/Reports.php:14' }]);
  });
});
