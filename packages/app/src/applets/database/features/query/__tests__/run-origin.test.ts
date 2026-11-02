import type { ConfirmationRequired, SafetyOrigin } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import type { QueryTab } from '../composables/tab-controller';
import { mountQuery, newTab, settle, until, watchRequests } from './helpers';

// WP 5.17 PR 7 (AI-8, plan review focus 4): text accepted from an AI suggestion runs with origin `ai`, whichever way
// it runs (Run, Run all, Explain with ANALYZE), after Format, and after its tab went off screen and came back (the
// coordinator's decision of 2026-11-02: the tab keeps the editor's marks while its editor is unmounted, and changed
// text comes back all marked). Typed text runs with origin `editor`.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

type Confirm = (request: ConfirmationRequired & { origin: SafetyOrigin }) => Promise<boolean>;

const AI_SQL = 'DELETE FROM orders WHERE id = 0;';

/** The tab's editor once it is mounted, and different from `previous` when given. */
async function editorOf(tab: QueryTab, previous: unknown = null) {
  await until(() => tab.editor.value !== null && tab.editor.value !== previous);
  return tab.editor.value!;
}

/** Shows `text` as a suggestion at `at` and accepts it with the widget's button. */
async function accept(tab: QueryTab, text: string, at = tab.text.value.length): Promise<void> {
  const editor = await editorOf(tab);
  const choice = editor.showSuggestion({ from: at, to: at, text, mode: 'insert' });
  const button = document.querySelector<HTMLButtonElement>('[data-testid="sql-editor.suggestion.accept"]');
  button?.click();
  expect(await choice).toBe('accept');
  await until(() => tab.text.value.includes(text));
}

const origins = (params: Record<string, unknown>[]): unknown[] => params.map((p) => p['origin']);

/** Brings a query tab back to the front, as clicking it does. */
function activate(a: TestApp, tab: QueryTab): void {
  const state = a.shell.featureContext.tabs.find((t) => t.id === tab.id);
  if (state) a.shell.featureContext.tabs.open(state, { replaceId: state.id });
}

describe('run origin (WP 5.17, AI-8)', () => {
  it('accepted text runs with origin ai through Run, and the confirmation says Written by AI', async () => {
    app = await mountQuery();
    const confirm = vi.fn<Confirm>(() => Promise.resolve(false));
    app.shell.services.register('executionConfirm', { confirm });
    const tab = await newTab(app, {});
    await accept(tab, AI_SQL, 0);
    const runs = watchRequests(app, 'query.run');
    tab.setCursor({ offset: 3, selection: null });
    await app.shell.commands.execute('query.run', { tabId: tab.id });
    await until(() => confirm.mock.calls.length > 0);
    expect(origins(runs.params)).toEqual(['ai']);
    expect(confirm.mock.calls[0]?.[0].origin).toBe('ai');
  });

  it('Run all over typed and accepted text goes with origin ai', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT 1 AS a;\n' });
    await accept(tab, 'SELECT 2 AS b;');
    const runs = watchRequests(app, 'query.run');
    await app.shell.commands.execute('query.runAll', { tabId: tab.id });
    await until(() => tab.run.value?.finished === true);
    expect(origins(runs.params)).toEqual(['ai']);
  });

  it('Explain with ANALYZE of accepted text goes with origin ai', async () => {
    app = await mountQuery();
    const tab = await newTab(app, {});
    await accept(tab, 'SELECT * FROM orders', 0);
    const plans = watchRequests(app, 'explain.plan');
    tab.setCursor({ offset: 3, selection: null });
    await app.shell.commands.execute('query.explainVisual', { tabId: tab.id, analyze: true });
    await until(() => plans.params.length > 0);
    expect(origins(plans.params)).toEqual(['ai']);
  });

  it('Accept, then Format, then Run goes with origin ai', async () => {
    app = await mountQuery();
    const tab = await newTab(app, {});
    await accept(tab, 'select   *   from orders;', 0);
    await app.shell.commands.execute('query.format', { tabId: tab.id });
    await until(() => !tab.text.value.includes('   '));
    const runs = watchRequests(app, 'query.run');
    tab.setCursor({ offset: 3, selection: null });
    await app.shell.commands.execute('query.run', { tabId: tab.id });
    await until(() => tab.run.value?.finished === true);
    expect(origins(runs.params)).toEqual(['ai']);
  });

  it('typed text goes with origin editor', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT 1 AS a;' });
    await editorOf(tab);
    const runs = watchRequests(app, 'query.run');
    await app.shell.commands.execute('query.runAll', { tabId: tab.id });
    await until(() => tab.run.value?.finished === true);
    expect(origins(runs.params)).toEqual(['editor']);
  });

  it('accepted text still runs with origin ai after its tab went off screen and came back', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT 1 AS a;\n' });
    await accept(tab, 'SELECT 2 AS b;');
    const first = tab.editor.value;
    const other = await newTab(app, {});
    await editorOf(other);
    await until(() => tab.editor.value === null);
    activate(app, tab);
    await editorOf(tab, first);
    const runs = watchRequests(app, 'query.run');
    await app.shell.commands.execute('query.runAll', { tabId: tab.id });
    await until(() => tab.run.value?.finished === true);
    expect(origins(runs.params)).toEqual(['ai']);
    // Only the accepted statement is AI text: the typed one alone runs as the user's.
    tab.setCursor({ offset: 3, selection: null });
    await settle(0);
    await app.shell.commands.execute('query.run', { tabId: tab.id });
    await until(() => runs.params.length === 2 && tab.run.value?.finished === true);
    expect(origins(runs.params)).toEqual(['ai', 'editor']);
  });

  it('text that changed while its tab was off screen runs with origin ai: it asks more, never less', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT 1 AS a;\n' });
    await accept(tab, 'SELECT 2 AS b;');
    const first = tab.editor.value;
    const other = await newTab(app, {});
    await editorOf(other);
    await until(() => tab.editor.value === null);
    tab.setText('SELECT 3 AS c;\nSELECT 1 AS a;\nSELECT 2 AS b;');
    activate(app, tab);
    await editorOf(tab, first);
    const runs = watchRequests(app, 'query.run');
    tab.setCursor({ offset: 3, selection: null });
    await app.shell.commands.execute('query.run', { tabId: tab.id });
    await until(() => tab.run.value?.finished === true);
    expect(origins(runs.params)).toEqual(['ai']);
  });

  it('a run of a tab whose editor is off screen uses the kept marks', async () => {
    app = await mountQuery();
    const tab = await newTab(app, {});
    await accept(tab, 'SELECT 2 AS b;', 0);
    const other = await newTab(app, {});
    await editorOf(other);
    await until(() => tab.editor.value === null);
    const runs = watchRequests(app, 'query.run');
    await app.shell.commands.execute('query.runAll', { tabId: tab.id });
    await until(() => runs.params.length > 0);
    expect(origins(runs.params)).toEqual(['ai']);
  });
});
