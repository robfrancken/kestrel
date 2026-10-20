import { MOCK_SQL_FILE_PATHS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { byTestId, type TestApp } from '#app/shell/__tests__/harness';
import {
  controller,
  mountQuery,
  settle,
  until,
  waitFor,
} from '#app/applets/database/features/query/__tests__/helpers';
import type { QueryTabPayload } from '#app/applets/database/features/query/composables/tab-controller';

// Database 1.x §6.1: closing a modified file tab asks Save, Don't save or Cancel, before anything else; Cancel stops
// a bulk close; Reopen closed tab brings a "Don't save" text back, still modified.

const [MONTHLY = '', ORDERS = ''] = MOCK_SQL_FILE_PATHS;

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const open = async (a: TestApp, path: string) =>
  controller((await a.shell.commands.execute('query.openFile', { path })) as string);
const answer = async (choice: 'save' | 'discard' | 'cancel') =>
  (await waitFor(`query.file.saveChanges.${choice}`)).click();
const has = (a: TestApp, tabId: string) => a.shell.workspace.tabs.some((t) => t.id === tabId);

describe('closing a modified file tab', () => {
  it('closes a clean file tab without asking', async () => {
    app = await mountQuery({ scenario: 'files' });
    const tab = await open(app, ORDERS);
    expect(await app.shell.tabs.close(tab.id)).toBe(true);
    expect(byTestId('query.file.saveChanges')).toBeNull();
  });

  it('Cancel keeps the tab; Save writes the file and closes it', async () => {
    app = await mountQuery({ scenario: 'files' });
    const tab = await open(app, ORDERS);
    tab.setText('saved on close\n');
    const first = app.shell.tabs.close(tab.id);
    const dialog = await waitFor('query.file.saveChanges');
    expect(dialog.textContent).toContain('Save changes to orders.sql?');
    await answer('cancel');
    expect(await first).toBe(false);
    expect(has(app, tab.id)).toBe(true);
    const second = app.shell.tabs.close(tab.id);
    await answer('save');
    expect(await second).toBe(true);
    expect((await app.shell.core.client.sqlFiles.read({ path: ORDERS })).text).toBe('saved on close\n');
  });

  it('keeps the tab when Save meets a newer disk version', async () => {
    app = await mountQuery({ scenario: 'files' });
    const tab = await open(app, ORDERS);
    tab.setText('mine\n');
    await app.shell.core.client.sqlFiles.write({
      path: ORDERS,
      text: 'theirs\n',
      encoding: 'utf8',
      eol: 'lf',
      expect: 'any',
    });
    const closing = app.shell.tabs.close(tab.id);
    await answer('save');
    expect(await closing).toBe(false);
    expect(tab.file.banner.value).toBe('saveConflict');
  });

  it("Don't save closes it, and Reopen closed tab brings the text back, still modified", async () => {
    app = await mountQuery({ scenario: 'files' });
    const tab = await open(app, ORDERS);
    tab.setText('unsaved\n');
    const closing = app.shell.tabs.close(tab.id);
    await answer('discard');
    expect(await closing).toBe(true);
    expect((await app.shell.core.client.sqlFiles.read({ path: ORDERS })).text).not.toBe('unsaved\n');
    await app.shell.commands.execute('app.reopenClosedTab');
    await until(() => has(app!, tab.id));
    const reopened = await controller(tab.id);
    expect(reopened.text.value).toBe('unsaved\n');
    expect(reopened.file.modified.value).toBe(true);
    await settle();
    expect(
      (app.shell.workspace.tabs.find((t) => t.id === tab.id)?.payload as QueryTabPayload).file?.modified,
    ).toBe(true);
  });

  it('asks about the file before the open transaction', async () => {
    app = await mountQuery({ scenario: 'files' });
    const tab = await open(app, ORDERS);
    tab.setText('BEGIN;');
    await app.shell.commands.execute('query.runAll', { tabId: tab.id });
    await until(() => tab.run.value?.finished === true && tab.session.value?.transaction === 'active');
    const closing = app.shell.tabs.close(tab.id);
    await waitFor('query.file.saveChanges');
    expect(byTestId('query.closeTransaction')).toBeNull();
    await answer('discard');
    (await waitFor('query.closeTransaction.rollback')).click();
    expect(await closing).toBe(true);
  });

  it('Cancel stops Close all', async () => {
    app = await mountQuery({ scenario: 'files' });
    const a = await open(app, MONTHLY);
    const b = await open(app, ORDERS);
    a.setText('a\n');
    b.setText('b\n');
    const closing = app.shell.tabs.closeAll();
    await answer('cancel');
    await closing;
    expect(has(app, a.id)).toBe(true);
    expect(has(app, b.id)).toBe(true);
  });
});
