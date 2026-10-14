import { afterEach, describe, expect, it } from 'vitest';

import { eventually, mountTable, openTable, sqliteRef, type TestApp } from './helpers';

// Following a foreign key (WP 2.2 item 8, DATA-7, acceptance criterion 5). The ref and filter rules are unit
// tested in shared/foreign-keys/__tests__/related-ref.test.ts.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('follow-fk', () => {
  it('opens the referenced row in a new tab', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('customers'));
    await c.source.value?.ensureRange(0, 5);
    await eventually(() => expect(c.structure.value).not.toBeNull());
    const index = c.result.value?.columns.findIndex((col) => col.name === 'country_code') ?? -1;
    const code = c.source.value?.getRow(0)?.[index];
    await c.editing.onFollowFk({ row: 0, column: 'country_code' });
    await eventually(() => expect(app!.shell.workspace.activeTab?.title).toBe('countries'));
    const payload = app.shell.workspace.activeTab?.payload as { filters: { items: unknown[] } };
    expect(payload.filters.items).toEqual([
      expect.objectContaining({ column: 'code', operator: 'eq', value: code }),
    ]);
    expect(app.shell.workspace.tabs.filter((t) => t.type === 'table')).toHaveLength(2);
  });
});
