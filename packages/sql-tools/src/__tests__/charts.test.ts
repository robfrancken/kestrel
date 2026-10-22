import { CHART_LABEL_MAX_LENGTH, type CellKind, type ChartSpec, type ColumnMeta } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  addRow,
  axisOf,
  chartProblem,
  chartProblemError,
  newTallies,
  pointsPerSeries,
  roleOf,
  tallyValue,
  toCategory,
  toNumber,
  toTime,
} from '../charts';

// WP 5.15 (charts from results): the rules the core, the mock and the app share about which results chart, and how a
// cell becomes a number, a time or a category label (plan §2.2–§2.3).

const column = (name: string, kind: CellKind): ColumnMeta => ({
  name,
  typeName: kind,
  kind,
  nullable: true,
  source: null,
});

describe('toNumber', () => {
  it('reads numbers, bigints and decimals as finite doubles', () => {
    expect(toNumber(12.5)).toBe(12.5);
    expect(toNumber({ $t: 'decimal', v: '1240.50' })).toBe(1240.5);
    expect(toNumber({ $t: 'bigint', v: '9007199254740993' })).toBe(9007199254740992);
    expect(toNumber({ $t: 'decimal', v: '-0.001' })).toBe(-0.001);
  });

  it('skips what no axis can place: NaN, infinities, blanks and every other value', () => {
    for (const v of ['NaN', 'Infinity', '-Infinity', '', ' '])
      expect(toNumber({ $t: 'decimal', v }), v).toBeNull();
    for (const value of [null, true, 'text', '12', Number.NaN, Number.POSITIVE_INFINITY])
      expect(toNumber(value), String(value)).toBeNull();
    expect(toNumber({ $t: 'date', v: '2026-03-05' })).toBeNull();
    expect(toNumber({ $t: 'large', kind: 'text', size: 300_000, preview: '1' })).toBeNull();
  });
});

describe('toTime', () => {
  it('places a date or a timestamp by its wall-clock text, read as UTC', () => {
    expect(toTime({ $t: 'date', v: '2026-03-05' })).toBe(Date.UTC(2026, 2, 5));
    expect(toTime({ $t: 'timestamp', v: '2026-03-05 13:45:10.123456+02', tz: true })).toBe(
      Date.UTC(2026, 2, 5, 13, 45, 10, 123),
    );
    expect(toTime({ $t: 'timestamp', v: '2026-03-05T13:45:10Z', tz: true })).toBe(
      Date.UTC(2026, 2, 5, 13, 45, 10),
    );
    expect(toTime({ $t: 'timestamp', v: '2026-03-05 13:45', tz: false })).toBe(Date.UTC(2026, 2, 5, 13, 45));
    expect(toTime({ $t: 'timestamp', v: '2026-03-05 13:45:10.5', tz: false })).toBe(
      Date.UTC(2026, 2, 5, 13, 45, 10, 500),
    );
  });

  it('knows leap years, and agrees with Date for any instant it writes', () => {
    const date = (v: string) => toTime({ $t: 'date', v });
    expect(date('2024-02-29')).toBe(Date.UTC(2024, 1, 29));
    expect(date('2000-02-29')).toBe(Date.UTC(2000, 1, 29));
    expect(date('2023-02-29')).toBeNull();
    expect(date('1900-02-29')).toBeNull();
    for (let i = 0; i < 2_000; i++) {
      const ms = Math.floor(Date.UTC(1000, 0, 1) + ((i * 7_919_993_131_331) % (Date.UTC(9999, 11, 31) - Date.UTC(1000, 0, 1))));
      const iso = new Date(ms).toISOString();
      expect(toTime({ $t: 'timestamp', v: iso, tz: true }), iso).toBe(ms);
      expect(toTime({ $t: 'timestamp', v: iso.replace('T', ' ').replace('Z', '+00'), tz: true }), iso).toBe(ms);
    }
  });

  it('keeps years before 100 as written, not as 19xx', () => {
    const t = toTime({ $t: 'date', v: '0044-03-15' });
    expect(t === null ? null : new Date(t).getUTCFullYear()).toBe(44);
  });

  it('skips what the pattern cannot place', () => {
    for (const v of [
      'infinity',
      '-infinity',
      '0000-00-00',
      '0000-00-00 00:00:00',
      '2026-02-31',
      '2026-13-01',
      '2026-03-05 24:00:00',
      '2026-03-05 13:61:00',
      '0044-03-15 BC',
      '0044-03-15 12:00:00 BC',
      '20260305',
      'not a date',
    ])
      expect(toTime({ $t: 'timestamp', v, tz: false }), v).toBeNull();
    for (const value of [null, 1_700_000_000_000, '2026-03-05', { $t: 'time', v: '13:45:00' }] as const)
      expect(toTime(value), JSON.stringify(value)).toBeNull();
  });
});

describe('toCategory', () => {
  it('writes the text the grid shows, leaving escaping to the renderer', () => {
    expect(toCategory('</text><script>x</script>')).toBe('</text><script>x</script>');
    expect(toCategory(1.5)).toBe('1.5');
    expect(toCategory(true)).toBe('true');
    expect(toCategory(false)).toBe('false');
    expect(toCategory({ $t: 'decimal', v: '10.50' })).toBe('10.50');
    expect(toCategory({ $t: 'timestamp', v: '2026-03-05 13:45:00+00', tz: true })).toBe('2026-03-05 13:45:00+00');
    expect(toCategory({ $t: 'large', kind: 'text', size: 300_000, preview: 'start of it' })).toBe('start of it');
    expect(toCategory({ $t: 'array', v: [1, null, 'a'] })).toBe('{1,NULL,a}');
    expect(toCategory({ $t: 'binary', size: 2, hex: 'cafe' })).toBe('\\xcafe');
  });

  it('answers null for SQL NULL', () => {
    expect(toCategory(null)).toBeNull();
  });

  it('cuts a long label to CHART_LABEL_MAX_LENGTH with an ellipsis, never splitting a surrogate pair', () => {
    const cut = toCategory('x'.repeat(10_000));
    expect(cut).toHaveLength(CHART_LABEL_MAX_LENGTH);
    expect(cut?.endsWith('…')).toBe(true);
    const emoji = toCategory(`${'x'.repeat(CHART_LABEL_MAX_LENGTH - 2)}😀😀😀`) ?? '';
    expect(emoji.length).toBeLessThanOrEqual(CHART_LABEL_MAX_LENGTH);
    expect(emoji.endsWith('…')).toBe(true);
    expect(/[\uD800-\uDBFF]…$/.test(emoji)).toBe(false);
    expect(toCategory('x'.repeat(CHART_LABEL_MAX_LENGTH))).toHaveLength(CHART_LABEL_MAX_LENGTH);
  });
});

describe('roleOf and axisOf', () => {
  const roles: [CellKind, ReturnType<typeof roleOf>][] = [
    ['number', 'number'],
    ['bigint', 'number'],
    ['decimal', 'number'],
    ['date', 'time'],
    ['timestamp', 'time'],
    ['text', 'category'],
    ['enum', 'category'],
    ['uuid', 'category'],
    ['boolean', 'category'],
    ['time', 'category'],
    ['interval', 'category'],
    ['json', 'none'],
    ['binary', 'none'],
    ['array', 'none'],
    ['other', 'none'],
  ];

  it('gives each column kind its role', () => {
    for (const [kind, role] of roles) expect(roleOf({ kind }), kind).toBe(role);
  });

  it('puts bar and pie on a category axis whatever x is', () => {
    for (const type of ['bar', 'pie'] as const) {
      for (const [kind] of roles) expect(axisOf(type, { kind }), `${type} ${kind}`).toBe('category');
      expect(axisOf(type, null)).toBe('category');
    }
  });

  it('puts line, area and scatter on a number, time or category axis, or the row number', () => {
    for (const type of ['line', 'area', 'scatter'] as const) {
      expect(axisOf(type, { kind: 'decimal' })).toBe('number');
      expect(axisOf(type, { kind: 'timestamp' })).toBe('time');
      expect(axisOf(type, { kind: 'enum' })).toBe('category');
      expect(axisOf(type, null)).toBe('row');
    }
  });
});

describe('chartProblem', () => {
  const columns = [
    column('ordered_at', 'timestamp'),
    column('status', 'enum'),
    column('total', 'decimal'),
    column('orders', 'bigint'),
    column('details', 'json'),
  ];
  const chart = (patch: Partial<ChartSpec>): ChartSpec => ({
    type: 'line',
    x: 'ordered_at',
    series: [{ column: 'total', aggregate: 'none' }],
    ...patch,
  });

  it('answers null for a chart the result can draw', () => {
    expect(chartProblem(columns, chart({}))).toBeNull();
    expect(chartProblem(columns, chart({ type: 'bar', x: 'status', series: [{ column: 'total', aggregate: 'sum' }] }))).toBeNull();
    expect(chartProblem(columns, chart({ type: 'bar', x: null }))).toBeNull();
    expect(chartProblem(columns, chart({ type: 'pie', x: 'status', series: [{ column: 'orders', aggregate: 'sum' }] }))).toBeNull();
    expect(
      chartProblem(columns, chart({ type: 'bar', x: 'status', series: [{ column: 'details', aggregate: 'count' }] })),
      'count takes any column',
    ).toBeNull();
    expect(
      chartProblem(
        columns,
        chart({ series: [{ column: 'total', aggregate: 'sum' }, { column: 'orders', aggregate: 'avg' }] }),
      ),
      'sum and avg mix',
    ).toBeNull();
  });

  it('names what stops the others', () => {
    const cases: [string, Partial<ChartSpec>, ReturnType<typeof chartProblem>][] = [
      ['no series', { series: [] }, { reason: 'noSeries' }],
      ['an unknown x', { x: 'shipped_on' }, { reason: 'unknownColumn', column: 'shipped_on' }],
      [
        'an unknown series',
        { series: [{ column: 'total', aggregate: 'none' }, { column: 'tax', aggregate: 'none' }] },
        { reason: 'unknownColumn', column: 'tax' },
      ],
      ['an x no axis takes', { x: 'details' }, { reason: 'notChartable', column: 'details' }],
      [
        'none mixed with an aggregate',
        { series: [{ column: 'total', aggregate: 'none' }, { column: 'orders', aggregate: 'sum' }] },
        { reason: 'mixedAggregates' },
      ],
      ['a pie without x', { type: 'pie', x: null }, { reason: 'pieShape' }],
      [
        'a pie of two series',
        { type: 'pie', x: 'status', series: [{ column: 'total', aggregate: 'sum' }, { column: 'orders', aggregate: 'sum' }] },
        { reason: 'pieShape' },
      ],
      ['a sum of text', { series: [{ column: 'status', aggregate: 'sum' }] }, { reason: 'notNumeric', column: 'status' }],
      ['a time as a value', { series: [{ column: 'ordered_at', aggregate: 'none' }] }, { reason: 'notNumeric', column: 'ordered_at' }],
    ];
    for (const [what, patch, problem] of cases) expect(chartProblem(columns, chart(patch)), what).toEqual(problem);
  });

  it('reads the first column of a repeated name, as the grid shows it first', () => {
    const repeated = [column('id', 'text'), column('id', 'number'), column('n', 'number')];
    expect(chartProblem(repeated, chart({ x: 'n', series: [{ column: 'id', aggregate: 'none' }] }))).toEqual({
      reason: 'notNumeric',
      column: 'id',
    });
  });
});

describe('chartProblemError', () => {
  it('is INVALID_INPUT with the reason and the column in its data, as the core and the mock both refuse', () => {
    expect(chartProblemError({ reason: 'unknownColumn', column: 'tax' })).toMatchObject({
      code: 'INVALID_INPUT',
      message: 'The result has no column tax.',
      data: { reason: 'unknownColumn', column: 'tax' },
    });
    expect(chartProblemError({ reason: 'mixedAggregates' })).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'mixedAggregates' },
    });
    expect(chartProblemError({ reason: 'incomplete' })).toMatchObject({
      code: 'INVALID_INPUT',
      message: 'The result is still loading.',
      hint: 'Chart it once every row has arrived.',
      data: { reason: 'incomplete' },
    });
    for (const reason of ['noSeries', 'notChartable', 'notNumeric', 'mixedAggregates', 'pieShape'] as const)
      expect(chartProblemError({ reason, column: 'c' }).message, reason).toMatch(/\.$/);
  });
});

describe('tallies', () => {
  it('sums and averages numbers and counts non-null cells, saying whether a row had any value', () => {
    const aggregates = ['sum', 'count', 'avg'] as const;
    const t = newTallies(3);
    expect(addRow(t, [2, 'x', null], aggregates)).toBe(true);
    expect(addRow(t, [{ $t: 'decimal', v: '4' }, null, 6], aggregates)).toBe(true);
    expect(addRow(t, [null, null, { $t: 'decimal', v: 'NaN' }], aggregates)).toBe(false);
    expect(aggregates.map((a, i) => tallyValue(t[i], a))).toEqual([6, 1, 6]);
  });

  it('answers null for nothing to add up, and a count of 0', () => {
    const [empty] = newTallies(1);
    expect(tallyValue(empty, 'sum')).toBeNull();
    expect(tallyValue(empty, 'avg')).toBeNull();
    expect(tallyValue(empty, 'count')).toBe(0);
    expect(tallyValue(undefined, 'count')).toBeNull();
  });

  it('shares CHART_POINTS_MAX among the series', () => {
    expect(pointsPerSeries(1)).toBe(50_000);
    expect(pointsPerSeries(3)).toBe(16_666);
  });
});
