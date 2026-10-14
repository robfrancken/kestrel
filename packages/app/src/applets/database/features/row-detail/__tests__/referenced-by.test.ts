import type { GridColumn } from '@suite/grid';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fixtureCatalog, fixtureFeature } from '../../../../../shell/__tests__/fixtures/everything';
import {
  byTestId,
  CONNECTION_IDS,
  mountTestApp,
  openConnection,
  settle,
  waitFor,
  type TestApp,
} from '../../../../../shell/__tests__/harness';
import type { ActiveRow, RowReference } from '../../../../../shell/types';
import rowDetail from '../feature';
import catalog from '../locales/en.json';

// Referenced by in row detail (database 1.x §3.1, DATA-13, review focus 5): one line per key with Open and Count;
// Count runs only when clicked, can be cancelled, and is cancelled when the row changes.

vi.setConfig({ testTimeout: 20_000 });

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function mount(): Promise<TestApp> {
  const mounted = await mountTestApp({
    features: [
      { feature: rowDetail, applet: 'database' },
      { feature: fixtureFeature, applet: 'database' },
    ],
    catalogs: [catalog, fixtureCatalog],
  });
  await openConnection(mounted, CONNECTION_IDS.localSqlite);
  await mounted.shell.commands.run('rowDetail.toggle', undefined, 'api');
  await waitFor('rowDetail.panel', 15_000);
  return mounted;
}

const col = (key: string): GridColumn => ({
  key,
  name: key,
  typeName: 'integer',
  kind: 'number',
  nullable: false,
});

function reference(constraint: string, table: string, count: RowReference['count']) {
  return {
    table: { connectionId: 'c1', database: 'main', schema: null, name: table, kind: 'table' as const },
    constraint,
    columns: ['customer_id'],
    count: vi.fn(count),
    open: vi.fn(() => Promise.resolve()),
  };
}

function publish(target: TestApp, rowIndex: number, references: RowReference[]): void {
  const row: ActiveRow = {
    source: 'table',
    tabId: 't1',
    resultId: 'r1',
    rowIndex,
    columns: [col('id')],
    values: [rowIndex + 1],
    editable: true,
    referencedBy: () => references,
  };
  target.shell.services.get('activeRow').set(row);
}

describe('Referenced by in row detail', () => {
  it('lists each referencing key; Count runs only on click and shows the rows', async () => {
    app = await mount();
    const orders = reference('orders_customer_id_fkey', 'orders', () => Promise.resolve(12));
    const invoices = reference('invoices_billed_to_fkey', 'invoices', () => Promise.resolve(1));
    publish(app, 0, [orders, invoices]);
    const line = await waitFor('rowDetail.referencedBy.orders_customer_id_fkey');
    expect(line.textContent).toContain('orders · customer_id');
    expect(line.querySelector('[title="orders_customer_id_fkey"]')).not.toBeNull();
    expect(byTestId('rowDetail.referencedBy.invoices_billed_to_fkey')).not.toBeNull();
    await settle();
    expect(orders.count).not.toHaveBeenCalled();
    (await waitFor('rowDetail.referencedBy.orders_customer_id_fkey.count')).click();
    await settle();
    expect(orders.count).toHaveBeenCalledTimes(1);
    expect(byTestId('rowDetail.referencedBy.orders_customer_id_fkey.result')?.textContent).toContain(
      '12 rows',
    );
    expect(invoices.count).not.toHaveBeenCalled();
  });

  it('Open opens the referencing rows', async () => {
    app = await mount();
    const orders = reference('orders_customer_id_fkey', 'orders', () => Promise.resolve(0));
    publish(app, 0, [orders]);
    (await waitFor('rowDetail.referencedBy.orders_customer_id_fkey.open')).click();
    await settle();
    expect(orders.open).toHaveBeenCalledTimes(1);
  });

  it('a count can be cancelled, and changing the row cancels it', async () => {
    app = await mount();
    const signals: AbortSignal[] = [];
    const orders = reference('orders_customer_id_fkey', 'orders', (signal) => {
      signals.push(signal);
      return new Promise(() => undefined);
    });
    publish(app, 0, [orders]);
    (await waitFor('rowDetail.referencedBy.orders_customer_id_fkey.count')).click();
    await waitFor('rowDetail.referencedBy.orders_customer_id_fkey.counting');
    (await waitFor('rowDetail.referencedBy.orders_customer_id_fkey.cancel')).click();
    await settle();
    expect(signals[0]?.aborted).toBe(true);
    expect(byTestId('rowDetail.referencedBy.orders_customer_id_fkey.counting')).toBeNull();

    (await waitFor('rowDetail.referencedBy.orders_customer_id_fkey.count')).click();
    await settle();
    expect(signals[1]?.aborted).toBe(false);
    publish(app, 1, [orders]);
    await settle();
    expect(signals[1]?.aborted).toBe(true);
    expect(byTestId('rowDetail.referencedBy.orders_customer_id_fkey.counting')).toBeNull();
  });

  it('shows nothing when no key points at the row', async () => {
    app = await mount();
    publish(app, 0, []);
    await waitFor('rowDetail.fields');
    expect(byTestId('rowDetail.referencedBy')).toBeNull();
  });
});
