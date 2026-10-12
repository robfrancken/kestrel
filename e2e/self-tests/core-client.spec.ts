import { expect, reloadApp, test } from '../fixtures/app';
import { connectCoreClient } from '../fixtures/core-client';
import { draft, sqliteConnection } from '../seed/connections';
import { runSql } from '../seed/fixtures';

// The core-client bridge fails fast instead of hanging, so a failed test's teardown still gets to collect its
// artifacts.

test('a call pending when the page reloads rejects instead of hanging', async ({ page }) => {
  test.setTimeout(60_000);
  const client = await connectCoreClient(page);
  await client.ready;
  // An unroutable address: the test connection waits for its connect timeout.
  const unreachable = draft('postgres', {
    host: '10.255.255.1',
    port: 5432,
    user: 'nobody',
    database: 'none',
  });
  const pending = client.connections.test({ draft: unreachable }).then(
    () => 'resolved',
    () => 'rejected',
  );
  const started = Date.now();
  await page.reload();
  expect(await pending).toBe('rejected');
  expect(Date.now() - started).toBeLessThan(5_000);
});

test('runSql gives up after its timeout, naming the SQL', async ({ core, dataDir }) => {
  test.setTimeout(60_000);
  const connection = await sqliteConnection(core, dataDir);
  const slow =
    'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 500000000) SELECT count(*) FROM c';
  await expect(runSql(core, connection.id, slow, { timeoutMs: 2_000 })).rejects.toThrow(
    /did not finish within 2000 ms[\s\S]*WITH RECURSIVE/,
  );
});

test('event subscriptions follow the core client across a reload, with no call needed', async ({
  page,
  core,
  dataDir,
}) => {
  const states: string[] = [];
  core.on('connection.state', (event) => states.push(event.state));
  await reloadApp(page);
  // Another port of the same window opens a connection; `core` itself isn't called after the reload.
  const other = await connectCoreClient(page);
  try {
    const connection = await sqliteConnection(other, dataDir);
    await other.connections.open({ id: connection.id });
    await expect.poll(() => states).toContain('ready');
  } finally {
    other.close();
  }
});
