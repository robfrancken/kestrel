import type { CodeLintFinding } from '@suite/contracts';
import { diagnosticCount, forEachDiagnostic } from '@codemirror/lint';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, shallowRef } from 'vue';

import { CONNECTION_IDS, openConnection, whyNot } from '#app/shell/__tests__/harness';
import { completionsFor } from '../composables/completions';
import { LINT_DEBOUNCE_MS, useLint } from '../composables/lint';
import { useRunsStore } from '../stores/runs';
import { useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore } from '../stores/tabs';
import {
  byTestId,
  click,
  editorView,
  mountCode,
  openMenu,
  openScratchpad,
  settle,
  showCode,
  until,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// Run-code C4 task 4: the PHP editor (run-code design §6 "Editor"): the scratchpad's text, completions, the failing
// line after an exception, and ⌘↵ / ⌘. scoped to the code applet (Review Focus 1). Code C8a task 3: the lens gutter of
// the latest run, and the lint's findings as diagnostics and in the toolbar.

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
    // scratch is in no Project, so it shows under No project (UI-19).
    app = await mountCode({ project: null });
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
    await until(() => runs.running(tabId));
    expect(whyNot(app, 'code.run')).toBe('code.whyNot.running');
    press('.', view.contentDOM);
    await until(() => runs.current(tabId)?.finished?.outcome === 'cancelled');
    await until(() => !runs.running(tabId));
    expect(whyNot(app, 'code.cancel')).toBe('code.whyNot.notRunning');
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

describe('the lens gutter', () => {
  it("marks the lines that ran queries, warns on an N+1 line, and drops a line's mark when it is edited", async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    const view = await editorView();
    view.dispatch({
      changes: {
        from: 0,
        to: view.state.doc.length,
        insert: 'User::all()->each(fn ($u) => $u->posts->count());\nreturn 1;',
      },
    });
    await app.shell.commands.execute('code.run');
    await until(() => useRunsStore().current(useWorkbenchTabsStore().activeId ?? '')?.finished != null);
    await settle();
    const marker = await waitFor('code.editor.lens.1');
    expect(marker.dataset['warn']).toBe('true');
    expect(marker.textContent).toBe('▲4');
    expect(marker.title.split('\n')).toHaveLength(4);
    expect(marker.title).toContain('select * from "posts"');
    expect(byTestId('code.editor.lens.2')).toBeNull();
    view.dispatch({ changes: { from: 0, insert: ' ' } });
    await settle();
    expect(byTestId('code.editor.lens.1')).toBeNull();
  });

  it('shows only the latest run: a run without queries clears the marks', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    const view = await editorView();
    view.dispatch({
      changes: {
        from: 0,
        to: view.state.doc.length,
        insert: 'User::all()->each(fn ($u) => $u->posts->count());',
      },
    });
    await app.shell.commands.execute('code.run');
    await waitFor('code.editor.lens.1');
    await until(() => !useRunsStore().running(useWorkbenchTabsStore().activeId ?? ''));
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'return 2;' } });
    await app.shell.commands.execute('code.run');
    await until(() => byTestId('code.editor.lens.1') === null);
  });
});

describe('the lint', () => {
  const finding = (line: number): CodeLintFinding => ({
    rule: 'truncate',
    severity: 'danger',
    line,
    column: 1,
    endLine: line,
    endColumn: 5,
  });

  it('asks 300 ms after the last edit, drops a reply for older text, and keeps its findings when a call fails', async () => {
    vi.useFakeTimers();
    try {
      const text = shallowRef('a');
      const asked: string[] = [];
      const replies: Array<(value: CodeLintFinding[] | Error) => void> = [];
      const lint = (code: string): Promise<CodeLintFinding[]> => {
        asked.push(code);
        return new Promise((resolve, reject) => {
          replies.push((value) => (value instanceof Error ? reject(value) : resolve(value)));
        });
      };
      const scope = effectScope();
      const { findings } = scope.run(() => useLint(() => text.value, lint)) ?? { findings: shallowRef([]) };
      await vi.advanceTimersByTimeAsync(LINT_DEBOUNCE_MS - 1);
      text.value = 'ab';
      await nextTick();
      await vi.advanceTimersByTimeAsync(LINT_DEBOUNCE_MS - 1);
      expect(asked).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(asked).toEqual(['ab']);
      // The text moves on before the reply: the reply is for older text, and is dropped.
      text.value = 'abc';
      await nextTick();
      replies[0]?.([finding(1)]);
      await vi.advanceTimersByTimeAsync(0);
      expect(findings.value).toEqual([]);
      await vi.advanceTimersByTimeAsync(LINT_DEBOUNCE_MS);
      replies[1]?.([finding(2)]);
      await vi.advanceTimersByTimeAsync(0);
      expect(findings.value).toEqual([finding(2)]);
      // A failed call clears nothing, and the next edit asks again.
      text.value = 'abcd';
      await nextTick();
      await vi.advanceTimersByTimeAsync(LINT_DEBOUNCE_MS);
      replies[2]?.(new Error('core gone'));
      await vi.advanceTimersByTimeAsync(0);
      expect(findings.value).toEqual([finding(2)]);
      text.value = 'abcde';
      await nextTick();
      await vi.advanceTimersByTimeAsync(LINT_DEBOUNCE_MS);
      expect(asked).toEqual(['ab', 'abc', 'abcd', 'abcde']);
      scope.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the findings as diagnostics in every environment, counts them in the toolbar and lists them', async () => {
    app = await mountCode();
    const asked = watchParams(app, 'code.lint');
    await openScratchpad(app, 'users');
    const view = await editorView();
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: 'return 1;\nUser::truncate();' },
    });
    await until(() => diagnosticCount(view.state) === 1);
    const found: { from: number; severity: string; message: string }[] = [];
    forEachDiagnostic(view.state, (d, from) =>
      found.push({ from, severity: d.severity, message: d.message }),
    );
    expect(found).toEqual([
      {
        from: view.state.doc.line(2).from,
        severity: 'error',
        message: 'Truncates a table: every row in it goes.',
      },
    ]);
    expect(asked.at(-1)).toEqual({ code: 'return 1;\nUser::truncate();' });
    const count = await waitFor('code.toolbar.lint');
    expect(count.textContent?.trim()).toBe('1');
    expect(count.getAttribute('aria-label')).toBe('1 lint finding');
    await openMenu('code.toolbar.lint');
    expect((await waitFor('code.toolbar.lint.0')).textContent).toContain('Line 2');
    await click('code.toolbar.lint.0');
    await until(() => view.state.doc.lineAt(view.state.selection.main.head).number === 2);
    // Fixed, the count goes.
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'return 1;' } });
    await until(() => byTestId('code.toolbar.lint') === null && diagnosticCount(view.state) === 0);
  });
});
