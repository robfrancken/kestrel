import { suiteError, type ConfirmationRequired } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { discoverFeatureLocales, discoverFeatures } from '#app/shell/registry';
import feature from '../feature';
import { useJobsStore } from '../stores/jobs';
import {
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
import { mountTestApp } from '#app/shell/__tests__/harness';

// WP 2.5 item 6: backup and restore dialogs with tool status ("set path…" writes transfer.toolPaths), options per
// engine, the restore summary and confirmation, SQLite's "open as a new connection", and the settings section.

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

async function openBackup(connectionId: string): Promise<TestApp> {
  app = await mountTransfer(connectionId);
  void run(app, 'transfer.backup', {});
  await waitFor('transfer.backup.dialog');
  await settle(20);
  return app;
}

async function openRestore(connectionId: string): Promise<TestApp> {
  app = await mountTransfer(connectionId);
  void run(app, 'transfer.restore', {});
  await waitFor('transfer.restore.dialog');
  await settle(20);
  return app;
}

describe('tool status', () => {
  it('lists the engine tools with their version', async () => {
    await openBackup(CONNECTION_IDS.prodEu);
    expect(text('transfer.tools.pg_dump')).toContain('17.2');
    expect(text('transfer.tools.pg_dump')).toContain('/usr/local/bin/pg_dump');
  });

  it('marks a missing tool and sets its path through transfer.toolPaths', async () => {
    const a = await openBackup(CONNECTION_IDS.devMaria);
    expect(text('transfer.tools.mysqldump')).toContain('Not found');
    Object.assign(a.shell.platform, { isElectron: true });
    const openFile = vi.spyOn(a.shell.platform, 'openFile').mockResolvedValue(['/opt/mysql/bin/mysqldump']);
    const calls = watchRequests(a);
    await click('transfer.tools.mysqldump.setPath');
    await settle(30);
    // A tool the core runs is a setting, not a file it reads or writes: its picker grants nothing (ROB-99).
    expect(openFile.mock.calls[0]?.[0]).not.toHaveProperty('grant');
    expect(paramsOf(calls, 'settings.set')).toContainEqual({
      key: 'transfer.toolPaths',
      value: { mysqldump: '/opt/mysql/bin/mysqldump' },
    });
    expect(paramsOf(calls, 'transfer.tools').length).toBeGreaterThan(0);
  });

  it('asks for the path in a prompt where there is no file dialog', async () => {
    const a = await openBackup(CONNECTION_IDS.devMaria);
    const prompt = vi.spyOn(a.shell.featureContext.dialogs, 'prompt').mockResolvedValue('/usr/bin/mysqldump');
    const calls = watchRequests(a);
    await click('transfer.tools.mysqldump.setPath');
    await settle(30);
    expect(prompt).toHaveBeenCalled();
    expect(paramsOf(calls, 'settings.set')).toContainEqual({
      key: 'transfer.toolPaths',
      value: { mysqldump: '/usr/bin/mysqldump' },
    });
  });

  it('does nothing when the native picker is cancelled (no fallback prompt under Electron)', async () => {
    const a = await openBackup(CONNECTION_IDS.devMaria);
    Object.assign(a.shell.platform, { isElectron: true });
    vi.spyOn(a.shell.platform, 'openFile').mockResolvedValue(null);
    const prompt = vi.spyOn(a.shell.featureContext.dialogs, 'prompt');
    const calls = watchRequests(a);
    await click('transfer.tools.mysqldump.setPath');
    await settle(30);
    expect(prompt).not.toHaveBeenCalled();
    expect(paramsOf(calls, 'settings.set')).toHaveLength(0);
  });

  it('guides the user to set a path when the backup tool is missing, and keeps Back up disabled', async () => {
    const a = await mountTransfer(CONNECTION_IDS.prodEu);
    app = a;
    overrideCore(a, {
      'transfer.tools': () => [{ name: 'pg_dump', path: null, version: null, compatible: null }],
    });
    void run(a, 'transfer.backup', {});
    await waitFor('transfer.backup.dialog');
    await settle(20);
    expect(text('transfer.backup.disabledReason')).toBe('Choose where to save the backup first');
    await type('transfer.backup.path', '/tmp/shop.sql');
    expect(text('transfer.backup.disabledReason')).toBe('Install pg_dump or set its path first');
    expect(byTestId('transfer.backup.toolMissing')).not.toBeNull();
    expect(byTestId('transfer.tools.pg_dump.setPath')).not.toBeNull();
    expect((byTestId('transfer.backup.start') as HTMLButtonElement).disabled).toBe(true);
  });

  // #76: a pg_dump that is found but too old isn't "not found".
  it("says the tool doesn't suit the server when it is found but too old", async () => {
    const a = await mountTransfer(CONNECTION_IDS.prodEu);
    app = a;
    const note = 'pg_dump 17 is older than the server (18); install pg_dump 18 or newer.';
    overrideCore(a, {
      'transfer.tools': () => [
        {
          name: 'pg_dump',
          path: '/usr/bin/pg_dump',
          version: 'pg_dump (PostgreSQL) 17.2',
          compatible: false,
          note,
        },
      ],
    });
    void run(a, 'transfer.backup', {});
    await waitFor('transfer.backup.dialog');
    await settle(20);
    const alert = text('transfer.backup.toolMissing');
    expect(alert).not.toContain('was not found');
    expect(alert).toContain("doesn't suit this server");
    expect(alert).toContain(note);
    expect(text('transfer.tools.pg_dump')).toContain("Doesn't suit this server");
    expect((byTestId('transfer.backup.start') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('a declined program', () => {
  // ROB-121: the core reports why a configured tool isn't usable in its note.
  it("shows the core's reason in the missing-tool alert", async () => {
    const a = await mountTransfer(CONNECTION_IDS.prodEu);
    app = a;
    overrideCore(a, {
      'transfer.tools': () => [
        {
          name: 'pg_dump',
          path: null,
          version: null,
          compatible: null,
          note: 'Run a program? was declined for pg_dump',
        },
      ],
    });
    void run(a, 'transfer.backup', {});
    await waitFor('transfer.backup.dialog');
    await settle(20);
    expect(text('transfer.backup.toolMissing')).toContain('Run a program? was declined for pg_dump');
  });
});

describe('dialog state', () => {
  it('keeps what the user typed when the connection store updates', async () => {
    const a = await openBackup(CONNECTION_IDS.prodEu);
    await type('transfer.backup.path', '/backups/kept.sql');
    const info = await a.shell.core.client.connections.open({ id: CONNECTION_IDS.prodEu });
    a.shell.connections.opened(info);
    await settle(20);
    expect((byTestId('transfer.backup.path') as HTMLInputElement).value).toBe('/backups/kept.sql');
    expect(byTestId('transfer.tools.pg_dump')).not.toBeNull();
  });

  for (const kind of ['runSqlFile', 'restore'] as const) {
    it(`keeps the ${kind} path when the connection store updates`, async () => {
      app = await mountTransfer(CONNECTION_IDS.prodEu);
      void run(app, `transfer.${kind}`, {});
      const id = kind === 'runSqlFile' ? 'transfer.sqlFile.path' : 'transfer.restore.path';
      await waitFor(id);
      await type(id, '/x/kept.sql');
      const info = await app.shell.core.client.connections.open({ id: CONNECTION_IDS.prodEu });
      app.shell.connections.opened(info);
      await settle(20);
      expect((byTestId(id) as HTMLInputElement).value).toBe('/x/kept.sql');
    });
  }
});

describe('backup', () => {
  it('offers the Postgres options', async () => {
    await openBackup(CONNECTION_IDS.prodEu);
    for (const id of ['format', 'schemaOnly', 'dataOnly', 'noOwner', 'noPrivileges', 'include', 'exclude'])
      expect(byTestId(`transfer.backup.${id}`), id).not.toBeNull();
    expect(byTestId('transfer.backup.routines')).toBeNull();
  });

  it('offers the MySQL/MariaDB options', async () => {
    await openBackup(CONNECTION_IDS.devMaria);
    for (const id of ['singleTransaction', 'routines', 'triggers', 'events', 'noData', 'include', 'exclude'])
      expect(byTestId(`transfer.backup.${id}`), id).not.toBeNull();
    expect(byTestId('transfer.backup.format')).toBeNull();
  });

  it('only asks for a file for SQLite', async () => {
    await openBackup(CONNECTION_IDS.localSqlite);
    expect(byTestId('transfer.backup.path')).not.toBeNull();
    expect(byTestId('transfer.backup.format')).toBeNull();
    expect(byTestId('transfer.backup.routines')).toBeNull();
    expect(byTestId('transfer.backup.include')).toBeNull();
  });

  it('keeps schema-only and data-only exclusive', async () => {
    await openBackup(CONNECTION_IDS.prodEu);
    await click('transfer.backup.schemaOnly');
    await click('transfer.backup.dataOnly');
    expect(checked('transfer.backup.schemaOnly')).toBe('false');
    expect(checked('transfer.backup.dataOnly')).toBe('true');
  });

  it('starts transfer.backup with the chosen options and hands the job over', async () => {
    const a = await openBackup(CONNECTION_IDS.prodEu);
    const calls = watchRequests(a);
    const saveFile = vi.spyOn(a.shell.platform, 'saveFile').mockResolvedValue('/backups/shop.dump');
    await type('transfer.backup.format', 'custom');
    await click('transfer.backup.path.browse');
    expect(saveFile).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: 'shop.dump', grant: true }));
    await click('transfer.backup.noOwner');
    await type('transfer.backup.exclude', 'audit_log, sessions');
    await click('transfer.backup.start');
    await settle(30);
    expect(paramsOf(calls, 'transfer.backup')[0]).toEqual({
      connectionId: CONNECTION_IDS.prodEu,
      database: 'shop',
      filePath: '/backups/shop.dump',
      options: {
        format: 'custom',
        schemaOnly: false,
        dataOnly: false,
        includeTables: [],
        excludeTables: ['audit_log', 'sessions'],
        noOwner: true,
        noPrivileges: false,
        singleTransaction: true,
        routines: true,
        triggers: true,
        events: false,
        extraArgs: [],
      },
    });
    expect(byTestId('transfer.backup.dialog')).toBeNull();
    expect(useJobsStore().jobs.some((j) => j.kind === 'backup')).toBe(true);
  });
});

describe('restore', () => {
  it('names the target and the file in the summary', async () => {
    await openRestore(CONNECTION_IDS.prodEu);
    await type('transfer.restore.path', '/backups/shop.dump');
    const summary = text('transfer.restore.summary');
    expect(summary).toContain('prod-eu');
    expect(summary).toContain('shop');
    expect(summary).toContain('/backups/shop.dump');
  });

  it('says why Restore is disabled, and drops the reason once a file is chosen', async () => {
    await openRestore(CONNECTION_IDS.localSqlite);
    await settle(20);
    expect(text('transfer.restore.disabledReason')).toBe('Choose a backup file first');
    await type('transfer.restore.path', '/backups/app.db');
    expect(byTestId('transfer.restore.disabledReason')).toBeNull();
    expect((byTestId('transfer.restore.start') as HTMLButtonElement).disabled).toBe(false);
  });

  it('offers clean, create and stop-on-error for Postgres', async () => {
    await openRestore(CONNECTION_IDS.prodEu);
    for (const id of ['clean', 'createDatabase', 'stopOnError'])
      expect(byTestId(`transfer.restore.${id}`), id).not.toBeNull();
  });

  it('names the database the drop and create options act on', async () => {
    await openRestore(CONNECTION_IDS.prodEu);
    expect(text('transfer.restore.clean.label')).toBe('Delete existing tables and data in shop first');
    expect(text('transfer.restore.createDatabase.label')).toBe('Create database shop first');
    expect(text('transfer.restore.createDatabase.note')).toContain('fails if it does');
  });

  it('disables the drop option for a plain SQL file, and drop and create for the built-in runner, saying why', async () => {
    await openRestore(CONNECTION_IDS.prodEu);
    const disabled = (id: string): boolean =>
      byTestId(`transfer.restore.${id}`)?.hasAttribute('disabled') ?? false;
    expect(disabled('clean')).toBe(false);
    await type('transfer.restore.path', '/backups/shop.sql');
    expect(disabled('clean')).toBe(true);
    expect(text('transfer.restore.clean.note')).toContain('custom-format (.dump)');
    expect(disabled('createDatabase')).toBe(false);
    await type('transfer.restore.method', 'runner');
    expect(disabled('createDatabase')).toBe(true);
    expect(text('transfer.restore.createDatabase.note')).toContain("don't apply");
    expect(disabled('stopOnError')).toBe(false);
  });

  it('never sends a drop or create option that was ticked and then disabled', async () => {
    const a = await openRestore(CONNECTION_IDS.prodEu);
    answerConfirm(a, true);
    const calls = watchRequests(a);
    await type('transfer.restore.path', '/backups/shop.dump');
    await click('transfer.restore.clean');
    await click('transfer.restore.createDatabase');
    await type('transfer.restore.path', '/backups/shop.sql');
    expect(byTestId('transfer.restore.clean')?.getAttribute('aria-checked')).toBe('false');
    await click('transfer.restore.start');
    await settle(30);
    const sent = paramsOf(calls, 'transfer.restore') as { options: unknown }[];
    expect(sent.at(-1)?.options).toEqual({
      clean: false,
      createDatabase: true,
      stopOnError: true,
      extraArgs: [],
    });
  });

  it('picks the file through the open dialog', async () => {
    const a = await openRestore(CONNECTION_IDS.prodEu);
    const openFile = vi.spyOn(a.shell.platform, 'openFile').mockResolvedValue(['/backups/shop.sql']);
    await click('transfer.restore.path.browse');
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({ grant: true }));
    expect((byTestId('transfer.restore.path') as HTMLInputElement).value).toBe('/backups/shop.sql');
  });

  it('Restore grants database for a SQLite target and read otherwise', async () => {
    const a = await openRestore(CONNECTION_IDS.localSqlite);
    const openFile = vi.spyOn(a.shell.platform, 'openFile').mockResolvedValue(['/backups/shop-copy.sqlite']);
    await click('transfer.restore.path.browse');
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({ grant: 'database' }));
  });

  it('confirms through executionConfirm on prod-eu, then restores with the token', async () => {
    const a = await openRestore(CONNECTION_IDS.prodEu);
    const confirm = answerConfirm(a, true);
    const calls = watchRequests(a);
    await type('transfer.restore.path', '/backups/shop.dump');
    await click('transfer.restore.clean');
    await click('transfer.restore.start');
    await settle(30);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({ origin: 'restore', connectionName: 'prod-eu' });
    const sent = paramsOf(calls, 'transfer.restore') as { confirmationToken?: string; options: unknown }[];
    expect(sent).toHaveLength(2);
    expect(sent[1]?.confirmationToken).toBeTruthy();
    expect(sent[1]?.options).toEqual({
      clean: true,
      createDatabase: false,
      stopOnError: true,
      extraArgs: [],
    });
    expect(useJobsStore().jobs.some((j) => j.kind === 'restore')).toBe(true);
  });

  it('can run a plain SQL file through the SQL-file runner instead of the client tool', async () => {
    const a = await openRestore(CONNECTION_IDS.prodEu);
    answerConfirm(a, true);
    const calls = watchRequests(a);
    await type('transfer.restore.path', '/backups/shop.sql');
    await type('transfer.restore.method', 'runner');
    await click('transfer.restore.start');
    await settle(30);
    expect(paramsOf(calls, 'transfer.restore')).toHaveLength(0);
    expect(paramsOf(calls, 'transfer.runSqlFile')[0]).toMatchObject({ filePath: '/backups/shop.sql' });
  });

  it('starts nothing when the confirmation is declined', async () => {
    const a = await openRestore(CONNECTION_IDS.prodEu);
    answerConfirm(a, false);
    await type('transfer.restore.path', '/backups/shop.dump');
    await click('transfer.restore.start');
    await settle(30);
    expect(byTestId('transfer.restore.dialog')).not.toBeNull();
    expect(useJobsStore().jobs.some((j) => j.kind === 'restore')).toBe(false);
  });

  it('opens a SQLite backup as a new connection', async () => {
    const a = await openRestore(CONNECTION_IDS.localSqlite);
    const execute = vi.spyOn(a.shell.featureContext.commands, 'execute').mockResolvedValue(undefined);
    await type('transfer.restore.path', '/backups/shop-copy.sqlite');
    expect(checked('transfer.restore.sqlite.open')).toBe('true');
    await click('transfer.restore.start');
    await settle(30);
    expect(execute).toHaveBeenCalledWith('connections.quickConnect', { url: '/backups/shop-copy.sqlite' });
  });

  it('replaces a SQLite file only after a destructive confirmation', async () => {
    const a = await openRestore(CONNECTION_IDS.localSqlite);
    answerConfirm(a, true);
    const ask = vi.spyOn(a.shell.featureContext.dialogs, 'confirm').mockResolvedValue(true);
    const calls = watchRequests(a);
    await type('transfer.restore.path', '/backups/shop-copy.sqlite');
    await click('transfer.restore.sqlite.replace');
    await click('transfer.restore.start');
    await settle(30);
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ destructive: true }));
    expect(paramsOf(calls, 'transfer.restore')).toHaveLength(1);
  });
});

describe('restore into an open SQLite file', () => {
  it('explains the core refusing to replace a file in use, and offers to open the backup instead', async () => {
    const a = await openRestore(CONNECTION_IDS.localSqlite);
    vi.spyOn(a.shell.featureContext.dialogs, 'confirm').mockResolvedValue(true);
    overrideCore(a, {
      'transfer.restore': () => {
        throw suiteError('INVALID_INPUT', 'The database file is in use by an open session');
      },
    });
    const execute = vi.spyOn(a.shell.featureContext.commands, 'execute').mockResolvedValue(undefined);
    await type('transfer.restore.path', '/backups/shop-copy.sqlite');
    await click('transfer.restore.sqlite.replace');
    await click('transfer.restore.start');
    await settle(30);
    expect(text('transfer.restore.sqliteInUse')).toContain('open');
    expect(byTestId('transfer.restore.dialog')).not.toBeNull();
    await click('transfer.restore.sqliteInUse.openInstead');
    expect(checked('transfer.restore.sqlite.open')).toBe('true');
    expect(byTestId('transfer.restore.sqliteInUse')).toBeNull();
    await click('transfer.restore.start');
    await settle(30);
    expect(execute).toHaveBeenCalledWith('connections.quickConnect', { url: '/backups/shop-copy.sqlite' });
  });
});

describe('replace an open SQLite file (XFER-4)', () => {
  it('closes the connection after confirmation, replaces the file, and reopens it when the job finishes', async () => {
    const a = await openRestore(CONNECTION_IDS.localSqlite);
    answerConfirm(a, true);
    const ask = vi.spyOn(a.shell.featureContext.dialogs, 'confirm').mockResolvedValue(true);
    const calls = watchRequests(a);
    await type('transfer.restore.path', '/backups/shop-copy.sqlite');
    await click('transfer.restore.sqlite.replace');
    await click('transfer.restore.start');
    await settle(30);
    expect(ask.mock.calls[0]?.[0].message).toContain('closed');
    const methods = (): string[] =>
      calls
        .map((c) => c.method)
        .filter((m) => ['connections.close', 'transfer.restore', 'connections.open'].includes(m));
    expect(methods().slice(0, 2)).toEqual(['connections.close', 'transfer.restore']);
    expect(byTestId('transfer.restore.dialog')).toBeNull();
    const started = Date.now();
    const ready = (): boolean => a.mock.state.open.get(CONNECTION_IDS.localSqlite)?.state === 'ready';
    while (!(methods().includes('connections.open') && ready()) && Date.now() - started < 10_000)
      await settle(50);
    expect(methods()).toEqual(['connections.close', 'transfer.restore', 'connections.open']);
    expect(ready()).toBe(true);
  });

  it('reopens the connection when the restore is refused', async () => {
    const a = await openRestore(CONNECTION_IDS.localSqlite);
    vi.spyOn(a.shell.featureContext.dialogs, 'confirm').mockResolvedValue(true);
    overrideCore(a, {
      'transfer.restore': () => {
        throw suiteError('INVALID_INPUT', 'The database file is in use by an open session');
      },
    });
    await type('transfer.restore.path', '/backups/shop-copy.sqlite');
    await click('transfer.restore.sqlite.replace');
    await click('transfer.restore.start');
    await settle(50);
    expect(text('transfer.restore.sqliteInUse')).toContain('open');
    const started = Date.now();
    const ready = (): boolean => a.mock.state.open.get(CONNECTION_IDS.localSqlite)?.state === 'ready';
    while (!ready() && Date.now() - started < 10_000) await settle(50);
    expect(ready()).toBe(true);
  });
});

describe('settings section', () => {
  it('declares transfer.toolPaths', () => {
    const section = feature.settingsSections?.find((s) => s.id === 'transfer');
    expect(section?.keys).toEqual(['transfer.toolPaths']);
  });

  it('renders the tool paths control in Settings', async () => {
    // Only the settings feature and this one: other features' lazy dialogs (safety's) would still be loading at
    // teardown.
    const features = discoverFeatures().filter((e) => ['settings', 'transfer'].includes(e.feature.id));
    app = await mountTestApp({ features, catalogs: discoverFeatureLocales() });
    await app.shell.featureContext.commands.execute('settings.open', { section: 'transfer' });
    await waitFor('settings.section.transfer', 15_000);
    await settle(20);
    expect(document.querySelector('[data-setting-key="transfer.toolPaths"]')).not.toBeNull();
  });
});
