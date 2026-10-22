import { existsSync } from 'node:fs';

import type { Page } from '@playwright/test';
import type { CoreClient } from '@suite/rpc';

import { expect, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { loadFixture, querySql } from '../seed/fixtures';
import { testEnv } from '../seed/test-env';
import { newQuery } from './helpers';

// libSQL / Turso (00 §4 LIBSQL-1…5, WP 5.7). The first test needs no server: plain HTTP to another computer is
// refused before anything is sent. The others run against the test environment's libSQL server (libsql-server
// v0.24.32 on 127.0.0.1:38080, `pnpm test:env:up`) in a namespace of their own, and are skipped without it.

test(
  'plain HTTP to another computer is refused before anything is sent',
  { tag: ['@LIBSQL-3'] },
  async ({ page }) => {
    const { welcome } = pagesFor(page);
    const form = await welcome.newConnection();
    await form.engine('libsql');
    await form.name('remote');
    await form.fill({ host: 'db.example.com', port: 8080 });
    await form.tls('disable');
    await form.test();
    await expect(form.testOutcome()).toContainText(
      'only for a server on this computer or inside an SSH tunnel',
    );
    await form.cancel();
  },
);

test.describe('against the test environment’s libSQL server', () => {
  const NAME = 'turso-local';
  let token = '';
  let namespace = '';
  let admin = '';

  const namespaces = async (method: 'POST' | 'DELETE', path: string): Promise<void> => {
    const response = await fetch(`${admin}/${path}`, {
      method,
      ...(method === 'POST' ? { headers: { 'content-type': 'application/json' }, body: '{}' } : {}),
    });
    if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status}`);
  };

  test.beforeAll(async () => {
    const env = await testEnv();
    test.skip(
      !existsSync(env.libsqlKeyFiles().privateKey),
      'Needs the Docker environment (pnpm test:env:up): its libSQL server.',
    );
    token = env.libsqlToken();
    namespace = env.testDatabaseName('e2e_libsql');
    admin = `http://${env.LIBSQL_SERVER.host}:${env.LIBSQL_SERVER.adminPort}/v1/namespaces`;
    await namespaces('POST', `${namespace}/create`);
  });

  test.afterAll(async () => {
    if (namespace !== '') await namespaces('DELETE', namespace);
  });

  /** Fills the form from a pasted libsql:// URL with the token, saves it and seeds its namespace. */
  async function saveFromUrl(page: Page, core: CoreClient): Promise<string> {
    const { welcome } = pagesFor(page);
    const { LIBSQL_SERVER } = await testEnv();
    const form = await welcome.newConnection();
    await form.pasteUrl(`libsql://${LIBSQL_SERVER.host}:${LIBSQL_SERVER.port}?tls=0&authToken=${token}`);
    await expect(form.selectedEngine()).toHaveAttribute('data-testid', 'connections.form.engine.libsql');
    await expect(form.field('host')).toHaveValue(LIBSQL_SERVER.host);
    await expect(form.field('port')).toHaveValue(String(LIBSQL_SERVER.port));
    await expect(form.tlsMode()).toHaveValue('disable');
    await expect(page.getByTestId('connections.form.secret.dbPassword')).toHaveAttribute(
      'placeholder',
      'Entered',
    );
    await form.showAdvanced();
    await form.fill({ database: namespace });
    await form.name(NAME);
    await expect(await form.test()).toContainText('Ready');
    await form.save();
    const { connections } = await core.connections.list();
    const saved = connections.find((connection) => connection.name === NAME);
    if (!saved) throw new Error('The saved connection is missing.');
    expect(saved.storedSecrets).toContain('dbPassword');
    await loadFixture(core, saved.id, 'sqlite');
    return saved.id;
  }

  test(
    'paste a libsql:// URL with a token, connect, browse and query; ATTACH is refused; the token shows nowhere',
    { tag: ['@LIBSQL-1', '@LIBSQL-2', '@LIBSQL-5'], annotation: { type: 'os', description: 'Linux' } },
    async ({ page, core }) => {
      await saveFromUrl(page, core);
      const { welcome, explorer, shell } = pagesFor(page);
      await welcome.connect(NAME);
      await explorer.expectConnected(NAME);
      await explorer.filter('suite_');
      await expect(explorer.node('suite_customers')).toBeVisible();
      await expect(explorer.node('suite_orders')).toBeVisible();

      const editor = await newQuery(page);
      await editor.type('SELECT name FROM suite_customers WHERE id = 1');
      await editor.run();
      await expect.poll(() => shell.resultGrid().cellText(0, 'name')).toBe('Ada');

      // The gate classifies libSQL's SQL with SQLite's rules: ATTACH reaches another namespace, so it's refused.
      const attach = await newQuery(page);
      await attach.type("ATTACH 'other' AS other");
      await attach.run();
      await expect(shell.queryRunError()).toContainText(/ATTACH and VACUUM INTO aren.t allowed/);

      await shell.openConsoleLog();
      await shell.openHistory();
      expect(await page.content()).not.toContain(token);
      expect(JSON.stringify(await core.history.search({ limit: 500 }))).not.toContain(token);
    },
  );

  test(
    'cancel ends the wait within a second, and an oversized result says what to do',
    { tag: ['@LIBSQL-4'], annotation: { type: 'os', description: 'Linux' } },
    async ({ page, core }) => {
      const id = await saveFromUrl(page, core);
      const { welcome, explorer, shell } = pagesFor(page);
      await welcome.connect(NAME);
      await explorer.expectConnected(NAME);

      // About 20 s of work with a one-row result.
      const editor = await newQuery(page);
      await editor.type(
        'WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n LIMIT 400000000) SELECT count(*) FROM n',
      );
      await editor.run();
      await expect(shell.queryProgress()).toBeVisible();
      const cancelled = Date.now();
      await page.keyboard.press('ControlOrMeta+.');
      await expect(shell.querySummary()).toContainText('Cancelled', { timeout: 5_000 });
      expect(Date.now() - cancelled).toBeLessThan(1_500);

      // The server still answers on the same connection. (A transaction kept open across the server's 10 s idle
      // limit is the sqld conformance run's: e2e specs never sleep.)
      expect(await querySql(core, id, 'SELECT count(*) AS n FROM suite_customers WHERE id = 1')).toEqual([
        [1],
      ]);

      // The server returns at most 10 MB per statement.
      const big = await newQuery(page);
      await big.type('SELECT randomblob(11000000) AS big');
      await big.run();
      await expect(shell.queryTab()).toContainText('larger than the libSQL server returns at once');
    },
  );
});
