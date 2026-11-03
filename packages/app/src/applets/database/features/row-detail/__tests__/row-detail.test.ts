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
import type { ActiveRow } from '#app/shell/types';
import rowDetail from '../feature';
import catalog from '../locales/en.json';

// The row detail panel (WP 2.2 item 9, DATA-8, acceptance criterion 6): the active row of any grid, one field per
// column, editors by kind, JSON validation, binary saved to a file, large values loaded in full.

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

function publish(
  target: TestApp,
  row: Partial<ActiveRow> & Pick<ActiveRow, 'columns' | 'values'>,
): ActiveRow {
  const value: ActiveRow = {
    source: 'table',
    tabId: 't1',
    resultId: null,
    rowIndex: 0,
    editable: true,
    ...row,
  };
  target.shell.services.get('activeRow').set(value);
  return value;
}

async function openPanel(target: TestApp): Promise<HTMLElement> {
  await target.shell.commands.run('rowDetail.toggle', undefined, 'api');
  return waitFor('rowDetail.panel', 15_000);
}

const field = (key: string): HTMLElement | null => byTestId(`rowDetail.field.${key}`);
const editor = <T extends HTMLElement = HTMLInputElement>(key: string): T | null =>
  byTestId(`rowDetail.field.${key}.value`) as T | null;

async function typeInto(el: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.dispatchEvent(new FocusEvent('blur'));
  await settle();
}

describe('row detail', () => {
  it('toggles the right panel and shows an empty state without an active row', async () => {
    app = await mount();
    await openPanel(app);
    expect(app.shell.featureContext.panels.active('right')).toBe('rowDetail');
    expect(byTestId('rowDetail.empty')).not.toBeNull();
    await app.shell.commands.run('rowDetail.toggle', undefined, 'api');
    expect(app.shell.featureContext.panels.active('right')).toBeNull();
  });

  it('shows one field per column with its type, NULL toggle and an editor for its kind', async () => {
    app = await mount();
    const columns = [
      col('note', 'text'),
      col('meta', 'json'),
      col('qty', 'number'),
      col('price', 'decimal'),
      col('active', 'boolean'),
      col('status', 'enum', { enumValues: ['new', 'paid'] }),
      col('gone', 'text'),
    ];
    publish(app, {
      columns,
      values: [
        'line 1\nline 2',
        { $t: 'json', v: '{"a":1}' },
        3,
        { $t: 'decimal', v: '1.50' },
        true,
        'paid',
        null,
      ],
    });
    await openPanel(app);
    for (const c of columns) expect(field(c.key), c.key).not.toBeNull();
    expect(byTestId('rowDetail.field.note.type')?.textContent).toContain('text');
    expect(editor<HTMLTextAreaElement>('note')?.tagName).toBe('TEXTAREA');
    expect(editor<HTMLTextAreaElement>('note')?.value).toBe('line 1\nline 2');
    expect(editor<HTMLTextAreaElement>('meta')?.value).toBe('{\n  "a": 1\n}');
    expect(editor('qty')?.getAttribute('inputmode')).toBe('decimal');
    expect(editor('price')?.value).toBe('1.50');
    expect(editor('active')?.getAttribute('role')).toBe('switch');
    expect(editor<HTMLSelectElement>('status')?.tagName).toBe('SELECT');
    expect(byTestId('rowDetail.field.gone.null')?.getAttribute('data-state')).toBe('checked');
  });

  it('stages edits through setValue, validates JSON, and toggles NULL', async () => {
    app = await mount();
    const setValue = vi.fn<(key: string, value: EditValue) => void>();
    publish(app, {
      columns: [col('note', 'text'), col('meta', 'json'), col('qty', 'number', { nullable: false })],
      values: ['a', { $t: 'json', v: '{}' }, 1],
      setValue,
    });
    await openPanel(app);
    await typeInto(editor<HTMLTextAreaElement>('note')!, 'changed');
    expect(setValue).toHaveBeenLastCalledWith('note', 'changed');
    await typeInto(editor<HTMLTextAreaElement>('meta')!, '{"b":');
    expect(byTestId('rowDetail.field.meta.error')).not.toBeNull();
    expect(setValue).not.toHaveBeenCalledWith('meta', expect.anything());
    await typeInto(editor<HTMLTextAreaElement>('meta')!, '{"b": 2}');
    expect(byTestId('rowDetail.field.meta.error')).toBeNull();
    expect(setValue).toHaveBeenLastCalledWith('meta', { $t: 'json', v: '{"b": 2}' });
    await typeInto(editor('qty')!, '12345678901234567890');
    expect(setValue).toHaveBeenLastCalledWith('qty', { $t: 'bigint', v: '12345678901234567890' });
    (byTestId('rowDetail.field.note.null') as HTMLElement).click();
    await settle();
    expect(setValue).toHaveBeenLastCalledWith('note', null);
    expect(byTestId('rowDetail.field.qty.null')?.hasAttribute('disabled')).toBe(true);
  });

  it('never reformats JSON it cannot round-trip exactly', async () => {
    app = await mount();
    publish(app, {
      columns: [col('meta', 'json')],
      values: [{ $t: 'json', v: '{"id": 9007199254740993, "n": 1.0}' }],
    });
    await openPanel(app);
    expect(editor<HTMLTextAreaElement>('meta')?.value).toBe('{"id": 9007199254740993, "n": 1.0}');
  });

  it('is read-only when the row is not editable', async () => {
    app = await mount();
    publish(app, { columns: [col('note', 'text')], values: ['a'], editable: false });
    await openPanel(app);
    expect(editor<HTMLTextAreaElement>('note')?.readOnly).toBe(true);
    expect(byTestId('rowDetail.field.note.null')?.hasAttribute('disabled')).toBe(true);
  });

  it('shows binary size and hex, and saves it to a file with results.saveCell', async () => {
    app = await mount();
    const ref = {
      connectionId: CONNECTION_IDS.localSqlite,
      database: 'main',
      schema: null,
      name: 'product_images',
      kind: 'table' as const,
    };
    const page = await app.shell.core.client.table.page({
      ref,
      filters: null,
      sort: [],
      offset: 0,
      limit: 5,
    });
    const index = page.result.columns.findIndex((c) => c.name === 'thumbnail');
    const value = page.rows[0]?.[index] as CellValue;
    publish(app, {
      resultId: page.result.resultId,
      columns: page.result.columns.map((c) => col(c.name, c.kind)),
      values: page.rows[0] ?? [],
    });
    const saveFile = vi
      .spyOn(app.shell.featureContext.platform, 'saveFile')
      .mockResolvedValue('/tmp/thumbnail.bin');
    await openPanel(app);
    expect(byTestId('rowDetail.field.thumbnail.size')?.textContent).toContain('2,048 bytes');
    expect(byTestId('rowDetail.field.thumbnail.hex')?.textContent?.replace(/\s/g, '')).toContain(
      typeof value === 'object' && value !== null && value.$t === 'binary' ? value.hex.slice(0, 16) : 'none',
    );
    expect(byTestId('rowDetail.field.thumbnail.hint')).toBeNull();
    (byTestId('rowDetail.field.thumbnail.save') as HTMLElement).click();
    await settle(50);
    expect(app.mock.state.files.has('/tmp/thumbnail.bin')).toBe(true);
    expect(saveFile).toHaveBeenCalledWith(expect.objectContaining({ grant: true }));
  });

  it('loads a large value in full with results.cell', async () => {
    app = await mount();
    const ref = {
      connectionId: CONNECTION_IDS.localSqlite,
      database: 'main',
      schema: null,
      name: 'countries',
      kind: 'table' as const,
    };
    const page = await app.shell.core.client.table.page({
      ref,
      filters: null,
      sort: [],
      offset: 0,
      limit: 5,
    });
    const full = page.rows[0]?.[1] as string;
    publish(app, {
      resultId: page.result.resultId,
      columns: [col('code', 'text'), col('name', 'text')],
      values: [
        page.rows[0]?.[0] ?? null,
        { $t: 'large', kind: 'text', size: 300_000, preview: full.slice(0, 2) },
      ],
    });
    await openPanel(app);
    expect(byTestId('rowDetail.field.name.large')).not.toBeNull();
    expect(byTestId('rowDetail.field.name.hint')).toBeNull();
    (byTestId('rowDetail.field.name.load') as HTMLElement).click();
    await settle(50);
    expect(editor<HTMLTextAreaElement>('name')?.value).toBe(full);
  });

  // The owner says where the stored result holds the row (`stored`): a query result shows rows one place up after a
  // delete, and a sort or filter shows a derived result. Load and Save read there, not at the shown position.
  it('loads and saves the row where the owner says the stored result holds it', async () => {
    app = await mount();
    const page = async (name: string) =>
      app?.shell.core.client.table.page({
        ref: {
          connectionId: CONNECTION_IDS.localSqlite,
          database: 'main',
          schema: null,
          name,
          kind: 'table',
        },
        filters: null,
        sort: [],
        offset: 0,
        limit: 5,
      });
    const countries = await page('countries');
    const full = countries?.rows[3]?.[1] as string;
    expect(full).not.toBe(countries?.rows[2]?.[1]);
    publish(app, {
      source: 'result',
      resultId: 'shown',
      rowIndex: 2,
      stored: { resultId: countries?.result.resultId ?? '', row: 3 },
      columns: [col('code', 'text'), col('name', 'text')],
      values: [countries?.rows[3]?.[0] ?? null, { $t: 'large', kind: 'text', size: 300_000, preview: 'ab' }],
    });
    await openPanel(app);
    (byTestId('rowDetail.field.name.load') as HTMLElement).click();
    await settle(50);
    expect(editor<HTMLTextAreaElement>('name')?.value).toBe(full);

    const images = await page('product_images');
    const resultId = images?.result.resultId ?? '';
    const column = images?.result.columns.findIndex((c) => c.name === 'thumbnail') ?? -1;
    const saveCell = app.shell.core.client.results.saveCell;
    await saveCell({ resultId, row: 3, column, filePath: '/tmp/row3.bin' });
    await saveCell({ resultId, row: 2, column, filePath: '/tmp/row2.bin' });
    const files = app.mock.state.files;
    expect(files.get('/tmp/row3.bin')).not.toBe(files.get('/tmp/row2.bin'));
    publish(app, {
      source: 'result',
      resultId: 'shown',
      rowIndex: 2,
      stored: { resultId, row: 3 },
      columns: images?.result.columns.map((c) => col(c.name, c.kind)) ?? [],
      values: images?.rows[3] ?? [],
    });
    vi.spyOn(app.shell.featureContext.platform, 'saveFile').mockResolvedValue('/tmp/thumbnail.bin');
    await settle();
    (byTestId('rowDetail.field.thumbnail.save') as HTMLElement).click();
    await settle(50);
    expect(files.get('/tmp/thumbnail.bin')).toBe(files.get('/tmp/row3.bin'));
  });

  it('says why Load and Save are disabled for a row not in a result, and drops the reason once it is', async () => {
    app = await mount();
    const values: CellValue[] = [
      { $t: 'large', kind: 'text', size: 300_000, preview: 'ab' },
      { $t: 'binary', size: 2, hex: '0102' },
      'NZ',
    ];
    const row = {
      columns: [col('name', 'text'), col('thumbnail', 'binary'), col('code', 'text', { nullable: false })],
      values,
    };
    publish(app, { ...row, resultId: null });
    await openPanel(app);
    const reason = 'Commit this new row first';
    expect(byTestId('rowDetail.field.name.load')?.hasAttribute('disabled')).toBe(true);
    expect(byTestId('rowDetail.field.name.load.reason')?.textContent?.trim()).toBe(reason);
    expect(byTestId('rowDetail.field.thumbnail.save')?.hasAttribute('disabled')).toBe(true);
    expect(byTestId('rowDetail.field.thumbnail.save.reason')?.textContent?.trim()).toBe(reason);
    expect(byTestId('rowDetail.field.code.null.reason')?.getAttribute('title')).toBe(
      "This column can't be NULL",
    );
    expect(byTestId('rowDetail.field.name.null.reason')?.hasAttribute('title')).toBe(false);
    publish(app, { ...row, resultId: 'r1' });
    await settle();
    expect(byTestId('rowDetail.field.name.load')?.hasAttribute('disabled')).toBe(false);
    expect(byTestId('rowDetail.field.name.load.reason')).toBeNull();
    expect(byTestId('rowDetail.field.thumbnail.save.reason')).toBeNull();
  });

  // A row a commit changed is laid over the stored result, which still holds its old values (`stored: null`):
  // results.cell and results.saveCell would read those, so the panel offers neither and says how to get them.
  it('offers no Load or Save for a row a commit changed, and says to run the query again', async () => {
    app = await mount();
    publish(app, {
      source: 'result',
      resultId: 'r1',
      stored: null,
      columns: [col('name', 'text'), col('thumbnail', 'binary'), col('code', 'text')],
      values: [
        { $t: 'large', kind: 'text', size: 300_000, preview: 'ab' },
        { $t: 'binary', size: 2048, hex: '0102' },
        'NZ',
      ],
    });
    await openPanel(app);
    const hint = catalog.rowDetail.field.rerun;
    expect(byTestId('rowDetail.field.name.large')).not.toBeNull();
    expect(byTestId('rowDetail.field.name.load')).toBeNull();
    expect(byTestId('rowDetail.field.name.hint')?.textContent?.trim()).toBe(hint);
    expect(byTestId('rowDetail.field.thumbnail.hex')?.textContent?.replace(/\s/g, '')).toBe('0102');
    expect(byTestId('rowDetail.field.thumbnail.save')).toBeNull();
    expect(byTestId('rowDetail.field.thumbnail.hint')?.textContent?.trim()).toBe(hint);
    // A value that isn't a preview shows as it is.
    expect(editor<HTMLTextAreaElement>('code')?.value).toBe('NZ');
    expect(byTestId('rowDetail.field.code.hint')).toBeNull();
  });
});
