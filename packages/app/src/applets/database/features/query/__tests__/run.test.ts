import type { ConfirmationRequired, SafetyOrigin } from '@suite/contracts';
import { formatSql } from '@suite/sql-tools';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { byTestId, whyNot, type TestApp } from '#app/shell/__tests__/harness';
import {
  CONNECTION_IDS,
  controller,
  editorText,
  mountQuery,
  newTab,
  openAccepting,
  settle,
  until,
  openQueryMenu,
  waitFor,
} from './helpers';

// WP 2.3 item 3 (SQL-3), acceptance criteria 1 and 4: run, run all, cancel, explain and format, with every run
// going through query.run and the gate's confirmation.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

type Confirm = (request: ConfirmationRequired & { origin: SafetyOrigin }) => Promise<boolean>;

function stubConfirm(a: TestApp, answer: boolean): ReturnType<typeof vi.fn<Confirm>> {
  const confirm = vi.fn<Confirm>(() => Promise.resolve(answer));
  a.shell.services.register('executionConfirm', { confirm });
  return confirm;
}

/** What the editor ran, as the core recorded it (statements without their delimiter). */
const historySql = (a: TestApp): string[] =>
  a.mock.state.history.filter((h) => h.origin === 'editor').map((h) => h.sql);

describe('run flow', () => {
  it('runs an editor run event through query.run on the tab session, with sql and sqlOffset', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT 1 AS a;\nSELECT nope FROM missing_table;' });
    await tab.runEvent({ mode: 'statement', sql: 'SELECT nope FROM missing_table;', sqlOffset: 15 });
    await until(() => tab.run.value?.finished === true);
    const run = tab.run.value;
    expect(run?.statements.map((s) => s.sql)).toEqual(['SELECT nope FROM missing_table']);
    // The error position is mapped through sqlOffset into the document.
    const error = run?.messages[0]?.error;
    expect(error?.position?.offset).toBe(15 + 'SELECT nope FROM '.length);
    const session = await app.shell.core.client.sessions.state({
      connectionId: CONNECTION_IDS.localSqlite,
      sessionKey: `tab:${tab.id}`,
    });
    expect(session.open).toBe(true);
  });

  it('registers the run commands with their default shortcuts', async () => {
    app = await mountQuery();
    const keymap = app.shell.keymap.value;
    expect(keymap.chordFor('query.run')).not.toBeNull();
    expect(keymap.chordFor('query.runAll')).not.toBeNull();
    expect(keymap.chordFor('query.cancel')).not.toBeNull();
    expect(keymap.chordFor('query.explainVisual')).not.toBeNull();
    expect(keymap.chordFor('query.format')).not.toBeNull();
  });

  it('query.run runs the statement at the cursor, or the selection', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT 1 AS a;\nSELECT 2 AS b;' });
    tab.setCursor({ offset: 18, selection: null });
    await app.shell.commands.execute('query.run', { tabId: tab.id });
    await until(() => tab.run.value?.finished === true);
    expect(tab.run.value?.statements.map((s) => s.sql.trim())).toEqual(['SELECT 2 AS b']);

    tab.setCursor({ offset: 7, selection: { from: 7, to: 13 } });
    await app.shell.commands.execute('query.run', { tabId: tab.id });
    await until(() => tab.run.value?.finished === true);
    expect(tab.run.value?.statements.map((s) => s.sql)).toEqual(['1 AS a']);
  });

  it('query.runAll runs the whole document, producing a message per statement', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT 1 AS a;\nSELECT 2 AS b;\nSELECT 3 AS c;' });
    await app.shell.commands.execute('query.runAll', { tabId: tab.id });
    await until(() => tab.run.value?.finished === true);
    expect(tab.run.value?.messages.map((m) => m.status)).toEqual(['ok', 'ok', 'ok']);
  });

  it('query.newTab with run: true runs the given SQL', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT 7 AS seven;', run: true });
    await until(() => tab.run.value?.finished === true);
    expect(historySql(app)).toContain('SELECT 7 AS seven');
  });

  it('query.explain runs with explain: true', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT 1 AS a;' });
    await app.shell.commands.execute('query.explain', { tabId: tab.id });
    await until(() => tab.run.value?.finished === true);
    expect(tab.run.value?.results[0]?.info.columns.map((c) => c.name)).toEqual(['QUERY PLAN']);
  });

  it('query.cancel cancels the running run', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: '-- mock:delay=5000\nSELECT 1 AS a;\nSELECT 2 AS b;' });
    // The palette says why Cancel run is off until something runs (the follow-up to UI clarity audit 2, item 33).
    expect(whyNot(app, 'query.cancel')).toBe('query.whyNot.notRunning');
    await app.shell.commands.execute('query.runAll', { tabId: tab.id });
    await until(() => tab.running.value && tab.run.value?.runId !== null);
    expect(app.shell.context.get('query.running')).toBe(true);
    expect(app.shell.commands.enabled('query.cancel')).toBe(true);
    expect(whyNot(app, 'query.cancel')).toBeNull();
    await app.shell.commands.execute('query.cancel', { tabId: tab.id });
    await until(() => tab.run.value?.finished === true);
    expect(tab.run.value?.status).toBe('cancelled');
    expect(tab.run.value?.messages.map((m) => m.status)).toEqual(['cancelled', 'skipped']);
    expect(tab.running.value).toBe(false);
    expect(app.shell.context.get('query.running')).toBe(false);
  });
});

describe('query.running', () => {
  it('follows a tab whose controller is created after the tab is on screen (a restored tab)', async () => {
    app = await mountQuery();
    // A restored tab: in the workspace before anything created its controller.
    const id = app.shell.tabs.open({
      type: 'query',
      title: 'Restored',
      connectionId: CONNECTION_IDS.localSqlite,
      pinned: false,
      payload: { split: 50, orientation: 'vertical', savedQueryId: null },
    });
    await waitFor('query.toolbar');
    const tab = await controller(id);
    tab.setText('-- mock:delay=5000\nSELECT 1 AS a;');
    await app.shell.commands.execute('query.runAll', { tabId: id });
    await until(() => tab.running.value);
    await until(() => app?.shell.context.get('query.running') === true);
    await app.shell.commands.execute('query.cancel', { tabId: id });
    await until(() => app?.shell.context.get('query.running') === false);
  });
});

describe('confirmation', () => {
  const WRITE = "UPDATE orders SET status = 'paid' WHERE id = 1";

  it('asks executionConfirm and runs with the token when confirmed', async () => {
    app = await mountQuery({ connectionId: CONNECTION_IDS.prodEu });
    const confirm = stubConfirm(app, true);
    const tab = await newTab(app, { sql: WRITE });
    await app.shell.commands.execute('query.runAll', { tabId: tab.id });
    await until(() => tab.run.value?.finished === true);
    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({ status: 'needsConfirmation', origin: 'editor' });
    expect(tab.run.value?.messages[0]?.status).toBe('ok');
    expect(historySql(app)).toContain(WRITE);
  });

  it('runs nothing when the confirmation is cancelled', async () => {
    app = await mountQuery({ connectionId: CONNECTION_IDS.prodEu });
    const confirm = stubConfirm(app, false);
    const tab = await newTab(app, { sql: WRITE });
    await app.shell.commands.execute('query.runAll', { tabId: tab.id });
    await settle(100);
    expect(confirm).toHaveBeenCalledOnce();
    expect(tab.run.value).toBeNull();
    expect(tab.running.value).toBe(false);
    expect(historySql(app)).not.toContain(WRITE);
  });

  it('explains a READ_ONLY_VIOLATION', async () => {
    app = await mountQuery({ open: false });
    const defaults = app.shell.settings.get('safety.defaultLevels');
    await app.shell.settings.set('safety.defaultLevels', { ...defaults, local: 'readOnly' });
    await openAccepting(app, CONNECTION_IDS.localSqlite);
    const tab = await newTab(app, { sql: 'DELETE FROM orders WHERE id = 1;' });
    const before = historySql(app);
    await app.shell.commands.execute('query.runAll', { tabId: tab.id });
    await until(() => tab.failure.value !== null);
    expect(tab.failure.value?.code).toBe('READ_ONLY_VIOLATION');
    const block = await waitFor('query.runError');
    expect(block.textContent).toContain('This connection is read-only');
    expect(historySql(app)).toEqual(before);
  });
});

describe('format', () => {
  it('formats the editor with formatSql in the connection dialect and the keyword-case setting', async () => {
    app = await mountQuery({ connectionId: CONNECTION_IDS.prodEu });
    await app.shell.settings.set('editor.formatKeywordCase', 'lower');
    const sql = 'SELECT id,name FROM customers WHERE id>10';
    const tab = await newTab(app, { sql });
    await waitFor('query.editor');
    await until(() => tab.editor.value !== null && editorText().includes('customers'));
    await app.shell.commands.execute('query.format', { tabId: tab.id });
    const expected = formatSql(sql, 'postgres', { keywordCase: 'lower', indent: '  ' });
    expect(expected).not.toBe(sql);
    await until(() => tab.text.value === expected);
    await until(() => editorText() === expected);
    await openQueryMenu();
    expect(byTestId('query.toolbar.format')).not.toBeNull();
  });
});
