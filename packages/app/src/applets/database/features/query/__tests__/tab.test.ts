import { afterEach, describe, expect, it } from 'vitest';

import { byTestId, type TestApp } from '../../../../../shell/__tests__/harness';
import { CONNECTION_IDS, editorText, mountQuery, newTab, settle, until, waitFor } from './helpers';

// WP 2.3 items 1–2: the query tab, its title and split, and the toolbar.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('query tab', () => {
  it('opens "Query N" tabs with query.newTab, showing the given SQL in the editor', async () => {
    app = await mountQuery();
    const first = await newTab(app, { sql: 'SELECT 1;' });
    expect(app.shell.tabs.active()).toMatchObject({ id: first.id, type: 'query', title: 'Query 1' });
    await waitFor('query.editor');
    await until(() => editorText().includes('SELECT 1;'));

    const second = await newTab(app);
    expect(app.shell.tabs.active()).toMatchObject({ id: second.id, title: 'Query 2' });
    expect(second.text.value).toBe('');
  });

  // WP 3.6, A11Y-5: the editor's text area has a localized accessible name.
  it('names the editor for screen readers', async () => {
    app = await mountQuery();
    await newTab(app, { sql: 'SELECT 1;' });
    await until(() => editorText().includes('SELECT 1;'));
    expect(
      document.querySelector('[data-testid="query.editor"] .cm-content')?.getAttribute('aria-label'),
    ).toBe('SQL editor');
  });

  it('opens on the connection it is given', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { connectionId: CONNECTION_IDS.localSqlite });
    expect(app.shell.tabs.active()?.connectionId).toBe(CONNECTION_IDS.localSqlite);
    expect(tab.connectionId).toBe(CONNECTION_IDS.localSqlite);
  });

  it('can be renamed', async () => {
    app = await mountQuery();
    const tab = await newTab(app);
    await app.shell.commands.execute('query.renameTab', { tabId: tab.id, title: 'Monthly orders' });
    expect(app.shell.tabs.active()?.title).toBe('Monthly orders');
  });

  it('keeps the editor/results split in the tab payload', async () => {
    app = await mountQuery();
    const tab = await newTab(app);
    expect(app.shell.tabs.active()?.payload).toMatchObject({ split: 50, orientation: 'vertical' });
    tab.setSplit(35);
    tab.setOrientation('horizontal');
    expect(app.shell.tabs.active()?.payload).toMatchObject({ split: 35, orientation: 'horizontal' });
    await waitFor('query.split');
    expect(byTestId('query.split')?.getAttribute('data-orientation')).toBe('horizontal');
  });

  it('shows the toolbar with run, run all, cancel, explain, format, save, the selectors and indicators', async () => {
    app = await mountQuery();
    await newTab(app);
    for (const id of ['run', 'runAll', 'cancel', 'explain', 'format', 'save', 'database', 'safeMode'])
      expect(await waitFor(`query.toolbar.${id}`)).not.toBeNull();
    const transaction = await waitFor('query.toolbar.transaction');
    await until(() => transaction.textContent?.includes('No transaction') ?? false);
    expect(byTestId('query.toolbar.cancel')?.hasAttribute('disabled')).toBe(true);
  });

  it('changes the session database through sessions.configure', async () => {
    app = await mountQuery({ connectionId: CONNECTION_IDS.prodEu });
    const tab = await newTab(app);
    const select = (await waitFor('query.toolbar.database')) as HTMLSelectElement;
    await until(() => select.options.length > 1);
    const other = [...select.options].map((o) => o.value).find((v) => v !== select.value) ?? '';
    select.value = other;
    select.dispatchEvent(new Event('change'));
    await until(() => tab.session.value?.database === other);
    const state = await app.shell.core.client.sessions.state({
      connectionId: CONNECTION_IDS.prodEu,
      sessionKey: `tab:${tab.id}`,
    });
    expect(state.database).toBe(other);
  });

  it('shows the safe-mode level, and a read-only banner when the level is readOnly', async () => {
    app = await mountQuery();
    await newTab(app);
    await waitFor('query.toolbar.safeMode');
    expect(byTestId('query.readOnlyBanner')).toBeNull();
    app.shell.context.set('safety.level', 'readOnly');
    await settle();
    expect(byTestId('query.readOnlyBanner')?.textContent).toContain(
      'Read-only connection: writes will be rejected',
    );
    expect(byTestId('query.toolbar.safeMode')?.textContent).toContain('Read-only');
  });
});
