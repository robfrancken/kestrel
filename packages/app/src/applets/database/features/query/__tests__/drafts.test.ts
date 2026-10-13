import { afterEach, describe, expect, it } from 'vitest';

import type { TestApp } from '../../../../../shell/__tests__/harness';
import { RETRY_DELAY_MS, SAVE_DELAY_MS } from '../composables/drafts';
import {
  CONNECTION_IDS,
  controller,
  editorText,
  memoryStorage,
  mountQuery,
  newTab,
  openAccepting,
  settle,
  until,
  waitFor,
} from './helpers';

// WP 2.3 item 1 and acceptance criterion 5: drafts save within 1 s and survive a reload and a core restart, with the
// cursor and selection restored.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const SQL = 'SELECT id, name\nFROM customers\nWHERE id > 10;';

// Unmounting closes the mock core at once, so a layout save still waiting out its debounce would be lost: wait for the
// core to hold the tab before "reloading".
const untilLayoutSaved = (target: TestApp, tabId: string): Promise<void> =>
  until(() => [...target.mock.state.workspaces.values()].some((w) => JSON.stringify(w).includes(tabId)));

describe('drafts', () => {
  it('saves the text, cursor and selection through drafts.save within 1 s of the last change', async () => {
    app = await mountQuery();
    const tab = await newTab(app);
    // The save fires SAVE_DELAY_MS after the last change; retries come RETRY_DELAY_MS apart. (Wall-clock timing is
    // left out: on a loaded machine timers run late.)
    expect(SAVE_DELAY_MS + RETRY_DELAY_MS).toBeLessThan(1000);
    tab.setText(SQL);
    tab.setCursor({ offset: 15, selection: { from: 7, to: 15 } });
    const drafts = app.mock.state.drafts;
    await until(() => drafts.get(tab.id)?.content === SQL);
    expect(drafts.get(tab.id)).toMatchObject({ tabId: tab.id, cursor: 15, selection: { from: 7, to: 15 } });
  });

  it('restores text, cursor and selection after a reload', async () => {
    const storage = memoryStorage();
    app = await mountQuery({ storage });
    const tab = await newTab(app);
    await waitFor('query.editor');
    tab.setText(SQL);
    tab.setCursor({ offset: 7, selection: { from: 7, to: 15 } });
    await until(() => app?.mock.state.drafts.get(tab.id)?.selection?.to === 15, 1000);
    await untilLayoutSaved(app, tab.id);
    app.unmount();
    await settle(50);

    app = await mountQuery({ storage, open: false });
    await openAccepting(app, CONNECTION_IDS.localSqlite);
    const restored = await controller(tab.id);
    expect(restored.text.value).toBe(SQL);
    await waitFor('query.editor');
    await until(() => editorText() === SQL);
    // The editor reports the restored selection back (it starts at the document start).
    await until(() => restored.selection.value?.from === 7 && restored.selection.value.to === 15);
    expect(restored.cursor.value).toBe(7);
  });

  it('keeps a draft through a core restart and saves it once the core is back', async () => {
    const storage = memoryStorage();
    app = await mountQuery({ storage });
    const tab = await newTab(app);
    await settle(20);
    app.setCoreDown(true);
    app.transport().close();
    tab.setText(SQL);
    tab.setCursor({ offset: 3, selection: null });
    await settle(300);
    expect(tab.text.value).toBe(SQL);
    app.setCoreDown(false);
    await until(() => app?.mock.state.drafts.get(tab.id)?.content === SQL, 3000);
    await untilLayoutSaved(app, tab.id);

    app.unmount();
    app = await mountQuery({ storage, open: false });
    await openAccepting(app, CONNECTION_IDS.localSqlite);
    const restored = await controller(tab.id);
    expect(restored.text.value).toBe(SQL);
    await waitFor('query.editor');
    await until(() => restored.cursor.value === 3);
  });

  it('keeps the text of a closed tab for reopen', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT 42;' });
    await app.shell.tabs.close(tab.id);
    expect(app.mock.state.drafts.has(tab.id)).toBe(false);
    const reopened = app.shell.tabs.reopenClosed();
    expect(reopened).toBe(tab.id);
    const again = await controller(tab.id);
    expect(again.text.value).toBe('SELECT 42;');
  });
});
