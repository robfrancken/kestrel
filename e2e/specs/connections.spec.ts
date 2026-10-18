import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  lstatSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { expect, reloadApp, test, waitForWelcome } from '../fixtures/app';
import { pagesFor } from '../pages';
import { databaseEndpoint, draft, saveConnection, sqliteConnection } from '../seed/connections';
import { testEnv } from '../seed/test-env';
import { closeApp, launchWith, openSaved, stubFileDialogs } from './helpers';

// Connections (00 §4 CONN-1…4, 6, 7, 9, 10; APP-1): the welcome view, the connection form, its test, files and
// imports, and opening from the command line. SSH (CONN-5) is in ssh.spec.ts, windows (CONN-8) in app.spec.ts.

/** Every file under `dir`, recursively. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    const stat = lstatSync(full);
    return stat.isDirectory() ? filesUnder(full) : stat.isFile() ? [full] : [];
  });
}

test(
  'saved connections: create, edit, duplicate, group by drag and drop, search and delete',
  { tag: ['@CONN-1', '@APP-1'] },
  async ({ page, core, dataDir }) => {
    const { welcome, confirm } = pagesFor(page);
    const group = await core.groups.save({
      group: { name: 'Team', parentId: null, order: 0, collapsed: false },
    });
    await sqliteConnection(core, dataDir, { name: 'alpha' });
    await reloadApp(page);
    await expect(welcome.connection('Team')).toBeVisible();
    await expect(welcome.connection('alpha')).toBeVisible();

    // Create: the SQLite form shows a file field, not host and port.
    const form = await welcome.newConnection();
    await form.engine('sqlite');
    await expect(form.field('file')).toBeVisible();
    await expect(form.field('host')).toHaveCount(0);
    await form.name('beta');
    await form.fill({ file: path.join(dataDir, 'beta.sqlite') });
    await form.showAdvanced();
    await form.setSwitch('options.create', true);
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
  'the start page opens a connection from its recent card and from the list',
  { tag: ['@CONN-1'] },
  async ({ page, core, dataDir }) => {
    const { welcome, explorer, shell } = pagesFor(page);
    const connection = await sqliteConnection(core, dataDir, { name: 'cards' });
    await reloadApp(page);
    await welcome.openFromList('cards');
    await explorer.expectConnected('cards');
    await shell.runCommand('Close connection', 'connections.close');
    await waitForWelcome(page);
    await welcome.openRecent(connection.id);
    await explorer.expectConnected('cards');
  },
);

test(
  'the welcome view lists recent connections',
  { tag: ['@APP-1'] },
  async ({ page, app, core, dataDir, mainHook }) => {
    const connection = await sqliteConnection(core, dataDir, { name: 'recently' });
    await reloadApp(page);
    await openSaved(page, 'recently');
    // This window now shows the connection; a new window starts at the welcome view.
    const opened = app.waitForEvent('window');
    await mainHook('newWindow', {});
    const second = await opened;
    await waitForWelcome(second);
    await expect(pagesFor(second).welcome.recent(connection.id)).toBeVisible();
  },
);

test(
  'a connection has a color and an environment tag',
  { tag: ['@CONN-2'] },
  async ({ page, core, dataDir }) => {
    const { welcome } = pagesFor(page);
    const form = await welcome.newConnection();
    await form.engine('sqlite');
    await form.name('tagged');
    await form.fill({ file: path.join(dataDir, 'tagged.sqlite') });
    expect(await form.environments()).toEqual(['local', 'development', 'testing', 'staging', 'production']);
    await form.environment('staging');
    await form.color('#7c3aed');
    await form.save();
    await expect(welcome.connection('tagged')).toContainText('Staging');
    const saved = (await core.connections.list()).connections.find((c) => c.name === 'tagged');
    expect(saved).toMatchObject({ environment: 'staging', color: '#7c3aed' });
  },
);

test(
  'pasting a connection URL fills the form, query parameters included',
  { tag: ['@CONN-3'] },
  async ({ page }) => {
    const { welcome } = pagesFor(page);
    const form = await welcome.newConnection();

    await form.pasteUrl('postgresql://ada@db.example.com:6543/shop?sslmode=verify-full');
    await expect(form.selectedEngine()).toHaveAttribute('data-testid', 'connections.form.engine.postgres');
    await expect(form.field('host')).toHaveValue('db.example.com');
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
    async ({ page }) => {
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

      await form.tls('verify-full', { caFile: tls('ca.crt') });
      await expect(await form.test()).toContainText('Ready');
      await expect(form.testSteps()).toContainText(
        ['TCP', 'TLS', 'Auth', 'Ready'].map((s) => new RegExp(s, 'i')),
      );
      await expect(form.testSteps().filter({ hasText: /TLS/i })).toHaveAttribute('data-status', 'ok');

      await form.tls('verify-ca', { caFile: tls('other-ca.crt') });
      await form.test();
      await expect(form.testSteps().filter({ hasText: /TLS/i })).toHaveAttribute('data-status', 'error');

      await form.tls('require', { caFile: '', certFile: tls('client.crt'), keyFile: tls('client.key') });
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
      expect(await page.content()).not.toContain(canary);

      // Never written in plain text: no file in the data directory holds it.
      for (const file of filesUnder(dataDir)) expect(readFileSync(file).includes(canary), file).toBe(false);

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

test(
  '{brand} connection files: export and import, without secrets',
  { tag: ['@CONN-9'] },
  async ({ page, app, core, dataDir }) => {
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
    const file = path.join(dataDir, 'exported.json');
    await stubFileDialogs(app, { save: file, open: [file] });
    await welcome.rowMenu('exported', 'export');
    await expect.poll(() => existsSync(file)).toBe(true);
    expect(readFileSync(file, 'utf8')).toContain('db.example.com');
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

    const file = path.join(dataDir, 'cli.sqlite');
    writeFileSync(file, '');
    const second = await launchWith(path.join(dataDir, 'file'), { args: [file] });
    try {
      await pagesFor(second.page).explorer.expectConnected('cli.sqlite');
    } finally {
      await closeApp(second.app);
    }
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
