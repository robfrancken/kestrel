import type { ExportSource, ObjectRef } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';

import { confirmingVariants } from '#app/shared/components/__tests__/buttons';
import catalog from '../locales/en.json';
import { useJobsStore } from '../stores/jobs';
import {
  byTestId,
  checked,
  click,
  CONNECTION_IDS,
  mountTransfer,
  paramsOf,
  run,
  settle,
  text,
  type,
  waitFor,
  watchRequests,
  type TestApp,
} from './helpers';
import { off } from '#app/shell/__tests__/tooltip';

// WP 2.5 item 6: the export dialog (source summary, format, options per format, save-to picker, start → job).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const conn = CONNECTION_IDS.prodEu;
const ref = (name: string): ObjectRef => ({
  connectionId: conn,
  database: 'shop',
  schema: 'public',
  name,
  kind: 'table',
});
const tableSource: ExportSource = {
  kind: 'table',
  ref: ref('orders'),
  filters: {
    type: 'group',
    id: 'g',
    enabled: true,
    op: 'and',
    items: [
      { type: 'condition', id: 'c1', enabled: true, column: 'status', operator: 'eq', value: 'paid' },
      { type: 'condition', id: 'c2', enabled: false, column: 'total', operator: 'gt', value: 10 },
    ],
  },
  sort: [{ column: 'created_at', direction: 'desc' }],
};

async function openExport(source: ExportSource): Promise<TestApp> {
  app = await mountTransfer(conn);
  void run(app, 'transfer.export', { source });
  await waitFor('transfer.export.dialog');
  return app;
}

describe('export dialog: source summary', () => {
  it('names a table with its filters and sort', async () => {
    await openExport(tableSource);
    const summary = text('transfer.export.source');
    expect(summary).toContain('public.orders');
    expect(summary).toContain('1 filter');
    expect(summary).toContain('created_at');
  });

  it('lists several tables', async () => {
    await openExport({ kind: 'tables', refs: [ref('orders'), ref('customers'), ref('products')] });
    const summary = text('transfer.export.source');
    expect(summary).toContain('3 tables');
    expect(summary).toContain('customers');
  });

  it('shows the start of a query', async () => {
    await openExport({ kind: 'query', connectionId: conn, database: null, sql: 'SELECT * FROM orders' });
    expect(text('transfer.export.source')).toContain('SELECT * FROM orders');
  });

  it('names a result', async () => {
    await openExport({ kind: 'result', resultId: 'r1' });
    expect(text('transfer.export.source')).toContain('result');
    expect(byTestId('transfer.export.committed')).toBeNull();
  });

  // A query result with commits laid over it exports its stored rows, which are from before the commits (ROB-123).
  it('warns that a result with changes saved since the query ran exports it without them, and still exports', async () => {
    app = await mountTransfer(conn);
    void run(app, 'transfer.export', { source: { kind: 'result', resultId: 'r1' }, committed: true });
    await waitFor('transfer.export.dialog');
    expect(text('transfer.export.committed')).toBe(catalog.transfer.export.committed);
    const calls = watchRequests(app);
    await type('transfer.export.path', '/tmp/result.csv');
    await click('transfer.export.start');
    await settle(20);
    const [params] = paramsOf(calls, 'transfer.export');
    expect(params).toMatchObject({ source: { kind: 'result', resultId: 'r1' }, filePath: '/tmp/result.csv' });
    expect((params as { source: object }).source).toEqual({ kind: 'result', resultId: 'r1' });
  });
});

describe('export dialog: footer', () => {
  it('has exactly one default button (start); Cancel is secondary (#735)', async () => {
    await openExport(tableSource);
    expect(confirmingVariants(byTestId('transfer.export.dialog'))).toEqual(['default']);
    expect(byTestId('transfer.export.start')?.getAttribute('data-variant')).toBe('default');
    expect(byTestId('transfer.export.cancel')?.getAttribute('data-variant')).toBe('secondary');
  });
});

describe('export dialog: disabled reason', () => {
  it('says why Export is disabled, and drops the reason once a file is chosen', async () => {
    await openExport(tableSource);
    expect(text('transfer.export.disabledReason')).toBe('Choose where to save the export first');
    await type('transfer.export.path', '/tmp/orders.csv');
    expect(byTestId('transfer.export.disabledReason')).toBeNull();
    expect(off('transfer.export.start')).toBe(false);
  });
});

describe('export dialog: options per format', () => {
  it('shows the CSV options by default, with a header and comma delimiter', async () => {
    await openExport(tableSource);
    for (const id of ['delimiter', 'quote', 'escape', 'nullText', 'lineEnding']) {
      expect(byTestId(`transfer.export.csv.${id}`)).not.toBeNull();
    }
    expect(checked('transfer.export.csv.header')).toBe('true');
    expect(checked('transfer.export.csv.bom')).toBe('false');
    expect((byTestId('transfer.export.csv.delimiter') as HTMLSelectElement).value).toBe(',');
  });

  it('offers the formats as picks in a radio group, CSV first (UI-27, board NebExport)', async () => {
    await openExport(tableSource);
    expect(byTestId('transfer.export.format')?.getAttribute('role')).toBe('radiogroup');
    // Short names, as Add a database's engine cards; the longer description is each card's tooltip.
    expect(byTestId('transfer.export.format.ndjson')?.textContent?.trim()).toBe('NDJSON');
    expect(byTestId('transfer.export.format.sql')?.textContent?.trim()).toBe('SQL');
    expect(checked('transfer.export.format.csv')).toBe('true');
    await click('transfer.export.format.json');
    expect(checked('transfer.export.format.json')).toBe('true');
    expect(checked('transfer.export.format.csv')).toBe('false');
    expect(byTestId('transfer.export.csv.header')).toBeNull();
  });

  it('switches TSV to a tab delimiter', async () => {
    await openExport(tableSource);
    await click('transfer.export.format.tsv');
    expect((byTestId('transfer.export.csv.delimiter') as HTMLSelectElement).value).toBe('\t');
  });

  it('shows pretty-printing for JSON and nothing for NDJSON', async () => {
    await openExport(tableSource);
    await click('transfer.export.format.json');
    expect(byTestId('transfer.export.json.pretty')).not.toBeNull();
    expect(byTestId('transfer.export.csv.delimiter')).toBeNull();
    await click('transfer.export.format.ndjson');
    expect(byTestId('transfer.export.json.pretty')).toBeNull();
    expect(byTestId('transfer.export.ndjson.none')).not.toBeNull();
  });

  it('shows rows per INSERT, CREATE TABLE and the table name for SQL', async () => {
    await openExport(tableSource);
    await click('transfer.export.format.sql');
    expect((byTestId('transfer.export.sql.rowsPerInsert') as HTMLInputElement).value).toBe('100');
    expect(checked('transfer.export.sql.includeCreate')).toBe('false');
    expect((byTestId('transfer.export.sql.tableName') as HTMLInputElement).value).toBe('orders');
  });
});

describe('export dialog: save to', () => {
  it('asks for a file with the save dialog', async () => {
    const a = await openExport(tableSource);
    const saveFile = vi.spyOn(a.shell.platform, 'saveFile').mockResolvedValue('/tmp/orders.csv');
    await click('transfer.export.path.browse');
    // ROB-99: main grants the core the path the user picks.
    expect(saveFile).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: 'orders.csv', grant: true }),
    );
    expect((byTestId('transfer.export.path') as HTMLInputElement).value).toBe('/tmp/orders.csv');
  });

  it('asks for a directory for several tables', async () => {
    const a = await openExport({ kind: 'tables', refs: [ref('orders'), ref('customers')] });
    const openDirectory = vi.spyOn(a.shell.platform, 'openDirectory').mockResolvedValue('/tmp/out');
    const saveFile = vi.spyOn(a.shell.platform, 'saveFile');
    await click('transfer.export.path.browse');
    expect(openDirectory).toHaveBeenCalledWith(expect.objectContaining({ grant: true }));
    expect(saveFile).not.toHaveBeenCalled();
    expect((byTestId('transfer.export.path') as HTMLInputElement).value).toBe('/tmp/out');
  });

  it('takes the path only from Browse in the desktop app, and lets the browser type one', async () => {
    app = await mountTransfer(conn);
    Object.assign(app.shell.platform, { isElectron: true });
    void run(app, 'transfer.export', { source: tableSource });
    await waitFor('transfer.export.dialog');
    expect((byTestId('transfer.export.path') as HTMLInputElement).readOnly).toBe(true);
    app.unmount();
    await openExport(tableSource);
    expect((byTestId('transfer.export.path') as HTMLInputElement).readOnly).toBe(false);
  });

  it('keeps Export disabled until there is a path', async () => {
    await openExport(tableSource);
    expect(off('transfer.export.start')).toBe(true);
    await type('transfer.export.path', '/tmp/orders.csv');
    expect(off('transfer.export.start')).toBe(false);
  });
});

describe('export dialog: start', () => {
  it('calls transfer.export with the format options and hands the job to the jobs store', async () => {
    const a = await openExport(tableSource);
    const calls = watchRequests(a);
    await click('transfer.export.format.tsv');
    await click('transfer.export.csv.bom');
    await type('transfer.export.csv.nullText', 'NULL');
    await type('transfer.export.path', '/tmp/orders.tsv');
    await click('transfer.export.start');
    await settle(20);
    const [params] = paramsOf(calls, 'transfer.export');
    expect(params).toEqual({
      source: tableSource,
      format: 'tsv',
      filePath: '/tmp/orders.tsv',
      options: {
        delimiter: '\t',
        quote: '"',
        escape: '"',
        header: true,
        nullText: 'NULL',
        lineEnding: 'lf',
        bom: true,
      },
    });
    expect(byTestId('transfer.export.dialog')).toBeNull();
    const jobs = useJobsStore();
    expect(jobs.jobs.some((j) => j.kind === 'export' && j.title.includes('/tmp/orders.tsv'))).toBe(true);
  });

  // #79: a source held in reactive state (the table browser's filters) still crosses the message port.
  it('sends params that can be structured-cloned when the source is reactive', async () => {
    const a = await openExport(reactive(structuredClone(tableSource)));
    const calls = watchRequests(a);
    await type('transfer.export.path', '/tmp/orders.csv');
    await click('transfer.export.start');
    await settle(20);
    const [params] = paramsOf(calls, 'transfer.export');
    expect(() => structuredClone(params)).not.toThrow();
    expect(params).toMatchObject({ source: tableSource });
  });

  // #80: one table name for several tables wrote every file's INSERTs into "export".
  it("lets each table's SQL file insert into that table when several are exported", async () => {
    const a = await openExport({ kind: 'tables', refs: [ref('orders'), ref('customers')] });
    const calls = watchRequests(a);
    await click('transfer.export.format.sql');
    expect(byTestId('transfer.export.sql.tableName')).toBeNull();
    await type('transfer.export.path', '/tmp/out');
    await click('transfer.export.start');
    await settle(20);
    const [params] = paramsOf(calls, 'transfer.export') as { options: Record<string, unknown> }[];
    expect(params?.options).not.toHaveProperty('sqlTableName');
  });

  it('sends only the SQL options for SQL', async () => {
    const a = await openExport(tableSource);
    const calls = watchRequests(a);
    await click('transfer.export.format.sql');
    await type('transfer.export.sql.rowsPerInsert', '500');
    await click('transfer.export.sql.includeCreate');
    await type('transfer.export.sql.tableName', 'orders_copy');
    await type('transfer.export.path', '/tmp/orders.sql');
    await click('transfer.export.start');
    await settle(20);
    const [params] = paramsOf(calls, 'transfer.export') as { options: unknown }[];
    expect(params?.options).toEqual({
      sqlRowsPerInsert: 500,
      sqlIncludeCreate: true,
      sqlTableName: 'orders_copy',
    });
  });

  it('shows the error and stays open when the core rejects the export', async () => {
    await openExport({ kind: 'result', resultId: 'no-such-result' });
    await type('transfer.export.path', '/tmp/x.csv');
    await click('transfer.export.start');
    await settle(20);
    expect(byTestId('transfer.export.dialog')).not.toBeNull();
    expect(byTestId('transfer.export.error')).not.toBeNull();
  });

  it('closes on Cancel without exporting', async () => {
    const a = await openExport(tableSource);
    const calls = watchRequests(a);
    await click('transfer.export.cancel');
    await settle(20);
    expect(byTestId('transfer.export.dialog')).toBeNull();
    expect(paramsOf(calls, 'transfer.export')).toHaveLength(0);
  });
});
