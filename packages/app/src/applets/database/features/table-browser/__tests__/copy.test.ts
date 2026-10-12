import { afterEach, describe, expect, it, vi } from 'vitest';

import { mapRanges } from '../composables/copy';
import { eventually, mountTable, openTable, sqliteRef, type TestApp } from './helpers';

// Copy (WP 2.2 item 10, DATA-9, acceptance criterion 7): every format writes what results.copy returns.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('mapRanges', () => {
  it('maps view columns back to result columns, splitting reordered runs', () => {
    expect(mapRanges([{ rowStart: 0, rowEnd: 2, colStart: 0, colEnd: 3 }], [2, 0, 1])).toEqual([
      { rowStart: 0, rowEnd: 2, colStart: 2, colEnd: 3 },
      { rowStart: 0, rowEnd: 2, colStart: 0, colEnd: 2 },
    ]);
    expect(mapRanges([{ rowStart: 1, rowEnd: 2, colStart: 0, colEnd: 2 }], [0, 1])).toEqual([
      { rowStart: 1, rowEnd: 2, colStart: 0, colEnd: 2 },
    ]);
  });
});

describe('copy', () => {
  it('writes the text results.copy returns, in every format, with the table name for INSERT', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    const written: string[] = [];
    vi.spyOn(app.shell.featureContext.platform.clipboard, 'writeText').mockImplementation((value: string) => {
      written.push(value);
      return Promise.resolve();
    });
    const ranges = [{ rowStart: 0, rowEnd: 2, colStart: 0, colEnd: 2 }];
    for (const format of ['tsv', 'csv', 'json', 'markdown', 'sqlInsert'] as const)
      for (const includeHeaders of [false, true]) {
        written.length = 0;
        await c.editing.onCopy({ ranges, format, includeHeaders });
        const expected = await app.shell.core.client.results.copy({
          resultId: c.result.value?.resultId ?? '',
          ranges,
          format,
          includeHeaders,
          ...(format === 'sqlInsert' ? { tableName: 'countries' } : {}),
        });
        await eventually(() => expect(written).toEqual([expected.text]));
      }
    expect(written[0]).toContain('INSERT INTO');
    expect(written[0]).toContain('countries');
  });
});
