import { ensurePostgresBig, BIG_TABLE } from '../datasets/postgres-big';
import { Explorer } from '../../e2e/pages';
import { firstSettled } from '../race';
import { coreQuery, postgresInUi, withApp, type Benchmark } from './harness';

// PERF-4 (04 §6): from `tableBrowser.open` to the first grid paint, on the local 1,000,000-row `suite_perf_big`
// (first page of 1,000). The explorer runs tableBrowser.open on a double-click; the benchmark marks that
// double-click in the page and measures to the grid's `grid-first-rows` mark. Budget ≤ 300 ms.

export const perf4: Benchmark = {
  id: 'PERF-4',
  runTimeoutMs: 300_000,
  run: () =>
    withApp(async (running) => {
      const { connectionId } = await postgresInUi(running);
      await ensurePostgresBig(coreQuery(running.core, connectionId));
      const page = running.page;
      const explorer = new Explorer(page);
      await explorer.filter(BIG_TABLE);
      await explorer.node(BIG_TABLE).waitFor();
      await page.evaluate(() => {
        document.addEventListener('dblclick', () => performance.mark('perf-table-open'), {
          capture: true,
          once: true,
        });
      });
      await explorer.node(BIG_TABLE).dblclick();
      // Without the table browser (WP 2.2) the explorer's default action shows the DDL instead.
      const opened = await firstSettled([
        page
          .waitForFunction(() => performance.getEntriesByName('grid-first-rows').length > 0)
          .then(() => 'grid' as const),
        explorer
          .ddl()
          .waitFor()
          .then(() => 'ddl' as const),
      ]);
      if (opened === 'ddl') return { skip: 'needs the table browser (WP 2.2): the explorer opened the DDL' };
      const ms = await page.evaluate(
        () =>
          (performance.getEntriesByName('grid-first-rows').at(-1)?.startTime ?? Number.NaN) -
          (performance.getEntriesByName('perf-table-open').at(-1)?.startTime ?? Number.NaN),
      );
      return { sample: { value: ms } };
    }),
};
