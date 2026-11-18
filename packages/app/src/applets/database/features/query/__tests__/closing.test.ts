import { MOCK_SQL_FILE_PATHS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CloseReason, ClosingAsk } from '#app/shell/types';
import { byTestId, type TestApp } from '#app/shell/__tests__/harness';
import { DEFAULT_PAYLOAD } from '../composables/tab-controller';
import { queryTabs } from '../stores/query-tabs';
import { CONNECTION_IDS, controller, mountQuery, newTab, settle, waitFor } from './helpers';

// Hunt 5 F11, F12: what a query tab asks before its window closes or the app quits. Quitting keeps the tab's text and
// file (hot exit, E11), so it asks nothing about them; closing the window loses them, so a modified file asks "Save
// changes to orders.sql?" and query text saved nowhere asks "Save changes to Query 1?".

const [, ORDERS = ''] = MOCK_SQL_FILE_PATHS;

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function closing(a: TestApp, tabId: string, reason: CloseReason): Promise<ClosingAsk | null> {
  const tab = a.shell.workspace.tabs.find((t) => t.id === tabId);
  if (!tab) throw new Error(`No tab ${tabId}`);
  return (await a.shell.registry.tabTypes.get('query')?.closing?.(tab, reason)) ?? null;
}

const answer = async (choice: 'save' | 'discard' | 'cancel') =>
  (await waitFor(`query.file.saveChanges.${choice}`)).click();

describe('quitting', () => {
  it('asks nothing about text or a modified file: they come back on the next start', async () => {
    app = await mountQuery({ scenario: 'files' });
    const untitled = await newTab(app);
    untitled.setText('SELECT 1');
    const file = controller((await app.shell.commands.execute('query.openFile', { path: ORDERS })) as string);
    (await file).setText('changed\n');
    await settle();
    expect(await closing(app, untitled.id, 'quit')).toBeNull();
    expect(await closing(app, (await file).id, 'quit')).toBeNull();
  });
});

describe('closing the window', () => {
  it('asks nothing about an empty query', async () => {
    app = await mountQuery();
    const tab = await newTab(app);
    expect(await closing(app, tab.id, 'window')).toBeNull();
  });

  it('asks "Save changes to Query 1?" about text saved nowhere: Cancel keeps it, Don’t save lets it go', async () => {
    app = await mountQuery();
    const tab = await newTab(app);
    tab.setText('SELECT 1');
    const ask = await closing(app, tab.id, 'window');
    expect(ask).not.toBeNull();
    const kept = ask!();
    const dialog = await waitFor('query.file.saveChanges');
    expect(dialog.textContent).toContain('Save changes to Query 1?');
    await answer('cancel');
    expect(await kept).toBe(false);
    const dropped = ask!();
    await answer('discard');
    expect(await dropped).toBe(true);
  });

  it('Save keeps the text as a saved query, and closing goes on', async () => {
    app = await mountQuery();
    const tab = await newTab(app);
    tab.setText('SELECT 42');
    const saved = (await closing(app, tab.id, 'window'))!();
    await answer('save');
    const name = (await waitFor('shell.dialog.input')) as HTMLInputElement;
    name.value = 'Answer';
    name.dispatchEvent(new Event('input'));
    (await waitFor('shell.dialog.confirm')).click();
    expect(await saved).toBe(true);
    const { queries } = await app.shell.core.client.savedQueries.list();
    expect(queries.find((q) => q.name === 'Answer')?.sql).toBe('SELECT 42');
  });

  it('keeps the window when Save fails, saying so: the user asked for the text to be kept', async () => {
    app = await mountQuery();
    const tab = await newTab(app);
    tab.setText('SELECT 43');
    const saved = (await closing(app, tab.id, 'window'))!();
    await answer('save');
    const name = (await waitFor('shell.dialog.input')) as HTMLInputElement;
    name.value = 'Lost';
    name.dispatchEvent(new Event('input'));
    // The core can't store it.
    vi.spyOn(app.mock.state.savedQueries, 'set').mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    (await waitFor('shell.dialog.confirm')).click();
    expect(await saved).toBe(false);
    expect(document.querySelector('[data-sonner-toast]')?.textContent).toContain('Couldn’t save the query');
  });

  it('asks about a saved query only once its text differs from what was saved', async () => {
    app = await mountQuery();
    const saved = await app.shell.core.client.savedQueries.save({
      query: {
        name: 'Totals',
        sql: 'SELECT 7',
        folderId: null,
        connectionId: CONNECTION_IDS.localSqlite,
        order: 0,
      },
    });
    const tab = await controller(
      (await app.shell.commands.execute('query.openSaved', { savedQueryId: saved.id })) as string,
    );
    expect(await closing(app, tab.id, 'window')).toBeNull();
    tab.setText('SELECT 8');
    expect(await closing(app, tab.id, 'window')).not.toBeNull();
  });

  it('asks about a modified file as closing its tab does', async () => {
    app = await mountQuery({ scenario: 'files' });
    const tab = await controller(
      (await app.shell.commands.execute('query.openFile', { path: ORDERS })) as string,
    );
    expect(await closing(app, tab.id, 'window')).toBeNull();
    tab.setText('changed\n');
    await settle();
    const ask = (await closing(app, tab.id, 'window'))!();
    expect((await waitFor('query.file.saveChanges')).textContent).toContain('Save changes to orders.sql?');
    await answer('discard');
    expect(await ask).toBe(true);
    expect(byTestId('query.file.saveChanges')).toBeNull();
  });

  it('reads the draft of a tab that hasn’t been on screen, and asks about it once it is', async () => {
    app = await mountQuery();
    const tabId = app.shell.tabs.open(
      {
        type: 'query',
        title: 'Query 9',
        connectionId: CONNECTION_IDS.localSqlite,
        pinned: false,
        payload: { ...DEFAULT_PAYLOAD, number: 9 },
      },
      { activate: false },
    );
    await app.shell.core.client.drafts.save({
      draft: { tabId, content: 'SELECT 9', cursor: 0, selection: null, updatedAt: new Date().toISOString() },
    });
    expect(queryTabs()?.peek(tabId)).toBeNull();
    const ask = await closing(app, tabId, 'window');
    expect(ask).not.toBeNull();
    app.shell.tabs.activate(tabId);
    const dropped = ask!();
    expect((await waitFor('query.file.saveChanges')).textContent).toContain('Save changes to Query 9?');
    await answer('discard');
    expect(await dropped).toBe(true);
  });
});
