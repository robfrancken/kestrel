import type { CellValue } from '@suite/contracts';
import { createFakeDialect } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { createFormatter, formatRows, type RowFormat } from '../../src/formats';

// Row formatters shared by results.copy and WP 2.5's exports (spec 1.6 item 6).

const columns = ['id', 'name'];
const rows: CellValue[][] = [
  [1, 'Ada'],
  [2, null],
];

describe('tsv', () => {
  it('writes headers on request, and nulls as empty', () => {
    expect(formatRows('tsv', { columns, rows, includeHeaders: true })).toBe('id\tname\n1\tAda\n2\t');
    expect(formatRows('tsv', { columns, rows, includeHeaders: false })).toBe('1\tAda\n2\t');
  });

  it('escapes tabs, newlines and backslashes', () => {
    expect(formatRows('tsv', { columns: ['a\tb'], rows: [['x\ty\nz\r\\']], includeHeaders: true })).toBe(
      'a\\tb\nx\\ty\\nz\\r\\\\',
    );
  });
});

describe('csv', () => {
  it('writes headers on request', () => {
    expect(formatRows('csv', { columns, rows, includeHeaders: true })).toBe('id,name\n1,Ada\n2,');
    expect(formatRows('csv', { columns, rows, includeHeaders: false })).toBe('1,Ada\n2,');
  });

  it('quotes commas, quotes and newlines', () => {
    expect(
      formatRows('csv', {
        columns: ['a,b'],
        rows: [['say "hi"'], ['1,2'], ['line\nbreak'], ['cr\r'], ['plain']],
        includeHeaders: true,
      }),
    ).toBe('"a,b"\n"say ""hi"""\n"1,2"\n"line\nbreak"\n"cr\r"\nplain');
  });
});

describe('text of every value kind', () => {
  const values: CellValue[] = [
    true,
    { $t: 'bigint', v: '9223372036854775807' },
    { $t: 'decimal', v: '1.10' },
    { $t: 'timestamp', v: '2026-09-30 13:45:00+02', tz: true },
    { $t: 'json', v: '{"a":1}' },
    { $t: 'bytes', base64: Buffer.from([0xca, 0xfe]).toString('base64') },
    { $t: 'array', v: [1, 'a', null] },
    { $t: 'other', v: 'POINT(1 2)', typeName: 'geometry' },
  ];
  it('renders values as the database shows them', () => {
    expect(
      formatRows('tsv', { columns: values.map((_, i) => `c${i}`), rows: [values], includeHeaders: false }),
    ).toBe(
      [
        'true',
        '9223372036854775807',
        '1.10',
        '2026-09-30 13:45:00+02',
        '{"a":1}',
        '\\\\xcafe',
        '[1,"a",null]',
        'POINT(1 2)',
      ].join('\t'),
    );
  });
});

describe('json', () => {
  it('writes an array of objects keyed by column name', () => {
    expect(JSON.parse(formatRows('json', { columns, rows, includeHeaders: false }))).toEqual([
      { id: 1, name: 'Ada' },
      { id: 2, name: null },
    ]);
    expect(formatRows('json', { columns, rows: [], includeHeaders: true })).toBe('[]');
  });

  it('renders tagged values faithfully: bigint and decimal as strings, json as parsed JSON', () => {
    const text = formatRows('json', {
      columns: ['b', 'd', 'j', 'bad', 'ts', 'arr', 'bin', 'nan'],
      rows: [
        [
          { $t: 'bigint', v: '9223372036854775807' },
          { $t: 'decimal', v: '0.10' },
          { $t: 'json', v: '{"x":[1,2]}' },
          { $t: 'json', v: '{broken' },
          { $t: 'timestamp', v: '2026-09-30 13:45:00', tz: false },
          { $t: 'array', v: [{ $t: 'decimal', v: '1.5' }, null] },
          { $t: 'bytes', base64: Buffer.from([1, 2]).toString('base64') },
          NaN,
        ],
      ],
      includeHeaders: true,
    });
    expect(JSON.parse(text)).toEqual([
      {
        b: '9223372036854775807',
        d: '0.10',
        j: { x: [1, 2] },
        bad: '{broken',
        ts: '2026-09-30 13:45:00',
        arr: ['1.5', null],
        bin: '\\x0102',
        nan: 'NaN',
      },
    ]);
  });
});

describe('markdown', () => {
  it('writes a table, always with its header row', () => {
    const expected = '| id | name |\n| --- | --- |\n| 1 | Ada |\n| 2 |  |';
    expect(formatRows('markdown', { columns, rows, includeHeaders: true })).toBe(expected);
    expect(formatRows('markdown', { columns, rows, includeHeaders: false })).toBe(expected);
  });

  it('escapes pipes and turns newlines into <br>', () => {
    expect(formatRows('markdown', { columns: ['a|b'], rows: [['x|y\nz']], includeHeaders: true })).toBe(
      '| a\\|b |\n| --- |\n| x\\|y<br>z |',
    );
  });
});

describe('sqlInsert', () => {
  it('uses the dialect for identifiers and literals when one is given', () => {
    const dialect = createFakeDialect();
    const text = formatRows('sqlInsert', {
      columns,
      rows: [[1, "O'Brien"]],
      includeHeaders: true,
      tableName: 'people',
      dialect,
    });
    expect(text).toBe(
      `INSERT INTO ${dialect.quoteIdentifier('people')} (${dialect.quoteIdentifier('id')}, ${dialect.quoteIdentifier('name')}) ` +
        `VALUES (${dialect.literal(1)}, ${dialect.literal("O'Brien")});`,
    );
  });

  it('falls back to standard SQL quoting for every value kind', () => {
    const all: CellValue[] = [
      null,
      true,
      false,
      -1.5,
      NaN,
      "it's",
      { $t: 'bigint', v: '-9223372036854775808' },
      { $t: 'decimal', v: '1.10' },
      { $t: 'decimal', v: 'NaN' },
      { $t: 'date', v: '2026-09-30' },
      { $t: 'time', v: '13:45:00' },
      { $t: 'timestamp', v: '2026-09-30 13:45:00+02', tz: true },
      { $t: 'interval', v: '1 day' },
      { $t: 'json', v: '{"a":"b\'c"}' },
      { $t: 'bytes', base64: Buffer.from([0xca, 0xfe]).toString('base64') },
      { $t: 'array', v: [1, 'x'] },
      { $t: 'other', v: '(1,2)', typeName: 'point' },
    ];
    const text = formatRows('sqlInsert', {
      columns: all.map((_, i) => `c"${i}`),
      rows: [all],
      includeHeaders: false,
    });
    expect(text).toBe(
      `INSERT INTO "result" (${all.map((_, i) => `"c""${i}"`).join(', ')}) VALUES (` +
        [
          'NULL',
          'TRUE',
          'FALSE',
          '-1.5',
          "'NaN'",
          "'it''s'",
          '-9223372036854775808',
          '1.10',
          "'NaN'",
          "DATE '2026-09-30'",
          "TIME '13:45:00'",
          "TIMESTAMP '2026-09-30 13:45:00+02'",
          "INTERVAL '1 day'",
          `'{"a":"b''c"}'`,
          "X'cafe'",
          "ARRAY[1, 'x']",
          "'(1,2)'",
        ].join(', ') +
        ');',
    );
  });

  it('writes one statement per row', () => {
    expect(
      formatRows('sqlInsert', { columns: ['a'], rows: [[1], [2]], includeHeaders: false }).split('\n'),
    ).toEqual(['INSERT INTO "result" ("a") VALUES (1);', 'INSERT INTO "result" ("a") VALUES (2);']);
  });
});

describe('streaming', () => {
  it.each<RowFormat>(['tsv', 'csv', 'json', 'markdown', 'sqlInsert'])(
    '%s gives the same text in batches as in one call',
    (format) => {
      const many: CellValue[][] = Array.from({ length: 7 }, (_, i) => [i, `n${i}`]);
      const options = { columns, includeHeaders: true };
      const formatter = createFormatter(format, options);
      let text = formatter.begin();
      for (let i = 0; i < many.length; i += 3) text += formatter.rows(many.slice(i, i + 3));
      text += formatter.end();
      expect(text).toBe(formatRows(format, { ...options, rows: many }));
    },
  );
});
