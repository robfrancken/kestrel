import type { Page } from 'playwright';

import {
  blur,
  chooseShop,
  LOCAL_SQLITE,
  openProdEu,
  PROD_EU,
  press,
  runCommand,
  showOpenAnything,
  typeInto,
  type DocsWindow,
  type Scene,
} from './harness.ts';

// The database applet's start page, connections, navigation and safe mode (database/connections.md,
// database/navigation.md, database/safety.md, database/index.md and getting-started.md).

// Dialog scenes keep only the dialog and a margin of the dimmed window around it, to keep the files small. The
// connection form is a page since UI-4a, so its scenes show the whole window.

/** Scrolls the connection form's page so the element is at the top. */
async function scrollToTop(page: Page, testId: string): Promise<void> {
  await page.getByTestId(testId).evaluate((el) => el.scrollIntoView({ block: 'start' }));
}

async function newConnectionForm(page: Page): Promise<void> {
  await page.getByTestId('connections.tree').waitFor();
  await page.getByTestId('connections.welcome.new').click();
  await page.getByTestId('connections.form.body').waitFor();
  await typeInto(page, 'connections.form.name', 'shop-eu');
  // The colour, TLS and startup fold under "More".
  await press(page, 'connections.form.more.toggle');
  await press(page, 'connections.form.color.#7c3aed');
  await page.getByTestId('connections.form.environment.production').click();
  await typeInto(page, 'connections.form.field.host', 'db-eu-private.internal');
  await typeInto(page, 'connections.form.field.database', 'shop');
  await typeInto(page, 'connections.form.field.user', 'shop_rw');
  await typeInto(page, 'connections.form.secret.dbPassword', 'example-password');
}

async function addSsh(page: Page): Promise<void> {
  await press(page, 'connections.form.ssh.enabled', 'Space');
  await typeInto(page, 'connections.form.ssh.0.host', 'bastion-a.example.com');
  await typeInto(page, 'connections.form.ssh.0.user', 'deploy');
  await press(page, 'connections.form.ssh.add');
  await typeInto(page, 'connections.form.ssh.1.alias', 'bastion-eu');
}

/** Opens Startup and sets startup SQL and a pre-connect command that fetches an AWS RDS token. */
async function addStartup(page: Page): Promise<void> {
  await press(page, 'connections.form.startup.toggle');
  await page.getByTestId('connections.form.startup.sql').locator('.cm-content').focus();
  await page.keyboard.type("SET search_path = app, public;\nSET statement_timeout = '30s';");
  await page.getByTestId('connections.form.startup.allowed').waitFor();
  await press(page, 'connections.form.preConnect.enabled', 'Space');
  await press(page, 'connections.form.preConnect.args.paste');
  await typeInto(
    page,
    'shell.dialog.input',
    'aws rds generate-db-auth-token --hostname {host} --port {port} --username {user} --region eu-west-1',
  );
  await press(page, 'shell.dialog.confirm');
  await page.getByTestId('connections.form.preConnect.args.8').waitFor();
  await page.getByTestId('connections.form.preConnect.output.password').click();
}

/** Shows the safety dialog a query tab's run would, through the app's own safety service. */
function showConfirmation(page: Page): void {
  void page.evaluate(() => {
    const statement = (index: number, sql: string, kind: string, reasons: string[]) => ({
      index,
      sql,
      start: 0,
      end: sql.length,
      classification: { kind, destructive: reasons.length > 0, reasons, returnsRows: kind === 'read' },
    });
    void (window as unknown as DocsWindow).__docs.shell.services.get('executionConfirm').confirm({
      status: 'needsConfirmation',
      token: 'docs',
      level: 'confirmWrites',
      environment: 'production',
      connectionName: 'prod-eu',
      requireTypedName: true,
      origin: 'editor',
      statements: [
        statement(0, "UPDATE orders SET status = 'shipped' WHERE id = 1042", 'write', []),
        statement(1, 'DELETE FROM sessions', 'write', ['missingWhere', 'deleteAll']),
      ],
    });
  });
}

/** Opens prod-eu, filters the tree to "ord" and opens the orders table's menu. */
async function ordersMenu(page: Page): Promise<void> {
  await openProdEu(page);
  await typeInto(page, 'explorer.filter', 'ord');
  await page.getByTestId('explorer.node.table.public.orders').click({ button: 'right' });
  await page.getByTestId('explorer.menu.item.explorer.showDdl').waitFor();
}

export const SCENES: Scene[] = [
  {
    // The list of databases with a Project active: shop's databases first, one opened just now.
    name: 'database-start',
    scenario: 'projects',
    settings: { 'labs.projects': true },
    async run(page) {
      await page.getByTestId('connections.welcome').waitFor();
      // A Project is a workspace (UI-19): the page lists shop's databases. Under No project, which lists only those
      // linked to no Project, local SQLite isn't there to open.
      await chooseShop(page);
      await page.getByTestId(`connections.tree.name.${LOCAL_SQLITE}`).click();
      await page.getByTestId('explorer.header.name').waitFor();
      await runCommand(page, 'close connection');
      await page.getByTestId('connections.welcome').waitFor();
      await page.getByTestId(`connections.tree.row.${LOCAL_SQLITE}`).waitFor();
      await blur(page);
      await page.mouse.move(640, 790);
    },
  },
  {
    name: 'database-first-run',
    lightOnly: true,
    scenario: 'empty',
    async run(page) {
      await page.getByTestId('connections.firstRun.add').waitFor();
    },
  },
  {
    name: 'connection-form',
    lightOnly: true,
    async run(page) {
      await newConnectionForm(page);
      await blur(page);
    },
  },
  {
    name: 'connection-tls',
    lightOnly: true,
    async run(page) {
      await newConnectionForm(page);
      await page.getByTestId('connections.form.tls.mode').selectOption('verify-full');
      await typeInto(page, 'connections.form.tls.caFile', '~/certs/shop-ca.pem');
      await blur(page);
      await scrollToTop(page, 'connections.form.tls.mode');
    },
  },
  {
    name: 'connection-ssh',
    lightOnly: true,
    async run(page) {
      await newConnectionForm(page);
      await addSsh(page);
      await blur(page);
      await scrollToTop(page, 'connections.form.ssh.enabled');
    },
  },
  {
    name: 'connection-startup',
    lightOnly: true,
    async run(page) {
      await newConnectionForm(page);
      await addStartup(page);
      await blur(page);
      await scrollToTop(page, 'connections.form.startup.toggle');
    },
  },
  {
    name: 'test-connection',
    async run(page) {
      await newConnectionForm(page);
      await addSsh(page);
      await addStartup(page);
      await press(page, 'connections.form.startup.toggle');
      await press(page, 'connections.form.test');
      await page.getByTestId('connections.test.result').getByText('Ready').waitFor();
      await blur(page);
      await page.getByTestId('connections.test.result').evaluate((el) => el.scrollIntoView({ block: 'end' }));
    },
  },
  {
    name: 'import-connections',
    clip: { x: 288, y: 200, width: 704, height: 400 },
    async run(page) {
      await runCommand(page, 'import connections from other apps');
      await page.getByTestId('import-connections.wizard').waitFor();
      await press(page, 'import-connections.source.tableplus');
      await page.getByTestId('import-connections.candidate.tp-2.check').waitFor();
      await blur(page);
    },
  },
  {
    name: 'ssh-host-key',
    lightOnly: true,
    clip: { x: 368, y: 248, width: 544, height: 304 },
    async run(page) {
      await showOpenAnything(page);
      await page.keyboard.type('prod-eu');
      await page.getByTestId(`openAnything.item.connection.${PROD_EU}`).click();
      await page.getByTestId('connections.prompt.hostKey').waitFor();
    },
  },
  {
    name: 'known-hosts',
    lightOnly: true,
    clip: { x: 240, y: 260, width: 800, height: 280 },
    async run(page) {
      await runCommand(page, 'manage known SSH hosts');
      await page.getByTestId('connections.knownHosts').waitFor();
      await blur(page);
    },
  },
  {
    name: 'explorer',
    async run(page) {
      await openProdEu(page);
      // The tables open; the other kinds of object sit in one line under them, past the window's bottom here.
      await page.getByTestId('explorer.node.table.public.addresses').waitFor();
      await blur(page);
      await page.mouse.move(800, 600);
    },
  },
  { name: 'explorer-menu', liveClock: true, lightOnly: true, run: ordersMenu },
  {
    name: 'show-ddl',
    lightOnly: true,
    liveClock: true,
    async run(page) {
      await ordersMenu(page);
      await page.getByTestId('explorer.menu.item.explorer.showDdl').click();
      await page
        .getByTestId('explorer.ddl.editor')
        .getByText('CREATE TABLE')
        .first()
        .waitFor({ timeout: 20_000 });
      await blur(page);
      await page.mouse.move(800, 600);
    },
  },
  {
    name: 'open-anything',
    lightOnly: true,
    async run(page) {
      await openProdEu(page);
      await showOpenAnything(page);
      await page.keyboard.type('ord');
    },
  },
  {
    name: 'safe-mode-menu',
    clip: { x: 0, y: 400, width: 640, height: 400 },
    async run(page) {
      await openProdEu(page);
      await page.getByTestId('safety.status.trigger').click();
      await page.getByTestId('safety.status.menu').waitFor();
    },
  },
  {
    name: 'safety-confirm',
    lightOnly: true,
    async run(page) {
      await openProdEu(page);
      showConfirmation(page);
      await page.getByTestId('safety.confirm.dialog').waitFor();
    },
  },
];
