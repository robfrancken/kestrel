import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONNECTION_IDS, openConnection } from '#app/shell/__tests__/harness';
import { completionsFor } from '../composables/completions';
import { useRunsStore } from '../stores/runs';
import { useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore } from '../stores/tabs';
import {
  byTestId,
  editorView,
  mountCode,
  openScratchpad,
  settle,
  showCode,
  until,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// Run-code C4 task 4: the PHP editor (run-code design §6 "Editor"): the scratchpad's text, completions, the failing
// line after an exception, and ⌘↵ / ⌘. scoped to the code applet (Review Focus 1).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

// Mod is Ctrl in happy-dom (its user agent isn't a Mac).
function press(key: string, target: EventTarget = document): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true }));
}

describe('completions', () => {
  it('offers PHP keywords and built-in functions', () => {
    const labels = completionsFor('arr', []).map((c) => c.label);
    expect(labels).toContain('array_map');
    expect(labels).toContain('array');
    expect(completionsFor('fore', []).map((c) => c.label)).toContain('foreach');
  });

  it("offers the Project's classes by their short name, with the namespace as detail", () => {
    const found = completionsFor('Us', ['App\\Models\\User', 'App\\Models\\Order']);
    expect(found).toContainEqual(expect.objectContaining({ label: 'User', detail: 'App\\Models\\User' }));
    expect(found.map((c) => c.label)).not.toContain('Order');
  });
});

describe('the PHP editor', () => {
  it("shows the scratchpad's text and saves what is typed", async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    const view = await editorView();
    expect(view.state.doc.toString()).toBe('User::latest()->first();');
    view.dispatch({ changes: { from: 0, insert: '// hi\n' } });
    const tab = useWorkbenchTabsStore().active;
    expect(useScratchpadsStore().text(tab?.ref ?? { source: 'personal', scratchpadId: '' })).toBe(
      '// hi\nUser::latest()->first();',
    );
  });

  it('marks the line an exception came from, until the next edit', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    const view = await editorView();
    view.dispatch({
      changes: {
        from: 0,
        to: view.state.doc.length,
        insert: "$a = 1;\nthrow new \\RuntimeException('boom');",
      },
    });
    await app.shell.commands.execute('code.run');
    const marked = await waitFor('code.editor.errorLine');
    expect(marked.textContent).toContain('RuntimeException');
    view.dispatch({ changes: { from: 0, insert: ' ' } });
    await settle();
    expect(byTestId('code.editor.errorLine')).toBeNull();
  });

  it('runs with ⌘↵ and cancels with ⌘. in the code applet, also from inside the editor', async () => {
    app = await mountCode();
    const sent = watchParams(app, 'code.run');
    await openScratchpad(app, 'scratch');
    const view = await editorView();
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'sleep(60);' } });
    view.focus();
    press('Enter', view.contentDOM);
    await until(() => sent.length === 1);
    expect(view.state.doc.toString()).toBe('sleep(60);');
    const runs = useRunsStore();
    const tabId = useWorkbenchTabsStore().activeId ?? '';
    await until(() => runs.current(tabId) !== null);
    press('.', view.contentDOM);
    await until(() => runs.current(tabId)?.finished?.outcome === 'cancelled');
  });

  it('leaves ⌘↵ to the database applet there', async () => {
    app = await mountCode();
    const code = watchParams(app, 'code.run');
    const sql = watchParams(app, 'query.run');
    await showCode(app);
    await app.shell.commands.execute('app.switchApplet', { appletId: 'database' });
    await openConnection(app, CONNECTION_IDS.localSqlite);
    await app.shell.commands.execute('query.newTab', { sql: 'select 1' });
    await settle(50);
    expect(app.shell.commands.enabled('code.run')).toBe(false);
    press('Enter');
    await until(() => sql.length === 1);
    expect(code).toEqual([]);
    expect(app.shell.workspace.activeApplet).toBe('database');
  });
});
