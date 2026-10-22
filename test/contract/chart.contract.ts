import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { CHART_CATEGORIES_MAX, CHART_POINTS_MAX, type ChartData, type ChartSpec } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterAll, expect } from 'vitest';

import { contract, nextEvent, type TargetName } from './_harness';
import { openSqlite } from './_harness/live';

// chart.* (WP 5.15, charts from results). chart.data reduces a result to the points its chart draws, in the core, so
// rows never cross to the renderer; chart.export writes the chart the renderer drew, only to a path the user chose in
// main's save dialog. The results are `n` generated rows (id, name 'row <id>', active) on a SQLite connection: the
// mock's `-- mock:rows=n`, or a recursive CTE on the core, where `active` is 0 or 1 rather than a boolean.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-contract-chart-'));
  dirs.push(dir);
  return dir;
}

/** Runs a query of `rows` generated rows and answers its finished result's id. */
async function generated(core: CoreClient, target: TargetName, rows: number): Promise<string> {
  const connectionId = await openSqlite(core, target);
  const sql =
    target === 'mock'
      ? `-- mock:rows=${rows}\nSELECT 1`
      : `WITH RECURSIVE g(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM g WHERE i < ${rows - 1}) ` +
        `SELECT i + 1 AS id, 'row ' || (i + 1) AS name, (i % 3) <> 0 AS active FROM g`;
  const opened = nextEvent(core, 'query.resultOpened');
  const finished = nextEvent(core, 'query.runFinished', 30_000);
  await core.query.run({ connectionId, sessionKey: 'tab:contract', sql, sqlOffset: 0 });
  const { result } = await opened;
  await finished;
  return result.resultId;
}

const bars = (x: string | null, column: string, aggregate: ChartSpec['series'][number]['aggregate']): ChartSpec => ({
  type: 'bar',
  x,
  series: [{ column, aggregate }],
});

const points = (data: ChartData): number => data.series.reduce((n, s) => n + s.ys.length, 0);

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>';

contract('chart', ({ test }) => {
  test(
    'chart.data sums a category axis in the order rows first show each category',
    async ({ core, target }) => {
      const resultId = await generated(core, target, 6);
      const data = await core.chart.data({ resultId, chart: bars('active', 'id', 'sum') });
      expect(data).toMatchObject({
        axis: 'category',
        categories: target === 'mock' ? ['false', 'true'] : ['0', '1'],
        series: [{ xs: [], ys: [1 + 4, 2 + 3 + 5 + 6] }],
        other: null,
        rows: 6,
        skipped: 0,
        sampling: null,
      });
    },
    { mockOnly: '5.15' },
  );

  test(
    'chart.data folds the categories past CHART_CATEGORIES_MAX into other',
    async ({ core, target }) => {
      const resultId = await generated(core, target, CHART_CATEGORIES_MAX + 200);
      const data = await core.chart.data({ resultId, chart: bars('name', 'id', 'count') });
      expect(data.categories).toHaveLength(CHART_CATEGORIES_MAX);
      expect(data.categories[0]).toBe('row 1');
      expect(data.other).toEqual({ rows: 200, ys: [200] });
    },
    { mockOnly: '5.15' },
  );

  test(
    'chart.data never answers more than CHART_POINTS_MAX points, and says how it thinned them',
    async ({ core, target }) => {
      const resultId = await generated(core, target, 60_000);
      const data = await core.chart.data({
        resultId,
        chart: { type: 'line', x: null, series: [{ column: 'id', aggregate: 'none' }] },
      });
      expect(data.axis).toBe('row');
      expect(data.rows).toBe(60_000);
      expect(points(data)).toBeLessThanOrEqual(CHART_POINTS_MAX);
      expect(data.sampling).not.toBeNull();
    },
    { mockOnly: '5.15', timeout: 60_000 },
  );

  test(
    'chart.data refuses a chart the result cannot draw, naming the reason',
    async ({ core, target }) => {
      const resultId = await generated(core, target, 3);
      const cases: [ChartSpec, object][] = [
        [bars('tax', 'id', 'sum'), { reason: 'unknownColumn', column: 'tax' }],
        [bars('active', 'name', 'sum'), { reason: 'notNumeric', column: 'name' }],
        [
          {
            type: 'line',
            x: 'id',
            series: [
              { column: 'id', aggregate: 'none' },
              { column: 'id', aggregate: 'sum' },
            ],
          },
          { reason: 'mixedAggregates' },
        ],
        [{ type: 'pie', x: null, series: [{ column: 'id', aggregate: 'sum' }] }, { reason: 'pieShape' }],
      ];
      for (const [chart, data] of cases)
        await expect(core.chart.data({ resultId, chart })).rejects.toMatchObject({ code: 'INVALID_INPUT', data });
      await expect(core.chart.data({ resultId: 'no-such-result', chart: bars('id', 'id', 'sum') })).rejects.toMatchObject(
        { code: 'NOT_FOUND' },
      );
    },
    { mockOnly: '5.15' },
  );

  test(
    'chart.export writes only a path chosen in the save dialog, with its format’s extension',
    async ({ core, target, chooseFiles }) => {
      const dir = folder();
      const file = path.join(dir, 'chart.svg');
      for (const wrong of ['chart.svg', path.join(dir, 'chart.png')])
        await expect(core.chart.export({ path: wrong, format: 'svg', data: SVG })).rejects.toMatchObject({
          code: 'INVALID_INPUT',
        });
      if (target === 'core')
        await expect(core.chart.export({ path: file, format: 'svg', data: SVG })).rejects.toMatchObject({
          code: 'INVALID_INPUT',
          data: { reason: 'notChosen' },
        });
      await chooseFiles([file], 'write');
      expect(await core.chart.export({ path: file, format: 'svg', data: SVG })).toBeNull();
      if (target === 'core') expect(readFileSync(file, 'utf8')).toBe(SVG);
    },
    { mockOnly: '5.15' },
  );

  test(
    'chart.export writes a PNG from its base64',
    async ({ core, target, chooseFiles }) => {
      const png = path.join(folder(), 'chart.png');
      const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      await chooseFiles([png], 'write');
      expect(await core.chart.export({ path: png, format: 'png', data: bytes.toString('base64') })).toBeNull();
      if (target === 'core') expect(readFileSync(png).equals(bytes)).toBe(true);
    },
    { mockOnly: '5.15' },
  );
});
