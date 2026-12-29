import { afterEach, describe, expect, it } from 'vitest';

import { byTestId, type TestApp } from '#app/shell/__tests__/harness';
import {
  CONNECTION_IDS,
  editorText,
  mountQuery,
  newTab,
  openQueryMenu,
  settle,
  until,
  waitFor,
} from './helpers';

// WP 2.3 items 1–2: the query tab, its title and split, and the toolbar.

const text = (id: string): string => byTestId(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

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

  // WP 5.22: "Query N" is the app's own text, so it follows the interface language; a name the user gave doesn't.
  it('an untitled tab is titled in the interface language, a renamed one keeps its name', async () => {
    app = await mountQuery();
    const first = await newTab(app);
    const second = await newTab(app);
    await app.shell.commands.execute('query.renameTab', { tabId: second.id, title: 'Monthly orders' });
    app.shell.i18n.global.setLocaleMessage('de', {
      query: { tab: { title: 'Abfrage {n}' } },
    } as unknown as Record<string, string>);
    app.shell.i18n.global.locale.value = 'de';
    const title = (id: string): string | undefined => {
      const tab = app?.shell.tabs.find((t) => t.id === id);
      return tab ? app?.shell.registry.tabTypes.get('query')?.title(tab) : undefined;
    };
    expect(title(first.id)).toBe('Abfrage 1');
    expect(title(second.id)).toBe('Monthly orders');
    // The strip marks a name translate="no"; the app's own "Query N" isn't one.
    const isName = (id: string): boolean | undefined => {
      const tab = app?.shell.tabs.find((t) => t.id === id);
      return tab ? app?.shell.registry.tabTypes.get('query')?.titleIsName?.(tab) : undefined;
    };
    expect(isName(first.id)).toBe(false);
    expect(isName(second.id)).toBe(true);
    // Numbering carries on across the switch: the renamed tab no longer holds a number.
    const third = await newTab(app);
    expect(title(third.id)).toBe('Abfrage 2');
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

  it('shows the header with Run, its menu, the toolbar with the selectors, and Cancel only while running', async () => {
    app = await mountQuery();
    await newTab(app);
    for (const id of ['run', 'database', 'safeMode'])
      expect(await waitFor(`query.toolbar.${id}`)).not.toBeNull();
    expect(text('query.header.title')).toMatch(/^Query \d+$/);
    expect(text('query.header.database')).toBe('local.sqlite');
    expect(byTestId('query.header.database')?.getAttribute('title')).toBe('Runs on local.sqlite.');
    // The environment shows in the title bar and the status bar, not again in the header (calm-UI pass).
    expect(byTestId('query.header')?.querySelector('[data-testid^="shared.environmentBadge."]')).toBeNull();
    const transaction = await waitFor('query.toolbar.transaction');
    await until(() => transaction.textContent?.includes('No transaction') ?? false);
    expect(byTestId('query.toolbar.cancel')).toBeNull();
    await openQueryMenu();
    for (const id of ['runAll', 'explain', 'format', 'save'])
      expect(await waitFor(`query.toolbar.${id}`)).not.toBeNull();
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
    expect(byTestId('query.toolbar.safeMode')?.textContent?.trim()).toBe('Read-only');
    expect(byTestId('query.toolbar.safeMode')?.getAttribute('title')).toBe(
      'It’s read-only: nothing here can change data.',
    );
    expect(byTestId('query.toolbar.safeMode')?.getAttribute('data-level')).toBe('readOnly');
  });
});
