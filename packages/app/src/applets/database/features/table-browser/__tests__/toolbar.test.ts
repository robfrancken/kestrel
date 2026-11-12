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

// D4 and UI-4b (board NebTable): the table's page header names it and says, in words, how many rows it has and what
// isn't saved yet. It has no main button until there are pending edits; then "Review N changes" is the only one,
// with "Undo changes" beside it. The toolbar under it keeps only the row and view buttons.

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
    await eventually(() => expect(text('tableBrowser.header.rows')).toMatch(/rows in local\.sqlite\.$/));
    expect(primaries(header)).toEqual([]);
    expect(byTestId('tableBrowser.toolbar.review')).toBeNull();
    const toolbar = await waitFor('tableBrowser.toolbar');
    expect(primaries(toolbar)).toEqual([]);
    expect(toolbar.className).toContain('min-h-11');

    c.editing.onEdit({ row: 0, column: 'name', value: 'Renamed' });
    await settle();
    expect(text('tableBrowser.toolbar.pending')).toBe("1 change isn't saved yet.");
    expect(byTestId('tableBrowser.header.status')?.getAttribute('data-tone')).toBe('warning');
    expect(primaries(byTestId('tableBrowser.header'))).toEqual(['tableBrowser.toolbar.review']);
    expect(text('tableBrowser.toolbar.review')).toContain('Review 1 change');
    expect(byTestId('tableBrowser.toolbar.discard')?.getAttribute('data-variant')).toBe('secondary');
    expect(primaries(byTestId('tableBrowser.toolbar'))).toEqual([]);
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
