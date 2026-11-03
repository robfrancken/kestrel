import { DEFAULT_SAFE_MODE_LEVELS, type ConfirmationRequired } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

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

// WP 2.5 item 6: the run-SQL-file dialog. The core's summary (statement kinds, destructive reasons) is confirmed
// through executionConfirm; stopOnError is the user's; the job runs on in the jobs panel.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

type Confirm = (request: ConfirmationRequired & { origin: string }) => Promise<boolean>;

function answerConfirm(a: TestApp, answer: boolean): ReturnType<typeof vi.fn<Confirm>> {
  const confirm = vi.fn<Confirm>(() => Promise.resolve(answer));
  a.shell.featureContext.services.register('executionConfirm', { confirm });
  return confirm;
}

async function openDialog(connectionId: string): Promise<TestApp> {
  app = await mountTransfer(connectionId);
  void run(app, 'transfer.runSqlFile', {});
  await waitFor('transfer.sqlFile.dialog');
  return app;
}

describe('run SQL file', () => {
  it('names the connection and picks the file through the open dialog', async () => {
    const a = await openDialog(CONNECTION_IDS.prodEu);
    expect(text('transfer.sqlFile.target')).toContain('prod-eu');
    const openFile = vi.spyOn(a.shell.platform, 'openFile').mockResolvedValue(['/sql/seed.sql']);
    await click('transfer.sqlFile.path.browse');
    expect(openFile).toHaveBeenCalledWith(
      expect.objectContaining({ filters: [expect.objectContaining({ extensions: ['sql'] })], grant: true }),
    );
    expect((byTestId('transfer.sqlFile.path') as HTMLInputElement).value).toBe('/sql/seed.sql');
  });

  it('says why Run is disabled, and drops the reason once a file is chosen', async () => {
    await openDialog(CONNECTION_IDS.localSqlite);
    expect(text('transfer.sqlFile.disabledReason')).toBe('Choose a SQL file first');
    expect((byTestId('transfer.sqlFile.start') as HTMLButtonElement).disabled).toBe(true);
    await type('transfer.sqlFile.path', '/sql/seed.sql');
    expect(byTestId('transfer.sqlFile.disabledReason')).toBeNull();
    expect((byTestId('transfer.sqlFile.start') as HTMLButtonElement).disabled).toBe(false);
  });

  it('stops on the first error by default; the user can turn that off', async () => {
    const a = await openDialog(CONNECTION_IDS.localSqlite);
    const calls = watchRequests(a);
    expect(checked('transfer.sqlFile.stopOnError')).toBe('true');
    await click('transfer.sqlFile.stopOnError');
    await type('transfer.sqlFile.path', '/sql/seed.sql');
    answerConfirm(a, true);
    await click('transfer.sqlFile.start');
    await settle(30);
    expect(paramsOf(calls, 'transfer.runSqlFile')[0]).toMatchObject({
      connectionId: CONNECTION_IDS.localSqlite,
      filePath: '/sql/seed.sql',
      stopOnError: false,
    });
  });

  it('confirms the summary through executionConfirm on prod-eu, then starts the job with the token', async () => {
    const a = await openDialog(CONNECTION_IDS.prodEu);
    const confirm = answerConfirm(a, true);
    const calls = watchRequests(a);
    await type('transfer.sqlFile.path', '/sql/seed.sql');
    await click('transfer.sqlFile.start');
    await settle(30);
    expect(confirm).toHaveBeenCalledTimes(1);
    const request = confirm.mock.calls[0]?.[0];
    expect(request).toMatchObject({ origin: 'sqlFile', connectionName: 'prod-eu' });
    expect(request?.statements.map((s) => s.classification.kind)).toContain('ddl');
    const sent = paramsOf(calls, 'transfer.runSqlFile') as { confirmationToken?: string }[];
    expect(sent).toHaveLength(2);
    expect(sent[1]?.confirmationToken).toBeTruthy();
    expect(byTestId('transfer.sqlFile.dialog')).toBeNull();
    const job = useJobsStore().jobs.find((j) => j.kind === 'runSqlFile');
    expect(job?.unit).toBe('statements');
  });

  it('shows the summary while asking: statement kinds and destructive ones', async () => {
    const a = await openDialog(CONNECTION_IDS.prodEu);
    let resolve: (value: boolean) => void = () => undefined;
    a.shell.featureContext.services.register('executionConfirm', {
      confirm: () => new Promise<boolean>((r) => (resolve = r)),
    });
    await type('transfer.sqlFile.path', '/sql/seed.sql');
    await click('transfer.sqlFile.start');
    await settle(30);
    const summary = text('transfer.sqlFile.summary');
    expect(summary).toContain('3 statements');
    expect(summary).toMatch(/DDL/i);
    resolve(false);
    await settle(30);
    expect(byTestId('transfer.sqlFile.dialog')).not.toBeNull();
  });

  it('starts nothing when the confirmation is declined', async () => {
    const a = await openDialog(CONNECTION_IDS.prodEu);
    answerConfirm(a, false);
    const calls = watchRequests(a);
    await type('transfer.sqlFile.path', '/sql/seed.sql');
    await click('transfer.sqlFile.start');
    await settle(30);
    expect(paramsOf(calls, 'transfer.runSqlFile')).toHaveLength(1);
    expect(useJobsStore().jobs.some((j) => j.kind === 'runSqlFile')).toBe(false);
  });

  it('explains a readOnly rejection', async () => {
    app = await mountTransfer(CONNECTION_IDS.prodEu);
    await app.shell.core.client.settings.set({
      key: 'safety.defaultLevels',
      value: { ...DEFAULT_SAFE_MODE_LEVELS, production: 'readOnly' },
    });
    void run(app, 'transfer.runSqlFile', { connectionId: CONNECTION_IDS.prodEu });
    await waitFor('transfer.sqlFile.dialog');
    const confirm = answerConfirm(app, true);
    await type('transfer.sqlFile.path', '/sql/seed.sql');
    await click('transfer.sqlFile.start');
    await settle(30);
    expect(confirm).not.toHaveBeenCalled();
    expect(text('transfer.sqlFile.readOnly')).toContain('read-only');
  });
});
