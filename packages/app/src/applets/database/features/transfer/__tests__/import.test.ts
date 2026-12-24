import { DEFAULT_SAFE_MODE_LEVELS, type ConfirmationRequired, type ObjectRef } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useConnectionsStore } from '#app/shell/stores/connections';
import { useJobsStore } from '../stores/jobs';
import {
  all,
  byTestId,
  checked,
  click,
  CONNECTION_IDS,
  mountTransfer,
  overrideCore,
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

// WP 2.5 item 6: the CSV import wizard: file → preview → target → mapping → options → confirm → job (acceptance
// criterion 7: prod-eu asks, readOnly explains the rejection).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const customers: ObjectRef = {
  connectionId: CONNECTION_IDS.prodEu,
  database: 'shop',
  schema: 'public',
  name: 'customers',
  kind: 'table',
};

type Confirm = (request: ConfirmationRequired & { origin: string }) => Promise<boolean>;

/** Replaces executionConfirm with a recorder that answers `answer`. */
function answerConfirm(a: TestApp, answer: boolean): ReturnType<typeof vi.fn<Confirm>> {
  const confirm = vi.fn<Confirm>(() => Promise.resolve(answer));
  a.shell.featureContext.services.register('executionConfirm', { confirm });
  return confirm;
}

async function openWizard(
  connectionId: string,
  ref?: ObjectRef,
  prepare: (a: TestApp) => void = () => undefined,
): Promise<TestApp> {
  app = await mountTransfer(connectionId);
  prepare(app);
  void run(app, 'transfer.importCsv', ref ? { ref } : {});
  await waitFor('transfer.import.page');
  return app;
}

async function toPreview(): Promise<void> {
  await type('transfer.import.file', '/data/people.csv');
  await click('transfer.import.next');
  await waitFor('transfer.import.preview');
  await settle(10);
}

const value = (id: string): string =>
  (byTestId(id) as HTMLInputElement | HTMLSelectElement | null)?.value ?? '';

describe('import wizard: file and preview', () => {
  it('starts on the file step and needs a path to continue', async () => {
    await openWizard(CONNECTION_IDS.prodEu);
    expect(byTestId('transfer.import.stage.file')?.getAttribute('aria-current')).toBe('step');
    // UI-27 (board NebImport): the steps run across a card; no header tile, as a tool page isn't an object (UI design
    // pass, "Icon tiles").
    expect(byTestId('transfer.import.step')?.closest('[data-slot="card"]')).not.toBeNull();
    expect(byTestId('transfer.import.page')?.querySelector('[data-slot="icon-tile"]')).toBeNull();
    expect(off('transfer.import.next')).toBe(true);
    await type('transfer.import.file', '/data/people.csv');
    expect(off('transfer.import.next')).toBe(false);
  });

  it('says why Next is disabled, and drops the reason once a file is chosen', async () => {
    await openWizard(CONNECTION_IDS.prodEu);
    expect(text('transfer.import.disabledReason')).toBe('Choose a CSV file first');
    await type('transfer.import.file', '/data/people.csv');
    expect(byTestId('transfer.import.disabledReason')).toBeNull();
  });

  it('picks the file through the open dialog', async () => {
    const a = await openWizard(CONNECTION_IDS.prodEu);
    const openFile = vi.spyOn(a.shell.platform, 'openFile').mockResolvedValue(['/data/picked.csv']);
    await click('transfer.import.file.browse');
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({ grant: true }));
    expect(value('transfer.import.file')).toBe('/data/picked.csv');
  });

  it('previews with the connection engine, showing the detected format and the first rows', async () => {
    const a = await openWizard(CONNECTION_IDS.prodEu);
    const calls = watchRequests(a);
    await toPreview();
    expect(paramsOf(calls, 'transfer.csvPreview')[0]).toMatchObject({
      filePath: '/data/people.csv',
      targetEngine: 'postgres',
    });
    expect(text('transfer.import.detected')).toContain('Detected UTF-8,');
    expect(all('transfer.import.sample.row').length).toBeGreaterThan(0);
    expect(text('transfer.import.sample.head')).toContain('email');
    expect(text('transfer.import.estimate')).toContain('1,200');
  });

  it('previews again with the encoding, delimiter and header the user picks', async () => {
    const a = await openWizard(CONNECTION_IDS.prodEu);
    const calls = watchRequests(a);
    await toPreview();
    await type('transfer.import.encoding', 'latin1');
    await type('transfer.import.delimiter', ';');
    await type('transfer.import.header', 'no');
    await settle(10);
    const last = paramsOf(calls, 'transfer.csvPreview').at(-1);
    expect(last).toMatchObject({ options: { encoding: 'latin1', delimiter: ';', header: false } });
  });
});

describe('import wizard: target and mapping', () => {
  it('suggests a new table with the inferred definition, editable', async () => {
    await openWizard(CONNECTION_IDS.prodEu);
    await toPreview();
    await click('transfer.import.next');
    await waitFor('transfer.import.target');
    expect(checked('transfer.import.target.new')).toBe('true');
    expect(value('transfer.import.new.name')).toBe('people');
    expect(value('transfer.import.new.column.3.name')).toBe('signed_up');
    expect(value('transfer.import.new.column.3.type')).toBe('date');
    await type('transfer.import.new.column.3.type', 'timestamp');
    await type('transfer.import.new.column.1.name', 'full_name');
    expect(value('transfer.import.new.column.3.type')).toBe('timestamp');
  });

  it('says why Next is disabled while the new table has no name', async () => {
    await openWizard(CONNECTION_IDS.prodEu);
    await toPreview();
    await click('transfer.import.next');
    await waitFor('transfer.import.target');
    expect(byTestId('transfer.import.disabledReason')).toBeNull();
    await type('transfer.import.new.name', '');
    expect(text('transfer.import.disabledReason')).toBe('Name the new table first');
    expect(off('transfer.import.next')).toBe(true);
  });

  it('says why Existing table is disabled when there are no tables, and not once there are', async () => {
    let restore = (): void => undefined;
    await openWizard(CONNECTION_IDS.prodEu, undefined, (a) => {
      restore = overrideCore(a, { 'schema.objects': () => [] });
    });
    await toPreview();
    await click('transfer.import.next');
    await waitFor('transfer.import.target');
    expect(text('transfer.import.target.existing.reason')).toBe(
      'This database has no tables to import into yet',
    );
    restore();
    await click('transfer.import.back');
    await click('transfer.import.next');
    await waitFor('transfer.import.target');
    await settle(10);
    expect(byTestId('transfer.import.target.existing.reason')).toBeNull();
  });

  it('starts on the existing table the command was given, and maps columns by name', async () => {
    await openWizard(CONNECTION_IDS.prodEu, customers);
    await toPreview();
    await click('transfer.import.next');
    await waitFor('transfer.import.target');
    expect(checked('transfer.import.target.existing')).toBe('true');
    expect(value('transfer.import.target.table')).toBe('customers');
    await click('transfer.import.next');
    await waitFor('transfer.import.mapping');
    await settle(10);
    expect(value('transfer.import.mapping.0')).toBe('id');
    expect(value('transfer.import.mapping.2')).toBe('email');
    // No column called "name" or "signed_up": skipped until the user maps them.
    expect(value('transfer.import.mapping.1')).toBe('');
    expect(value('transfer.import.mapping.3')).toBe('');
    // UI-27 (board NebImport): a badge says how each column was matched, and the tiles count them.
    const badge = (i: number): string =>
      byTestId(`transfer.import.mapping.${i}.how`)?.textContent?.trim() ?? '';
    expect([badge(0), badge(1), badge(2), badge(3)]).toEqual(['By name', 'Left out', 'By name', 'Left out']);
    await type('transfer.import.mapping.1', 'email');
    expect(badge(1)).toBe('You chose');
    const stat = (id: string): string =>
      byTestId(`transfer.import.stat.${id}`)
        ?.querySelector('[data-slot="stat-tile-value"]')
        ?.textContent?.trim() ?? '';
    expect(stat('matched')).toBe('4 → 3');
    expect(stat('leftOut')).toBe('1');
  });

  it('sends the edited table definition and skips unmapped columns', async () => {
    const a = await openWizard(CONNECTION_IDS.localSqlite);
    answerConfirm(a, true);
    const calls = watchRequests(a);
    await toPreview();
    await click('transfer.import.next');
    await waitFor('transfer.import.target');
    await type('transfer.import.new.name', 'people_2026');
    await type('transfer.import.new.column.3.type', 'text');
    await click('transfer.import.next');
    await waitFor('transfer.import.mapping');
    await type('transfer.import.mapping.2', '');
    await click('transfer.import.next');
    await waitFor('transfer.import.options');
    await click('transfer.import.start');
    await click('edits.review.commit');
    await settle(30);
    const [params] = paramsOf(calls, 'transfer.importCsv') as {
      target: { kind: string; table: { name: string; columns: { name: string; dataType: string }[] } };
      mapping: { source: number; target: string }[];
    }[];
    expect(params?.target.kind).toBe('new');
    expect(params?.target.table.name).toBe('people_2026');
    expect(params?.target.table.columns.map((c) => [c.name, c.dataType])).toEqual([
      ['id', 'integer'],
      ['name', 'text'],
      ['signed_up', 'text'],
    ]);
    expect(params?.mapping).toEqual([
      { source: 0, target: 'id' },
      { source: 1, target: 'name' },
      { source: 3, target: 'signed_up' },
    ]);
  });
});

describe('import wizard: options, confirmation and job', () => {
  async function toOptions(connectionId: string, prepare?: (a: TestApp) => void): Promise<TestApp> {
    const a = await openWizard(connectionId, undefined, prepare);
    await toPreview();
    await click('transfer.import.next');
    await waitFor('transfer.import.target');
    await click('transfer.import.next');
    await waitFor('transfer.import.mapping');
    await click('transfer.import.next');
    await waitFor('transfer.import.options');
    return a;
  }

  it('shows the exact SQL to review before anything runs, even at safe mode off (SAFE-5)', async () => {
    const a = await toOptions(CONNECTION_IDS.localSqlite);
    const calls = watchRequests(a);
    await click('transfer.import.start');
    await waitFor('edits.review');
    // The statements show in a read-only editor, which renders its lines a moment later.
    for (let i = 0; i < 200 && !text('edits.review.sql').includes('INSERT'); i++) await settle(10);
    expect(paramsOf(calls, 'transfer.importCsv')).toHaveLength(0);
    const sql = text('edits.review.sql');
    expect(sql).toMatch(/CREATE TABLE "people"/);
    expect(sql).toContain('INSERT INTO "people" ("id", "name", "email", "signed_up") VALUES (…)');
    await click('edits.review.commit');
    await settle(30);
    expect(paramsOf(calls, 'transfer.importCsv')).toHaveLength(1);
    expect(useJobsStore().jobs.some((j) => j.kind === 'importCsv')).toBe(true);
  });

  it('goes back to the options when the review is cancelled', async () => {
    const a = await toOptions(CONNECTION_IDS.localSqlite);
    const calls = watchRequests(a);
    await click('transfer.import.start');
    await waitFor('edits.review');
    await click('edits.review.cancel');
    expect(byTestId('edits.review')).toBeNull();
    expect(byTestId('transfer.import.options')).not.toBeNull();
    expect(paramsOf(calls, 'transfer.importCsv')).toHaveLength(0);
  });

  it('offers batch rows, a transaction and abort or skip on error', async () => {
    await toOptions(CONNECTION_IDS.localSqlite);
    expect(value('transfer.import.batchRows')).toBe('1000');
    expect(checked('transfer.import.transaction')).toBe('true');
    expect(value('transfer.import.onError')).toBe('abort');
  });

  it('says whether stopping undoes the import, following the transaction switch', async () => {
    await toOptions(CONNECTION_IDS.localSqlite);
    const abort = (): string | undefined =>
      document
        .querySelector('[data-testid="transfer.import.onError"] option[value="abort"]')
        ?.textContent?.trim();
    expect(abort()).toBe('Stop and undo the whole import');
    await click('transfer.import.transaction');
    expect(abort()).toBe('Stop (rows already imported stay)');
  });

  // WP 5.6 (plan §2.6, review focus 5): Amazon Redshift has no savepoints. Here the SQLite connection reports none.
  it('turns the transaction off while skipping bad rows on an engine without savepoints, and says why', async () => {
    const a = await toOptions(CONNECTION_IDS.localSqlite, () => {
      const connections = useConnectionsStore();
      const info = connections.infos[CONNECTION_IDS.localSqlite]!;
      connections.opened({ ...info, capabilities: { ...info.capabilities, savepoints: false } });
    });
    const calls = watchRequests(a);
    expect(checked('transfer.import.transaction')).toBe('true');
    expect(byTestId('transfer.import.transaction')?.hasAttribute('disabled')).toBe(false);
    expect(byTestId('transfer.import.noSavepoints')).toBeNull();
    await type('transfer.import.onError', 'skip');
    await settle(10);
    expect(checked('transfer.import.transaction')).toBe('false');
    expect(byTestId('transfer.import.transaction')?.hasAttribute('disabled')).toBe(true);
    expect(text('transfer.import.noSavepoints')).toBe(
      "SQLite has no savepoints, so bad rows can't be skipped inside one transaction. Import without a transaction, or stop at the first bad row.",
    );
    await click('transfer.import.start');
    await click('edits.review.commit');
    await settle(30);
    expect((paramsOf(calls, 'transfer.importCsv')[0] as { options: unknown }).options).toMatchObject({
      onError: 'skip',
      useTransaction: false,
    });
  });

  // WP 5.5 PR 6 (plan §2.12): an engine without transactions (ClickHouse) can't undo an import as a whole.
  it('offers no transaction on an engine without transactions, and imports without one', async () => {
    const a = await toOptions(CONNECTION_IDS.localSqlite, () => {
      const connections = useConnectionsStore();
      const info = connections.infos[CONNECTION_IDS.localSqlite]!;
      connections.opened({ ...info, capabilities: { ...info.capabilities, transactions: false } });
    });
    const calls = watchRequests(a);
    expect(byTestId('transfer.import.transaction')).toBeNull();
    await click('transfer.import.start');
    await click('edits.review.commit');
    await settle(30);
    expect((paramsOf(calls, 'transfer.importCsv')[0] as { options: unknown }).options).toMatchObject({
      useTransaction: false,
    });
  });

  // Review of #456: a reconnect may report other capabilities while the wizard is open.
  it('rechecks savepoints when the connection’s info changes after the wizard opens', async () => {
    await toOptions(CONNECTION_IDS.localSqlite);
    await type('transfer.import.onError', 'skip');
    await settle(10);
    expect(byTestId('transfer.import.noSavepoints')).toBeNull();
    const connections = useConnectionsStore();
    const info = connections.infos[CONNECTION_IDS.localSqlite]!;
    connections.opened({ ...info, capabilities: { ...info.capabilities, savepoints: false } });
    await settle(30);
    expect(checked('transfer.import.transaction')).toBe('false');
    expect(byTestId('transfer.import.transaction')?.hasAttribute('disabled')).toBe(true);
    expect(byTestId('transfer.import.noSavepoints')).not.toBeNull();
    connections.opened(info);
    await settle(30);
    expect(byTestId('transfer.import.noSavepoints')).toBeNull();
    expect(byTestId('transfer.import.transaction')?.hasAttribute('disabled')).toBe(false);
  });

  it('keeps the transaction switch on an engine with savepoints while skipping bad rows', async () => {
    await toOptions(CONNECTION_IDS.localSqlite);
    await type('transfer.import.onError', 'skip');
    await settle(10);
    expect(checked('transfer.import.transaction')).toBe('true');
    expect(byTestId('transfer.import.transaction')?.hasAttribute('disabled')).toBe(false);
    expect(byTestId('transfer.import.noSavepoints')).toBeNull();
  });

  it('asks through executionConfirm on prod-eu, then starts the job with the token', async () => {
    const a = await toOptions(CONNECTION_IDS.prodEu);
    const confirm = answerConfirm(a, true);
    const calls = watchRequests(a);
    await type('transfer.import.batchRows', '250');
    await type('transfer.import.onError', 'skip');
    await click('transfer.import.transaction');
    await click('transfer.import.start');
    await click('edits.review.commit');
    await settle(30);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({ origin: 'import', connectionName: 'prod-eu' });
    const sent = paramsOf(calls, 'transfer.importCsv') as {
      confirmationToken?: string;
      options: Record<string, unknown>;
    }[];
    expect(sent).toHaveLength(2);
    expect(sent[0]?.confirmationToken).toBeUndefined();
    expect(sent[1]?.confirmationToken).toBeTruthy();
    expect(sent[1]?.options).toMatchObject({ batchRows: 250, onError: 'skip', useTransaction: false });
    expect(byTestId('transfer.import.page')).toBeNull();
    expect(useJobsStore().jobs.some((j) => j.kind === 'importCsv')).toBe(true);
  });

  // Hunt 8 F5: the preview reads a file as Latin-1 when a row past its sample isn't UTF-8; the import must too.
  it('imports with the encoding the preview detected, as it does the delimiter and header', async () => {
    const a = await toOptions(CONNECTION_IDS.localSqlite, (app) => {
      const real = app.shell.featureContext.core.transfer;
      overrideCore(app, {
        'transfer.csvPreview': async (params) => ({
          ...(await real.csvPreview(params as Parameters<typeof real.csvPreview>[0])),
          encoding: 'latin1',
        }),
      });
    });
    const calls = watchRequests(a);
    await click('transfer.import.start');
    await click('edits.review.commit');
    await settle(30);
    expect((paramsOf(calls, 'transfer.importCsv')[0] as { options: unknown }).options).toMatchObject({
      encoding: 'latin1',
      delimiter: ',',
      header: true,
    });
  });

  it('starts nothing when the confirmation is declined', async () => {
    const a = await toOptions(CONNECTION_IDS.prodEu);
    answerConfirm(a, false);
    const calls = watchRequests(a);
    await click('transfer.import.start');
    await click('edits.review.commit');
    await settle(30);
    expect(paramsOf(calls, 'transfer.importCsv')).toHaveLength(1);
    expect(byTestId('transfer.import.page')).not.toBeNull();
    expect(useJobsStore().jobs.some((j) => j.kind === 'importCsv')).toBe(false);
  });

  it('explains a readOnly rejection', async () => {
    app = await mountTransfer(CONNECTION_IDS.prodEu);
    await app.shell.core.client.settings.set({
      key: 'safety.defaultLevels',
      value: { ...DEFAULT_SAFE_MODE_LEVELS, production: 'readOnly' },
    });
    void run(app, 'transfer.importCsv', {});
    await waitFor('transfer.import.page');
    const confirm = answerConfirm(app, true);
    await toPreview();
    await click('transfer.import.next');
    await click('transfer.import.next');
    await click('transfer.import.next');
    // A read-only connection refuses to preview the CREATE TABLE: the review never opens.
    await click('transfer.import.start');
    await settle(30);
    expect(byTestId('edits.review')).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
    expect(text('transfer.import.readOnly')).toContain('read-only');
    expect(byTestId('transfer.import.page')).not.toBeNull();
  });
});
