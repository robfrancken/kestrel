import path from 'node:path';

import { expect, reloadApp, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import {
  databaseEndpoint,
  draft,
  saveConnection,
  sqliteConnection,
  sshPostgresConnection,
} from '../seed/connections';
import { loadFixture } from '../seed/fixtures';

// Every page object against the real app, at least once (WP 2.9 acceptance criterion 4). Areas whose UI hasn't
// merged yet are `fixme` with the work package that brings it.

test('welcome, the connection form and the confirmation dialog: create, then delete, a SQLite connection', async ({
  page,
  dataDir,
}) => {
  const { welcome, confirm } = pagesFor(page);
  const form = await welcome.newConnection();
  await form.engine('sqlite');
  await form.name('shop');
  await form.fill({ file: path.join(dataDir, 'shop.sqlite') });
  await form.showAdvanced();
  await form.setSwitch('options.create', true);
  await expect(await form.test()).toContainText('Ready');
  await form.save();
  await expect(welcome.connection('shop')).toBeVisible();

  await welcome.deleteConnection('shop');
  await expect(confirm.root).toContainText('shop');
  await confirm.confirm();
  await expect(welcome.connection('shop')).toHaveCount(0);
});

test('explorer, Open Anything, tabs and the read-only editor', async ({ page, core, dataDir }) => {
  const { welcome, explorer, openAnything, shell, editor } = pagesFor(page);
  const connection = await sqliteConnection(core, dataDir, { name: 'shop' });
  await loadFixture(core, connection.id, 'sqlite');
  await reloadApp(page);

  await welcome.connect('shop');
  await explorer.expectConnected('shop');
  await explorer.open('ft_customers');
  await expect(shell.activeTab()).toContainText('ft_customers');
  await expect.poll(() => editor.text()).toContain('CREATE TABLE');

  await openAnything.choose('ft_orders');
  await expect(shell.activeTab()).toContainText('ft_orders');
  await expect(shell.tabs()).toHaveCount(2);
  await shell.activateTab(/ft_customers/);
  await shell.closeTab(/ft_customers/);
  await expect(shell.tabs()).toHaveCount(1);
});

test('shell: the palette, the sidebar and the status bar', async ({ page, core, dataDir }) => {
  const { shell, welcome, explorer } = pagesFor(page);
  const dark = () => page.evaluate(() => document.documentElement.classList.contains('dark'));
  const before = await dark();
  await shell.runCommand('Toggle theme');
  await expect.poll(dark).toBe(!before);

  const connection = await sqliteConnection(core, dataDir, { name: 'sidebar' });
  await reloadApp(page);
  await welcome.connect(connection.name);
  await explorer.expectConnected('sidebar');
  await expect(shell.sidebarPanel('explorer.tree')).toBeVisible();
  await expect(shell.statusBar).toBeVisible();
  await expect(shell.statusBar.getByTestId('safety.status.trigger')).toBeVisible();
  await shell.toggleSidebar();
  await expect(shell.sidebar).toBeHidden();
  await shell.toggleSidebar();
  await expect(shell.sidebar).toBeVisible();
});

test('settings: change a value and see the core store it', async ({ page, core }) => {
  const { settings } = pagesFor(page);
  await settings.open();
  await settings.section('editor');
  await settings.setText('editor.tabSize', '4');
  await expect.poll(async () => (await core.settings.get())['editor.tabSize']).toBe(4);
  await settings.close();
});

test.describe('prompts', () => {
  test.describe('for SSH host keys', () => {
    test.use({ requires: ['ssh'] });

    test('are answered in the host-key dialog, once per hop', async ({ page, core }) => {
      const { welcome, prompts, explorer } = pagesFor(page);
      const connection = await sshPostgresConnection(core, 'private');
      await reloadApp(page);
      await welcome.connect('private');
      expect(await prompts.answerHostKey('acceptOnce')).toContain('22022');
      expect(await prompts.answerHostKey('acceptOnce')).toContain('bastion-b');
      await explorer.expectConnected(connection.name);
    });
  });

  test.describe('for secrets', () => {
    test.use({ requires: ['postgres'] });

    test('are answered in the secret dialog', async ({ page, core }) => {
      const { welcome, prompts, explorer } = pagesFor(page);
      const endpoint = await databaseEndpoint('postgres');
      if (!endpoint) throw new Error('No Postgres endpoint.');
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
    });
  });
});

// Pending UIs: the page objects exist; these flows run once the work package lands.
test.fixme('grid: cell access, selection, editing and copy (needs the table browser, WP 2.2)', () => {});
test.fixme('editor: typing, running and the error marker (needs the query workspace, WP 2.3a)', () => {});
test.fixme('review-SQL dialog on committing edits (needs the table browser, WP 2.2)', () => {});
test.fixme('jobs panel (needs the transfer UI, WP 2.5b)', () => {});
