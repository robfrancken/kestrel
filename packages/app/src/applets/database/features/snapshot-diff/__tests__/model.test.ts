import { CAPTURE_REDACTED, type RowsDiffTable } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { shownCell, tableView } from '../composables/model';

// The step diff as the view shows it (capture and snapshot design §14, WP 13.19b): each value as plain text (a value
// that looks like HTML stays its characters), NULL, [redacted] and a value cut at 1 KiB each marked as such, and a
// table's inserted and deleted rows under every column they have, its updated rows one changed column a line.

describe('a value in the diff view', () => {
  it('is its text, never markup, and says when it is NULL, hidden or cut', () => {
    expect(shownCell('<img src=x onerror=alert(1)>')).toMatchObject({
      text: '<img src=x onerror=alert(1)>',
      kind: 'value',
    });
    expect(shownCell(null)).toMatchObject({ text: 'NULL', kind: 'null' });
    expect(shownCell(CAPTURE_REDACTED)).toMatchObject({ text: CAPTURE_REDACTED, kind: 'redacted' });
    expect(shownCell({ $t: 'large', kind: 'text', size: 5000, preview: 'abc' })).toMatchObject({
      text: 'abc…',
      kind: 'cut',
      size: 5000,
    });
    expect(shownCell({ $t: 'decimal', v: '10.00' })).toMatchObject({ text: '10.00', kind: 'value' });
  });
});

describe('a table in the diff view', () => {
  it('lists inserted and deleted rows by every column they have, and updates a column a line', () => {
    const table: RowsDiffTable = {
      name: 'orders',
      inserted: [
        { id: 4, status: 'pending' },
        { id: 5, note: 'x' },
      ],
      updated: [
        {
          key: { id: 1, region: 'eu' },
          changes: { status: { from: 'paid', to: 'refunded' }, total: { from: 10, to: null } },
        },
      ],
      deleted: [{ id: 2, status: 'paid' }],
      omitted: 3,
      keyless: false,
    };
    const view = tableView(table);
    expect(view.counts).toEqual({ inserted: 2, updated: 1, deleted: 1, omitted: 3 });
    expect(view.inserted.columns).toEqual(['id', 'status', 'note']);
    expect(view.inserted.rows.map((row) => row.map((cell) => cell.text))).toEqual([
      ['4', 'pending', ''],
      ['5', '', 'x'],
    ]);
    expect(view.inserted.rows[0]?.[2]?.kind).toBe('absent');
    expect(view.deleted.columns).toEqual(['id', 'status']);
    expect(view.updated.map((line) => [line.key, line.column, line.from.text, line.to.text])).toEqual([
      ['id = 1, region = eu', 'status', 'paid', 'refunded'],
      ['id = 1, region = eu', 'total', '10', 'NULL'],
    ]);
  });
});
