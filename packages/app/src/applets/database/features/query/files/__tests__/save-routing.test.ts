import { MOCK_SQL_FILE_PATHS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import {
  controller,
  editorText,
  mountQuery,
  newTab,
  settle,
  until,
  waitFor,
} from '#app/applets/database/features/query/__tests__/helpers';
import { findResultEditing } from '#app/applets/database/features/query/editing/use-result-editing';
import type { QueryTabPayload } from '#app/applets/database/features/query/composables/tab-controller';

// Database 1.x §6.1, review focus 13: ⌘S does the right thing in every state, ⇧⌘S saves as a file, and Vim's :w
// saves a file tab's file. happy-dom isn't a Mac, so Mod is Ctrl.

const [, ORDERS = ''] = MOCK_SQL_FILE_PATHS;

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const press = (key: string, init: KeyboardEventInit = {}): void => {
  document.dispatchEvent(
    new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true, ...init }),
  );
};

const open = async (a: TestApp, path: string) =>
  controller((await a.shell.commands.execute('query.openFile', { path })) as string);
const payloadOf = (a: TestApp, tabId: string) =>
  a.shell.workspace.tabs.find((t) => t.id === tabId)?.payload as QueryTabPayload;
const disk = async (a: TestApp, path: string) => (await a.shell.core.client.sqlFiles.read({ path })).text;

describe('⌘S', () => {
  it('writes a file tab’s file, keeping its line endings', async () => {
    app = await mountQuery({ scenario: 'files' });
    const tab = await open(app, ORDERS);
    tab.setText('SELECT 1;\nSELECT 2;\n');
    expect(tab.file.modified.value).toBe(true);
    press('s');
    await until(() => !tab.file.modified.value);
    const read = await app.shell.core.client.sqlFiles.read({ path: ORDERS });
    expect(read).toMatchObject({ text: 'SELECT 1;\nSELECT 2;\n', eol: 'crlf' });
  });

  it('reviews pending result edits first on a file tab', async () => {
    app = await mountQuery({ scenario: 'files' });
    const client = app.shell.core.client;
    await client.sqlFiles.write({
      path: '/mock/countries.sql',
      text: 'SELECT * FROM countries',
      encoding: 'utf8',
      eol: 'lf',
      expect: 'new',
    });
    const tab = await open(app, '/mock/countries.sql');
    await app.shell.commands.execute('query.runAll', { tabId: tab.id });
    await until(() => tab.run.value?.finished === true);
    const resultId = tab.run.value?.results[0]?.info.resultId ?? '';
    await until(() => findResultEditing(resultId) !== undefined);
    const editing = findResultEditing(resultId)!;
    await editing.source.value.ensureRange(0, 5);
    editing.onEdit({ row: 0, column: 'name', value: 'Edited' });
    tab.setText('SELECT * FROM countries -- edited');
    await settle();
    const run = vi.spyOn(app.shell.commands, 'run');
    press('s');
    await waitFor('edits.review');
    expect(run).toHaveBeenCalledWith('query.commitEdits', undefined, 'keybinding');
    expect(run).not.toHaveBeenCalledWith('query.save', undefined, 'keybinding');
    expect(await disk(app, '/mock/countries.sql')).toBe('SELECT * FROM countries');
  });

  it('updates the saved query a tab came from', async () => {
    app = await mountQuery({ scenario: 'files' });
    const client = app.shell.core.client;
    const saved = await client.savedQueries.save({
      query: { name: 'Kept', sql: 'SELECT 1', folderId: null, connectionId: null, order: 0 },
    });
    const id = (await app.shell.commands.execute('query.openSaved', { savedQueryId: saved.id })) as string;
    const tab = await controller(id);
    tab.setText('SELECT 2');
    press('s');
    await settle(50);
    const { queries } = await client.savedQueries.list();
    expect(queries.find((q) => q.id === saved.id)?.sql).toBe('SELECT 2');
  });

  it('keeps saving an untitled tab as a saved query (amendment 1)', async () => {
    app = await mountQuery({ scenario: 'files' });
    const tab = await newTab(app, { sql: 'SELECT 3' });
    const prompt = vi.spyOn(app.shell.dialogs, 'prompt').mockResolvedValue('Untitled saved');
    press('s');
    await until(() => prompt.mock.calls.length === 1);
    await settle(50);
    expect(payloadOf(app, tab.id).savedQueryId).not.toBeNull();
    expect(payloadOf(app, tab.id).file).toBeUndefined();
  });
});

describe('⇧⌘S', () => {
  it('turns an untitled tab into a file tab, as UTF-8 with the platform’s line endings', async () => {
    app = await mountQuery({ scenario: 'files' });
    const tab = await newTab(app, { sql: 'SELECT 4;\n' });
    const prompt = vi.spyOn(app.shell.dialogs, 'prompt').mockResolvedValue('/mock/new/four.sql');
    press('S', { shiftKey: true });
    await until(() => payloadOf(app!, tab.id).file !== undefined);
    expect(prompt.mock.calls[0]?.[0].initial).toBe('Query 1.sql');
    expect(await app.shell.core.client.sqlFiles.read({ path: '/mock/new/four.sql' })).toMatchObject({
      text: 'SELECT 4;\n',
      encoding: 'utf8',
      eol: 'lf',
    });
    expect(app.shell.workspace.tabs.find((t) => t.id === tab.id)?.title).toBe('four.sql');
    expect(tab.file.modified.value).toBe(false);
  });

  it('asks before replacing a file the prompt names, and leaves the saved query alone', async () => {
    app = await mountQuery({ scenario: 'files' });
    const client = app.shell.core.client;
    const saved = await client.savedQueries.save({
      query: { name: 'Mine', sql: 'SELECT 5', folderId: null, connectionId: null, order: 0 },
    });
    const id = (await app.shell.commands.execute('query.openSaved', { savedQueryId: saved.id })) as string;
    const tab = await controller(id);
    tab.setText('SELECT 6');
    const confirm = vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValue(false);
    expect(await app.shell.commands.execute('query.saveFileAs', { tabId: id, path: ORDERS })).toBeNull();
    expect(confirm).toHaveBeenCalledOnce();
    expect(await disk(app, ORDERS)).toContain('FROM orders');
    confirm.mockResolvedValue(true);
    await app.shell.commands.execute('query.saveFileAs', { tabId: id, path: ORDERS });
    expect(await disk(app, ORDERS)).toBe('SELECT 6');
    expect(payloadOf(app, id)).toMatchObject({ savedQueryId: null, file: { path: ORDERS } });
    const { queries } = await client.savedQueries.list();
    expect(queries.find((q) => q.id === saved.id)?.sql).toBe('SELECT 5');
  });
});

describe('Vim', () => {
  it(':w writes a file tab’s file', async () => {
    app = await mountQuery({ scenario: 'files' });
    await app.shell.settings.set('editor.keyBindings', 'vim');
    const tab = await open(app, ORDERS);
    await until(
      () =>
        editorText().includes('SELECT * FROM orders') &&
        document.querySelector('[data-testid="sql-editor.vimStatus"]') !== null,
    );
    tab.setText('SELECT 7;\n');
    const content = document.querySelector<HTMLElement>('[data-testid="query.editor"] .cm-content')!;
    content.dispatchEvent(new KeyboardEvent('keydown', { key: ':', bubbles: true, cancelable: true }));
    const input = await until(
      () => document.querySelector('[data-testid="query.editor"] .cm-vim-panel input') !== null,
    ).then(() =>
      document.querySelector<HTMLInputElement>('[data-testid="query.editor"] .cm-vim-panel input')!,
    );
    input.value = 'w';
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }),
    );
    await until(() => !tab.file.modified.value);
    expect(await disk(app, ORDERS)).toBe('SELECT 7;\n');
  });
});
