import { randomBytes, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  lstatSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { Page } from '@playwright/test';

import { expect, reloadApp, test, waitForWelcome } from '../fixtures/app';
import { pagesFor } from '../pages';
import {
  databaseEndpoint,
  draft,
  postgresConnection,
  saveConnection,
  sqliteConnection,
} from '../seed/connections';
import { runSql } from '../seed/fixtures';
import { testEnv } from '../seed/test-env';
import {
  closeApp,
  launchWith,
  newQuery,
  openSaved,
  recordedMessageBoxes,
  stubFileDialogs,
  stubMessageBoxes,
  userFolder,
} from './helpers';

// Connections (00 §4 CONN-1…4, 6, 7, 9…12; APP-1): the welcome view, the connection form, its test, files and
// imports, opening from the command line, startup SQL and the pre-connect command. SSH (CONN-5) is in ssh.spec.ts,
// windows (CONN-8) in app.spec.ts.

/** Every file under `dir`, recursively. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    const stat = lstatSync(full);
    return stat.isDirectory() ? filesUnder(full) : stat.isFile() ? [full] : [];
  });
}

/** Never written in plain text, nor shown: no file in the data directory holds `secret`, nor does the page. */
async function expectNotInPlainText(page: Page, dataDir: string, secret: string): Promise<void> {
  expect(await page.content()).not.toContain(secret);
  for (const file of filesUnder(dataDir)) expect(readFileSync(file).includes(secret), file).toBe(false);
}

test(
  'saved connections: create, edit, duplicate, group by drag and drop, search and delete',
  { tag: ['@CONN-1', '@APP-1'] },
  async ({ page, app, core, pick }) => {
    const { welcome, confirm } = pagesFor(page);
    const group = await core.groups.save({
      group: { name: 'Team', parentId: null, order: 0, collapsed: false },
    });
    await sqliteConnection(core, pick, { name: 'alpha' });
    await reloadApp(page);
    await expect(welcome.connection('Team')).toBeVisible();
    await expect(welcome.connection('alpha')).toBeVisible();

    // Create: the SQLite form shows a file field, not host and port.
    const form = await welcome.newConnection();
    await form.engine('sqlite');
    await expect(form.field('file')).toBeVisible();
    await expect(form.field('host')).toHaveCount(0);
    await form.name('beta');
    const beta = path.join(userFolder(), 'beta.sqlite');
    await stubFileDialogs(app, { save: beta });
    await form.chooseFile('field.file', beta, 'new');
    await form.save();
    await expect(welcome.connection('beta')).toBeVisible();

    // Edit.
    const edit = await welcome.edit('beta');
    await edit.name('gamma');
    await edit.save();
    await expect(welcome.connection('gamma')).toBeVisible();

    // Duplicate, then drag the copy into the group.
    await welcome.rowMenu('gamma', 'duplicate');
    await expect(welcome.connection('gamma copy')).toBeVisible();
    await welcome.drag('gamma copy', 'Team');
    await expect
      .poll(
        async () => (await core.connections.list()).connections.find((c) => c.name === 'gamma copy')?.groupId,
      )
      .toBe(group.id);

    // Search.
    await welcome.search.fill('gam');
    await expect(welcome.connection('gamma copy')).toBeVisible();
    await expect(welcome.connection('alpha')).toHaveCount(0);
    await welcome.search.fill('');

    // Delete.
    await welcome.deleteConnection('gamma copy');
    await confirm.confirm();
    await expect(welcome.connection('gamma copy')).toHaveCount(0);
    expect((await core.connections.list()).connections.map((c) => c.name).sort()).toEqual(['alpha', 'gamma']);
  },
);

test(
  'the start page opens a connection from the list, and "← Databases" goes back to it',
  { tag: ['@CONN-1'] },
  async ({ page, core, pick }) => {
    const { welcome, explorer, shell } = pagesFor(page);
    await sqliteConnection(core, pick, { name: 'cards' });
    await reloadApp(page);
    await welcome.openFromList('cards');
    await explorer.expectConnected('cards');
    // Back to the list with the connection still open; opening it again comes straight back.
    await explorer.backToDatabases();
    await waitForWelcome(page);
    await welcome.openFromList('cards');
    await explorer.expectConnected('cards');
    await shell.runCommand('Close connection', 'connections.close');
    await waitForWelcome(page);
    await welcome.openFromList('cards');
    await explorer.expectConnected('cards');
  },
);

test(
  'the welcome view lists recent connections',
  { tag: ['@APP-1'] },
  async ({ page, app, core, pick, mainHook }) => {
    const connection = await sqliteConnection(core, pick, { name: 'recently' });
    await reloadApp(page);
    await openSaved(page, 'recently');
    // This window now shows the connection; a new window starts at the welcome view.
    const opened = app.waitForEvent('window');
    await mainHook('newWindow', {});
    const second = await opened;
    await waitForWelcome(second);
    await expect(pagesFor(second).welcome.lastOpened(connection.id)).toContainText('Opened');
  },
);

test('a connection has a color and an environment tag', { tag: ['@CONN-2'] }, async ({ page, app, core }) => {
  const { welcome } = pagesFor(page);
  const form = await welcome.newConnection();
  await form.engine('sqlite');
  await form.name('tagged');
  const file = path.join(userFolder(), 'tagged.sqlite');
  await stubFileDialogs(app, { save: file });
  await form.chooseFile('field.file', file, 'new');
  expect(await form.environments()).toEqual(['local', 'development', 'testing', 'staging', 'production']);
  await form.environment('staging');
  await form.color('#7c3aed');
  await form.save();
  await expect(welcome.connection('tagged')).toContainText('Staging');
  const saved = (await core.connections.list()).connections.find((c) => c.name === 'tagged');
  expect(saved).toMatchObject({ environment: 'staging', color: '#7c3aed' });
});

test(
  'pasting a connection URL fills the form, query parameters included',
  { tag: ['@CONN-3'] },
  async ({ page }) => {
    const { welcome } = pagesFor(page);
    const form = await welcome.newConnection();

    await form.pasteUrl('postgresql://ada@db.example.com:6543/shop?sslmode=verify-full');
    await expect(form.selectedEngine()).toHaveAttribute('data-testid', 'connections.form.engine.postgres');
    await expect(form.field('host')).toHaveValue('db.example.com');
    await form.more();
    await expect(form.field('port')).toHaveValue('6543');
    await expect(form.field('database')).toHaveValue('shop');
    await expect(form.field('user')).toHaveValue('ada');
    await expect(form.tlsMode()).toHaveValue('verify-full');

    await form.pasteUrl('postgres://bob@pg.example.com/app');
    await expect(form.field('host')).toHaveValue('pg.example.com');

    await form.pasteUrl('mysql://root@mysql.example.com:3307/sales');
    await expect(form.selectedEngine()).toHaveAttribute('data-testid', 'connections.form.engine.mysql');
    await expect(form.field('port')).toHaveValue('3307');

    await form.pasteUrl('mariadb://maria@maria.example.com/crm');
    await expect(form.selectedEngine()).toHaveAttribute('data-testid', 'connections.form.engine.mariadb');
    await expect(form.field('host')).toHaveValue('maria.example.com');

    await form.pasteUrl('sqlite:///var/data/app.sqlite');
    await expect(form.selectedEngine()).toHaveAttribute('data-testid', 'connections.form.engine.sqlite');
    await expect(form.field('file')).toHaveValue('/var/data/app.sqlite');

    await form.pasteUrl('/var/data/other.db');
    await expect(form.field('file')).toHaveValue('/var/data/other.db');
    await form.cancel();
  },
);

test.describe('TLS against the Docker Postgres (its certificates are in the test environment)', () => {
  test.use({ requires: ['postgres'] });

  test(
    'verify-full with the CA succeeds, a wrong CA fails at the TLS step, client certificates are accepted',
    { tag: ['@CONN-4', '@CONN-7'], annotation: { type: 'os', description: 'Linux' } },
    async ({ page, app }) => {
      const home = (await testEnv()).testEnvHome();
      const tls = (file: string): string => path.join(home, 'tls', file);
      test.skip(
        !existsSync(tls('ca.crt')) || process.env['E2E_POSTGRES_URL'] !== undefined,
        'Needs the Docker environment (pnpm test:env:up): its Postgres has the test certificates.',
      );
      const endpoint = await databaseEndpoint('postgres');
      if (!endpoint) throw new Error('No Postgres endpoint.');
      const { welcome } = pagesFor(page);
      const form = await welcome.newConnection();
      await form.engine('postgres');
      await form.name('tls');
      await form.fill({
        host: endpoint.host,
        port: endpoint.port,
        database: 'postgres',
        user: endpoint.user,
      });
      await form.password(endpoint.password);

      // Each file is chosen with its Browse…, which grants it as a key (ROB-121).
      const browse = async (field: string, file: string): Promise<void> => {
        await stubFileDialogs(app, { open: [file] });
        await form.chooseFile(`tls.${field}`, file);
      };
      await form.tls('verify-full');
      await browse('caFile', tls('ca.crt'));
      await expect(await form.test()).toContainText('Ready');
      await expect(form.testSteps()).toContainText(
        ['TCP', 'TLS', 'Auth', 'Ready'].map((s) => new RegExp(s, 'i')),
      );
      await expect(form.testSteps().filter({ hasText: /TLS/i })).toHaveAttribute('data-status', 'ok');

      await form.tls('verify-ca');
      await browse('caFile', tls('other-ca.crt'));
      await form.test();
      await expect(form.testSteps().filter({ hasText: /TLS/i })).toHaveAttribute('data-status', 'error');

      await form.tls('require', { caFile: '' });
      await browse('certFile', tls('client.crt'));
      await browse('keyFile', tls('client.key'));
      await expect(await form.test()).toContainText('Ready');
      await form.cancel();
    },
  );
});

test.describe('test connection on Postgres', () => {
  test.use({ requires: ['postgres'] });

  test('reports each step, and which one failed', { tag: ['@CONN-7'] }, async ({ page }) => {
    const endpoint = await databaseEndpoint('postgres');
    if (!endpoint) throw new Error('No Postgres endpoint.');
    const { welcome } = pagesFor(page);
    const form = await welcome.newConnection();
    await form.engine('postgres');
    await form.name('steps');
    await form.fill({ host: endpoint.host, port: endpoint.port, database: 'postgres', user: endpoint.user });
    await form.password(endpoint.password);
    await expect(await form.test()).toContainText('Ready');
    expect(await form.testSteps().count()).toBeGreaterThanOrEqual(3);
    await expect(form.testSteps().first()).toHaveAttribute('data-status', 'ok');

    await form.password('not-the-password');
    await form.test();
    await expect(form.testSteps().filter({ hasText: /auth/i })).toHaveAttribute('data-status', 'error');
    await form.cancel();
  });
});

test.describe('secrets', () => {
  test.use({ requires: ['postgres'] });

  test(
    'are never written in plain text nor sent back to the UI, and "ask every time" asks',
    { tag: ['@CONN-6'] },
    async ({ page, core, dataDir }) => {
      const endpoint = await databaseEndpoint('postgres');
      if (!endpoint) throw new Error('No Postgres endpoint.');
      const { welcome, prompts, explorer, shell } = pagesFor(page);
      const form = await welcome.newConnection();
      await form.engine('postgres');
      await form.name('stored');
      await form.fill({
        host: endpoint.host,
        port: endpoint.port,
        database: 'postgres',
        user: endpoint.user,
      });
      // A long, unique password, so finding it anywhere is never a coincidence.
      const canary = `plaintext-canary-${Date.now()}-${process.pid}`;
      await form.password(canary, 'store');
      await form.save();

      // Never sent back: the form shows "saved", the core's config carries no value.
      const edit = await welcome.edit('stored');
      await expect(edit.secret()).toHaveValue('');
      await expect(edit.secretSaved()).toBeVisible();
      await edit.cancel();
      const saved = (await core.connections.list()).connections.find((c) => c.name === 'stored');
      expect(saved?.storedSecrets).toContain('dbPassword');
      expect(JSON.stringify(saved)).not.toContain(canary);
      await expectNotInPlainText(page, dataDir, canary);

      // "Ask every time".
      await saveConnection(
        core,
        draft('postgres', {
          name: 'asks',
          host: endpoint.host,
          port: endpoint.port,
          user: endpoint.user,
          database: 'postgres',
          ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
          secretPolicy: { dbPassword: 'ask' },
        }),
      );
      await reloadApp(page);
      await welcome.connect('asks');
      await prompts.answerSecret(endpoint.password);
      await explorer.expectConnected('asks');
      await expect(shell.root).toBeVisible();
    },
  );
});

test.describe('startup SQL and the pre-connect command on Postgres', () => {
  test.use({ requires: ['postgres'] });

  test(
    'startup SQL runs on the new sessions: a query sees it, and the console log lists it with origin startup',
    { tag: ['@CONN-11'] },
    async ({ page, core, databases }) => {
      const db = await databases.create('postgres');
      await runSql(core, db.connection.id, 'CREATE SCHEMA suite_startup');
      await core.connections.close({ id: db.connection.id });
      await reloadApp(page);
      const { welcome, shell } = pagesFor(page);

      const form = await welcome.edit(db.connection.name);
      await form.startupSql('SET search_path = suite_startup, public');
      await expect(form.startupAllowed()).toBeVisible();
      await expect(form.startupSummary()).toHaveText('Startup SQL: 1 statement');
      await form.save();

      await openSaved(page, db.connection.name);
      const editor = await newQuery(page);
      await editor.type('SHOW search_path');
      await editor.run();
      await expect
        .poll(() => shell.resultGrid().cellText(0, 'search_path'), { timeout: 20_000 })
        .toBe('suite_startup, public');
      // The schema exists, so it's the session's current one.
      await editor.type('SELECT current_schema() AS in_schema');
      await editor.run();
      await expect
        .poll(() => shell.resultGrid().cellText(0, 'in_schema'), { timeout: 20_000 })
        .toBe('suite_startup');

      await shell.openConsoleLog();
      await shell.filterConsole('startup');
      const startup = shell.consoleEntries('SET search_path = suite_startup, public');
      await expect(startup.first()).toBeVisible();
      await expect(startup.first()).toHaveAttribute('data-origin', 'startup');
      // The filter shows startup statements only: the tab's own aren't listed.
      await expect(shell.consoleEntries('SHOW search_path')).toHaveCount(0);
    },
  );

  test(
    'a pre-connect command supplies the password: confirmed natively once, its output never written or shown',
    { tag: ['@CONN-12'] },
    async ({ page, app, core, dataDir }) => {
      const endpoint = await databaseEndpoint('postgres');
      if (!endpoint) throw new Error('No Postgres endpoint.');
      const { welcome, shell } = pagesFor(page);
      // A role of its own, whose password is a long, unique canary: finding it anywhere is never a coincidence. The
      // admin builds the password from its hex, so the setup itself never sends the canary through the app.
      const admin = await postgresConnection(core);
      const role = `suite_e2e_pc_${randomBytes(6).toString('hex')}`;
      const canary = `pre-connect-canary-${randomUUID()}`;
      const hex = Buffer.from(canary, 'utf8').toString('hex');
      const asAdmin = { sessionKey: 'tab:e2e-admin' } as const;
      await runSql(
        core,
        admin.id,
        `DO $$ BEGIN EXECUTE format('CREATE ROLE %I LOGIN PASSWORD %L', '${role}', convert_from(decode('${hex}', 'hex'), 'UTF8')); END $$`,
        asAdmin,
      );
      // The command prints the canary from a file outside the data directory.
      const secrets = mkdtempSync(path.join(tmpdir(), 'suite-e2e-pre-connect-'));
      const passwordFile = path.join(secrets, 'password.txt');
      writeFileSync(passwordFile, `${canary}\n`);
      const args = [path.resolve(__dirname, '../fixtures/pre-connect-password.mjs'), passwordFile];
      try {
        await stubMessageBoxes(app, { response: 0 }); // Run
        const form = await welcome.newConnection();
        await form.engine('postgres');
        await form.name('pre-connect');
        await form.fill({ host: endpoint.host, port: endpoint.port, database: 'postgres', user: role });
        await form.preConnect({ command: process.execPath, args, output: 'password' });
        await expect(form.secret()).toBeDisabled();
        await form.save();

        // The first opening asks natively, listing the program and each argument as a quoted string (`\` and `"`
        // escaped); the command then signs in as the role.
        await openSaved(page, 'pre-connect');
        const boxes = await recordedMessageBoxes(app);
        expect(boxes).toHaveLength(1);
        const quoted = (value: string): string => `"${value.replace(/[\\"]/g, '\\$&')}"`;
        expect(boxes[0]?.detail?.split('\n')).toEqual(
          expect.arrayContaining([process.execPath, ...args].map(quoted)),
        );
        const editor = await newQuery(page);
        await editor.type('SELECT current_user AS signed_in');
        await editor.run();
        await expect.poll(() => shell.resultGrid().cellText(0, 'signed_in'), { timeout: 20_000 }).toBe(role);

        // Approved: the next opening runs it without asking.
        await shell.runCommand('Close connection', 'connections.close');
        await openSaved(page, 'pre-connect');
        expect(await recordedMessageBoxes(app)).toHaveLength(1);

        await expectNotInPlainText(page, dataDir, canary);
      } finally {
        // Each clean-up runs whatever the one before it threw.
        try {
          const saved = (await core.connections.list()).connections.find((c) => c.name === 'pre-connect');
          if (saved) await core.connections.close({ id: saved.id }).catch(() => undefined);
        } finally {
          try {
            await runSql(core, admin.id, `DROP ROLE IF EXISTS "${role}"`, asAdmin);
          } finally {
            rmSync(secrets, { recursive: true, force: true });
          }
        }
      }
    },
  );
});

test(
  '{brand} connection files: export and import, without secrets',
  { tag: ['@CONN-9'] },
  async ({ page, app, core }) => {
    const { welcome } = pagesFor(page);
    await saveConnection(
      core,
      draft('postgres', {
        name: 'exported',
        host: 'db.example.com',
        port: 5432,
        user: 'ada',
        database: 'shop',
        secrets: { dbPassword: 'file-s3cret' },
        secretPolicy: { dbPassword: 'store' },
      }),
    );
    await reloadApp(page);
    // Outside the app's data folder: the core refuses that one even for a file the user chose (ROB-99).
    const file = path.join(userFolder(), 'exported.json');
    await stubFileDialogs(app, { save: file, open: [file] });
    await welcome.rowMenu('exported', 'export');
    // The file can exist before its contents are written: wait for them.
    await expect.poll(() => (existsSync(file) ? readFileSync(file, 'utf8') : '')).toContain('db.example.com');
    expect(readFileSync(file, 'utf8')).not.toContain('file-s3cret');

    await welcome.importFile();
    await expect(welcome.connections('exported')).toHaveCount(2);
    const copies = (await core.connections.list()).connections.filter((c) => c.name.startsWith('exported'));
    expect(copies.map((c) => c.host)).toEqual(['db.example.com', 'db.example.com']);
    expect(copies.filter((c) => c.storedSecrets.includes('dbPassword'))).toHaveLength(1);
  },
);

test('imports saved connections from TablePlus', { tag: ['@CONN-9'] }, async ({ dataDir }) => {
  // A home directory holding TablePlus's files, as the core's importer fixtures have them.
  const home = path.join(dataDir, 'home');
  const fixtures = path.resolve(__dirname, '../../packages/core/test/importers/fixtures/tableplus');
  const target = path.join(home, 'Library', 'Application Support', 'com.tinyapp.TablePlus', 'Data');
  mkdirSync(target, { recursive: true });
  for (const name of ['Connections.plist', 'ConnectionGroups.plist'])
    copyFileSync(path.join(fixtures, name), path.join(target, name));

  const { app, page } = await launchWith(path.join(dataDir, 'import'), {
    env: { SUITE_IMPORT_HOME: home, SUITE_IMPORT_PLATFORM: 'darwin' },
  });
  try {
    const { shell, welcome } = pagesFor(page);
    await shell.runCommand('Import connections from other apps');
    await expect(await welcome.importFromApp('tableplus')).toContainText(/Imported \d+ connection/);
    await welcome.finishImport();
    // TablePlus's Postgres, MySQL, MariaDB and SQLite connections; Redis isn't supported.
    for (const name of ['Analytics', 'Orders over SSH', 'Billing TLS', 'Local file'])
      await expect(welcome.connection(name)).toBeVisible();
    await expect(welcome.connections('Cache')).toHaveCount(0);
  } finally {
    await closeApp(app);
  }
});

test(
  'opening from the command line: a URL opens a prefilled form and never connects, a .sqlite file opens',
  { tag: ['@CONN-10'] },
  async ({ dataDir }) => {
    const { app, page } = await launchWith(path.join(dataDir, 'url'), {
      args: ['postgres://ada@db.example.com:5432/shop'],
    });
    try {
      const { form, explorer } = pagesFor(page);
      await expect(form.body).toBeVisible();
      await expect(form.field('host')).toHaveValue('db.example.com');
      await expect(form.field('database')).toHaveValue('shop');
      await expect(explorer.panel).toHaveCount(0);
    } finally {
      await closeApp(app);
    }

    // Outside the app's folders: the core refuses those even for a file the OS opened with it.
    const file = path.join(userFolder(), 'cli.sqlite');
    writeFileSync(file, '');
    const second = await launchWith(path.join(dataDir, 'file'), { args: [file] });
    try {
      await pagesFor(second.page).explorer.expectConnected('cli.sqlite');
    } finally {
      await closeApp(second.app);
    }
  },
);

// Hunt 5, F15: a path typed into Quick connect never passed the core's file grant (ROB-89), saved a dead connection
// anyway and showed its error out of sight. The typed path is chosen again in main's open dialog; a file that doesn't
// open saves nothing and says why in a toast.
test(
  'Quick connect with a typed file path: chosen in the open dialog and opened; one that fails saves nothing',
  { tag: ['@CONN-10'] },
  async ({ page, app, core }) => {
    const { shell, confirm, explorer } = pagesFor(page);
    const file = path.join(userFolder(), 'quick.sqlite');
    writeFileSync(file, '');
    await stubFileDialogs(app, { open: [file] });
    await shell.runCommand('Quick connect', 'connections.quickConnect');
    await confirm.confirm({ input: file });
    await explorer.expectConnected('quick.sqlite');
    const saved = (await core.connections.list()).connections.length;

    const notADatabase = path.join(userFolder(), 'notes.sqlite');
    writeFileSync(notADatabase, 'not a database\n'.repeat(100));
    await stubFileDialogs(app, { open: [notADatabase] });
    await shell.runCommand('Quick connect', 'connections.quickConnect');
    await confirm.confirm({ input: notADatabase });
    await expect(shell.toast("Couldn't quick connect")).toBeVisible();
    expect((await core.connections.list()).connections).toHaveLength(saved);
  },
);

test(
  'secrets are encrypted through the OS secret store; a weak Linux backend is detected and the form warns',
  { tag: ['@CONN-6'] },
  async ({ page, mainHook }) => {
    const plaintext = `round-trip-${Date.now()}`;
    const { ciphertext, plaintext: back, status } = await mainHook('secretsRoundTrip', plaintext);
    expect(status.available).toBe(true);
    expect(back).toBe(plaintext);
    expect(Buffer.from(ciphertext, 'base64').toString('utf8')).not.toContain(plaintext);
    if (process.platform === 'darwin') expect(status.backend).toBe('keychain');
    if (process.platform === 'win32') expect(status.backend).toBe('dpapi');

    const { welcome, form } = pagesFor(page);
    await welcome.newConnection();
    await form.engine('postgres');
    if (status.weak) await expect(form.weakSecretsWarning()).toBeVisible();
    else await expect(form.weakSecretsWarning()).toHaveCount(0);
    await form.cancel();
  },
);
