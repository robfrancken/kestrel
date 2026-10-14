import type { GridColumn } from '@suite/grid';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { setOtherKeys } from '../../../../../shared/foreign-keys';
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
import type { ActiveRow, ForeignKeyLookup, ForeignKeyOption } from '../../../../../shell/types';
import rowDetail from '../feature';
import catalog from '../locales/en.json';

// Pick… in row detail (database 1.x §3.1, DATA-12): only on foreign-key fields of an editable row; the picker in a
// popover; a pick fills the key through setValues once; Escape returns focus to the button. Row detail knows the
// table only through ActiveRow.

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

const col = (key: string, kind: GridColumn['kind'], extra: Partial<GridColumn> = {}): GridColumn => ({
  key,
  name: key,
  typeName: kind,
  kind,
  nullable: true,
  ...extra,
});

const ADA: ForeignKeyOption = { values: { customer_id: 42 }, label: 'Ada Lovelace' };

function lookup(): ForeignKeyLookup {
  return {
    target: { connectionId: 'c1', database: 'main', schema: null, name: 'customers', kind: 'table' },
    columns: ['customer_id'],
    displayColumns: ['full_name'],
    displayColumn: () => 'full_name',
    setDisplayColumn: () => undefined,
    search: () => Promise.resolve([ADA]),
  };
}

function publish(target: TestApp, patch: Partial<ActiveRow> = {}) {
  const customers = lookup();
  const setValues = vi.fn();
  const row: ActiveRow = {
    source: 'table',
    tabId: 't1',
    resultId: null,
    rowIndex: 0,
    columns: [col('id', 'number'), col('customer_id', 'number'), col('status', 'text')],
    values: [1, 7, 'paid'],
    editable: true,
    setValue: vi.fn(),
    setValues,
    foreignKeyLookup: (key) => (key === 'customer_id' ? customers : null),
    ...patch,
  };
  target.shell.services.get('activeRow').set(row);
  return { row, setValues, customers };
}

async function openPicker(): Promise<HTMLElement> {
  const button = await waitFor('rowDetail.pick.customer_id');
  button.click();
  await settle();
  await waitFor('foreignKeys.picker');
  return button;
}

const input = () => byTestId('foreignKeys.picker.input') as HTMLInputElement;
const press = async (key: string) => {
  input().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  await settle();
};

describe('Pick… in row detail', () => {
  it('appears only on foreign-key fields of an editable row', async () => {
    app = await mount();
    publish(app);
    await waitFor('rowDetail.pick.customer_id');
    expect(byTestId('rowDetail.pick.status')).toBeNull();
    expect(byTestId('rowDetail.pick.id')).toBeNull();
    publish(app, { editable: false });
    await settle();
    expect(byTestId('rowDetail.pick.customer_id')).toBeNull();
  });

  it('opens the picker from the cell’s value and fills the key through setValues once', async () => {
    app = await mount();
    const { setValues } = publish(app);
    await openPicker();
    expect(input().value).toBe('7');
    const option = await waitFor('foreignKeys.picker.option.0');
    expect(option.textContent).toContain('Ada Lovelace');
    await press('Enter');
    expect(setValues).toHaveBeenCalledTimes(1);
    expect(setValues).toHaveBeenCalledWith({ customer_id: 42 });
    expect(byTestId('foreignKeys.picker')).toBeNull();
  });

  it('Escape closes the picker and returns focus to the button', async () => {
    app = await mount();
    const { setValues } = publish(app);
    const button = await openPicker();
    await press('Escape');
    await settle();
    expect(byTestId('foreignKeys.picker')).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(setValues).not.toHaveBeenCalled();
  });

  it('lists the other keys a column is in', async () => {
    app = await mount();
    const { customers } = publish(app);
    setOtherKeys(customers, (key) => (key === 'customer_id' ? ['orders_billed_customer_fkey'] : []));
    publish(app, { foreignKeyLookup: (key) => (key === 'customer_id' ? customers : null) });
    const others = await waitFor('rowDetail.pick.customer_id.others');
    expect(others.textContent).toContain('Also in orders_billed_customer_fkey');
  });
});
