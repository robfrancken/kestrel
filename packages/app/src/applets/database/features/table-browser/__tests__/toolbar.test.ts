import { afterEach, describe, expect, it } from 'vitest';

import { byTestId, mountTable, openTable, settle, sqliteRef, waitFor, type TestApp } from './helpers';

// D4: the table toolbar has no primary action until there are pending edits; then Review & commit is the only one.
// The default variant is the only one whose classes include `bg-primary`.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const primaries = (toolbar: HTMLElement): (string | null)[] =>
  [...toolbar.querySelectorAll('button')]
    .filter((b) => b.classList.contains('bg-primary'))
    .map((b) => b.getAttribute('data-testid'));

describe('table toolbar', () => {
  it('has no default-variant button without pending edits and exactly one with them', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    await c.source.value?.ensureRange(0, 10);
    const toolbar = await waitFor('tableBrowser.toolbar');
    expect(primaries(toolbar)).toEqual([]);
    expect(toolbar.className).toContain('h-11');
    expect(toolbar.className).toContain('border-line');

    c.editing.onEdit({ row: 0, column: 'name', value: 'Renamed' });
    await settle();
    expect(primaries(byTestId('tableBrowser.toolbar') as HTMLElement)).toEqual([
      'tableBrowser.toolbar.review',
    ]);
    expect(byTestId('tableBrowser.toolbar.discard')?.getAttribute('data-variant')).toBe('outline');
  });
});
