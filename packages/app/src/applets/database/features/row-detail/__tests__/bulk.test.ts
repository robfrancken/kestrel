import type { CellValue, EditValue } from '@suite/contracts';
import type { GridColumn } from '@suite/grid';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fixtureCatalog, fixtureFeature } from '#app/shell/__tests__/fixtures/everything';
import {
  byTestId,
  CONNECTION_IDS,
  mountTestApp,
  openConnection,
  settle,
  waitFor,
  type TestApp,
} from '#app/shell/__tests__/harness';
import type { ActiveRow, ActiveRowBulk, ForeignKeyLookup } from '#app/shell/types';
import rowDetail from '../feature';
import catalog from '../locales/en.json';

// Row detail in bulk mode (database 1.x §4.1, §4.5, DATA-14, review focus 4): driven only by `ActiveRow.bulk`. The
// header counts the rows and those left out; mixed values show "(multiple values)" with an indeterminate NULL;
// unique columns are read-only with their reason; each committed field calls setValues once; an edit begun before
// the selection changed is discarded; Set DEFAULT works in both modes; rowDetail.show focuses the first field.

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

const COLUMNS = [
  col('id', 'number', { nullable: false, isPrimaryKey: true }),
  col('status', 'text'),
  col('archived', 'boolean'),
  col('email', 'text'),
  col('total', 'decimal', { editable: false }),
];

type Values = Record<string, { same: true; value: CellValue } | { same: false }>;

/** A bulk edit over the rows, and its setValues spy. */
function fakeBulk(
  values: Values,
  patch: Partial<Pick<ActiveRowBulk, 'rows' | 'skipped'>> = {},
): { bulk: ActiveRowBulk; setValues: ReturnType<typeof vi.fn<(values: Record<string, EditValue>) => void>> } {
  const setValues = vi.fn<(values: Record<string, EditValue>) => void>();
  return {
    bulk: {
      rows: patch.rows ?? Array.from({ length: 12 }, (_, i) => i),
      skipped: patch.skipped ?? { deleted: 0, overLimit: 0 },
      valueOf: (key) => values[key] ?? { same: false },
      blocked: (key) => (key === 'id' || key === 'email' ? 'unique' : null),
      setValues,
    },
    setValues,
  };
}

const MIXED: Values = {
  id: { same: false },
  status: { same: false },
  archived: { same: true, value: false },
  email: { same: false },
  total: { same: true, value: { $t: 'decimal', v: '1.00' } },
};

/** Publishes the active row; returns its setValue and setValues spies. */
function publish(target: TestApp, bulk: ActiveRowBulk | undefined, patch: Partial<ActiveRow> = {}) {
  const setValue = vi.fn();
  const setValues = vi.fn();
  const row: ActiveRow = {
    source: 'table',
    tabId: 't1',
    resultId: null,
    rowIndex: 0,
    columns: COLUMNS,
    values: [1, 'paid', false, 'a@x', { $t: 'decimal', v: '1.00' }],
    editable: true,
    setValue,
    setValues,
    ...(bulk ? { bulk } : {}),
    ...patch,
  };
  target.shell.services.get('activeRow').set(row);
  return { setValue, setValues };
}

async function openPanel(target: TestApp): Promise<HTMLElement> {
  await target.shell.commands.run('rowDetail.toggle', undefined, 'api');
  return waitFor('rowDetail.panel', 15_000);
}

const editor = <T extends HTMLElement = HTMLTextAreaElement>(key: string): T | null =>
  byTestId(`rowDetail.field.${key}.value`) as T | null;
const text = (id: string): string => byTestId(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

async function typeInto(el: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  el.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
}

describe('bulk mode', () => {
  it('counts the rows and those left out', async () => {
    app = await mount();
    publish(app, fakeBulk(MIXED, { skipped: { deleted: 2, overLimit: 0 } }).bulk);
    await openPanel(app);
    expect(text('rowDetail.bulk.count')).toBe('Editing 12 rows');
    expect(text('rowDetail.bulk.deleted')).toBe('(2 marked for deletion are left out)');
    expect(byTestId('rowDetail.row')).toBeNull();
  });

  it('shows "(multiple values)" with an indeterminate NULL, and a shared value as it is', async () => {
    app = await mount();
    publish(app, fakeBulk({ ...MIXED, status: { same: false } }).bulk);
    await openPanel(app);
    expect(editor('status')?.value).toBe('');
    expect(editor('status')?.getAttribute('placeholder')).toBe('(multiple values)');
    expect(byTestId('rowDetail.field.status.null')?.getAttribute('data-state')).toBe('indeterminate');
    expect(editor('archived')?.getAttribute('role')).toBe('switch');
    expect(byTestId('rowDetail.field.archived.null')?.getAttribute('data-state')).toBe('unchecked');
  });

  it('shows a value every row shares, and NULL when they all are', async () => {
    app = await mount();
    publish(
      app,
      fakeBulk({ ...MIXED, status: { same: true, value: 'paid' }, email: { same: true, value: null } }).bulk,
    );
    await openPanel(app);
    expect(editor('status')?.value).toBe('paid');
    expect(byTestId('rowDetail.field.email.null')?.getAttribute('data-state')).toBe('checked');
  });

  it('makes unique columns read-only with the reason, and leaves generated ones read-only', async () => {
    app = await mount();
    publish(app, fakeBulk(MIXED).bulk);
    await openPanel(app);
    expect(text('rowDetail.field.email.unique')).toBe('unique: one value per row');
    expect(editor('email')?.readOnly).toBe(true);
    expect(byTestId('rowDetail.field.email.null')?.hasAttribute('disabled')).toBe(true);
    expect(byTestId('rowDetail.field.email.default')).toBeNull();
    expect(byTestId('rowDetail.field.id.unique')).not.toBeNull();
    expect(byTestId('rowDetail.field.total.unique')).toBeNull();
    expect(byTestId('rowDetail.field.total.default')).toBeNull();
  });

  it('calls setValues once per committed field: text, switch, NULL and DEFAULT', async () => {
    app = await mount();
    const { bulk, setValues } = fakeBulk(MIXED);
    const row = publish(app, bulk);
    await openPanel(app);
    await typeInto(editor('status')!, 'shipped');
    expect(setValues).toHaveBeenCalledTimes(1);
    expect(setValues).toHaveBeenLastCalledWith({ status: 'shipped' });
    editor<HTMLElement>('archived')?.click();
    await settle();
    expect(setValues).toHaveBeenLastCalledWith({ archived: true });
    byTestId('rowDetail.field.status.null')?.click();
    await settle();
    expect(setValues).toHaveBeenLastCalledWith({ status: null });
    byTestId('rowDetail.field.archived.default')?.click();
    await settle();
    expect(setValues).toHaveBeenLastCalledWith({ archived: { $default: true } });
    expect(setValues).toHaveBeenCalledTimes(4);
    expect(row.setValue).not.toHaveBeenCalled();
  });

  it('waits for a value when NULL is turned off with every row NULL on a non-text kind', async () => {
    app = await mount();
    const { bulk, setValues } = fakeBulk({ ...MIXED, total: { same: true, value: null } });
    publish(app, bulk, { columns: COLUMNS.map((c) => (c.key === 'total' ? { ...c, editable: true } : c)) });
    await openPanel(app);
    expect(byTestId('rowDetail.field.total.null')?.getAttribute('data-state')).toBe('checked');
    expect(editor<HTMLInputElement>('total')).toBeNull();
    byTestId('rowDetail.field.total.null')?.click();
    await settle();
    expect(setValues).not.toHaveBeenCalled();
    expect(editor<HTMLInputElement>('total')).not.toBeNull();
  });

  it('is read-only over the limit, and says so', async () => {
    app = await mount();
    const { bulk } = fakeBulk(MIXED, {
      rows: Array.from({ length: 10_000 }, (_, i) => i),
      skipped: { deleted: 0, overLimit: 2_000 },
    });
    publish(app, bulk);
    await openPanel(app);
    expect(text('rowDetail.bulk.overLimit')).toBe('Select at most 10,000 rows to edit them together');
    expect(editor('status')?.readOnly).toBe(true);
    expect(byTestId('rowDetail.field.status.default')).toBeNull();
  });

  it('discards an edit begun before the selection changed, and resets the field', async () => {
    app = await mount();
    const first = fakeBulk(MIXED, { rows: [0, 1] });
    publish(app, first.bulk);
    await openPanel(app);
    const field = editor('status')!;
    field.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    const second = fakeBulk({ ...MIXED, status: { same: true, value: 'paid' } }, { rows: [0, 1, 2] });
    publish(app, second.bulk);
    await settle();
    field.value = 'retargeted?';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(first.setValues).not.toHaveBeenCalled();
    expect(second.setValues).not.toHaveBeenCalled();
    expect(editor('status')?.value).toBe('paid');
    // Republished with the same rows (after a staged change): the edit still lands.
    const again = fakeBulk(MIXED, { rows: [0, 1, 2] });
    publish(app, again.bulk);
    await settle();
    await typeInto(editor('status')!, 'kept');
    expect(again.setValues).toHaveBeenCalledWith({ status: 'kept' });
  });

  it('sends a foreign-key pick to every row', async () => {
    app = await mount();
    const { bulk, setValues } = fakeBulk(MIXED);
    const customers: ForeignKeyLookup = {
      target: { connectionId: 'c1', database: 'main', schema: null, name: 'customers', kind: 'table' },
      columns: ['status'],
      displayColumns: [],
      displayColumn: () => null,
      setDisplayColumn: () => undefined,
      search: () => Promise.resolve([{ values: { status: 42 }, label: null }]),
    };
    const row = publish(app, bulk, { foreignKeyLookup: (key) => (key === 'status' ? customers : null) });
    await openPanel(app);
    (await waitFor('rowDetail.pick.status')).click();
    await settle();
    const option = await waitFor('foreignKeys.picker.option.0');
    option.click();
    await settle();
    expect(setValues).toHaveBeenCalledWith({ status: 42 });
    expect(row.setValues).not.toHaveBeenCalled();
  });
});

describe('a composite foreign key with a unique column', () => {
  it('offers no Pick… in bulk mode, so a pick never fills only part of the key', async () => {
    app = await mount();
    const tenants: ForeignKeyLookup = {
      target: { connectionId: 'c1', database: 'main', schema: null, name: 'customers', kind: 'table' },
      columns: ['id', 'status'],
      displayColumns: [],
      displayColumn: () => null,
      setDisplayColumn: () => undefined,
      search: () => Promise.resolve([]),
    };
    publish(app, fakeBulk(MIXED).bulk, { foreignKeyLookup: (key) => (key === 'status' ? tenants : null) });
    await openPanel(app);
    await settle();
    expect(editor('status')).not.toBeNull();
    expect(byTestId('rowDetail.pick.status')).toBeNull();
  });
});

describe('single-row mode', () => {
  it('has Set DEFAULT on editable fields', async () => {
    app = await mount();
    const row = publish(app, undefined);
    await openPanel(app);
    byTestId('rowDetail.field.status.default')?.click();
    await settle();
    expect(row.setValue).toHaveBeenCalledWith('status', { $default: true });
    expect(byTestId('rowDetail.field.total.default')).toBeNull();
  });
});

describe('rowDetail.show', () => {
  it('opens the panel and focuses the first editable field', async () => {
    app = await mount();
    publish(app, fakeBulk(MIXED).bulk);
    await app.shell.commands.run('rowDetail.show', undefined, 'api');
    await waitFor('rowDetail.panel', 15_000);
    await settle();
    await vi.waitFor(() => expect(document.activeElement).toBe(editor('status')));
    expect(app.shell.featureContext.panels.active('right')).toBe('rowDetail');
    // Run again with the panel open: it stays open.
    await app.shell.commands.run('rowDetail.show', undefined, 'api');
    expect(app.shell.featureContext.panels.active('right')).toBe('rowDetail');
  });
});
