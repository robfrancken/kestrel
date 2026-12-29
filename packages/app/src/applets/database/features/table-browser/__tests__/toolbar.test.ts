import { afterEach, describe, expect, it } from 'vitest';

import { primaryButtons } from '#app/shared/components/__tests__/buttons';
import {
  byTestId,
  eventually,
  mountTable,
  openTable,
  settle,
  sqliteRef,
  text,
  waitFor,
  type TestApp,
} from './helpers';
import { inert, off, reasonOf } from '#app/shell/__tests__/tooltip';

// D4, UI-4b and UI-21 (board NebTable): the table's page header names it, with chips for its connection and its rows
// and the environment badge, and has no main button. Pending edits show in the floating pill instead: "N unsaved
// changes · Undo · Review". The Data / Structure switch and the toolbar share the row under the header.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const primaries = (element: HTMLElement | null): (string | null)[] =>
  primaryButtons(element).map((b) => b.getAttribute('data-testid'));

describe('table header and toolbar', () => {
  it('names the table and its rows in words, with one main button once there are changes', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    await c.source.value?.ensureRange(0, 10);
    const header = await waitFor('tableBrowser.header');
    expect(text('tableBrowser.header.title')).toBe('countries');
    await eventually(() => expect(text('tableBrowser.header.rows')).toMatch(/^(About )?[\d,]+ rows$/));
    expect(text('tableBrowser.header.connection')).toBe('local.sqlite');
    // The title bar and the status bar show the environment; the header doesn't again (calm-UI pass).
    expect(header.querySelector('[data-testid^="shared.environmentBadge."]')).toBeNull();
    expect(primaries(header)).toEqual([]);
    expect(byTestId('tableBrowser.changes')).toBeNull();
    const toolbar = await waitFor('tableBrowser.toolbar');
    expect(primaries(toolbar)).toEqual([]);

    c.editing.onEdit({ row: 0, column: 'name', value: 'Renamed' });
    await settle();
    expect(text('tableBrowser.toolbar.pending')).toBe('1 unsaved change');
    expect(byTestId('tableBrowser.changes')?.getAttribute('role')).toBe('status');
    expect(text('tableBrowser.changes.undo')).toBe('Undo');
    expect(text('tableBrowser.changes.action')).toBe('Review');
    expect(primaries(byTestId('tableBrowser.header'))).toEqual([]);
    expect(primaries(byTestId('tableBrowser.toolbar'))).toEqual([]);
  });

  it("reports its unsaved changes as the tab's status, for the explorer's Open list", async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    await c.source.value?.ensureRange(0, 10);
    const tab = app.shell.workspace.tabs.find((t) => t.type === 'table');
    const status = () => (tab ? app?.shell.registry.tabTypes.get('table')?.status?.(tab) : undefined);
    expect(status()).toBeNull();
    c.editing.onEdit({ row: 0, column: 'name', value: 'Renamed' });
    await settle();
    expect(status()).toEqual({ modified: true, count: 1 });
  });

  it('says why Duplicate is disabled, and drops the reason once a row is selected', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    await c.source.value?.ensureRange(0, 10);
    await eventually(() => expect(c.notEditable.value).toBeNull());
    await settle();
    await waitFor('tableBrowser.toolbar.duplicate');
    // Off with a reason, the button itself stays focusable and announces it (CommonButton's disabledReason).
    expect(inert('tableBrowser.toolbar.duplicate')).toBe(true);
    expect(reasonOf('tableBrowser.toolbar.duplicate')).toBe('Select a row first');
    c.editing.onSelection({ ranges: [], active: { row: 0, column: 'name' } });
    await settle();
    expect(off('tableBrowser.toolbar.duplicate')).toBe(false);
    expect(reasonOf('tableBrowser.toolbar.duplicate')).toBeNull();
  });
});
