import { expect, type Page } from '@playwright/test';

// Checks shared by the smoke and packaged tests: the Vue renderer ran, and the core answers it.

interface TestWindow {
  suiteTest?: {
    drivers(): Promise<string[]>;
    testConnection(draft: unknown): Promise<{
      ok: boolean;
      serverVersion: string | null;
      steps: { status: string; error?: { code: string } }[];
    }>;
    mountError(): string | null;
    coreStatus(): string | null;
  };
}

/**
 * The engines the core's built-in drivers serve, sorted (packages/core/src/drivers/; mysql.ts serves mysql and
 * mariadb).
 */
export const BUILTIN_ENGINES = [
  'clickhouse',
  'cockroachdb',
  'duckdb',
  'libsql',
  'mariadb',
  'mysql',
  'postgres',
  'redshift',
  'sqlite',
];

/** An in-memory DuckDB connection: no file, so no grant. */
const DUCKDB_MEMORY = {
  name: 'duckdb',
  engine: 'duckdb',
  groupId: null,
  color: null,
  environment: 'development',
  safeMode: 'default',
  host: null,
  port: null,
  socketPath: null,
  database: null,
  user: null,
  file: ':memory:',
  ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
};

/** A ClickHouse server on a port nothing listens on, over plain HTTP to this computer: no server, no password. */
const CLICKHOUSE_NOWHERE = {
  ...DUCKDB_MEMORY,
  name: 'clickhouse',
  engine: 'clickhouse',
  host: '127.0.0.1',
  port: 1,
  file: null,
};

/** `drivers.list` over a real window port (test builds only). */
export async function expectCoreReachable(page: Page): Promise<void> {
  await page.waitForFunction(() => (window as TestWindow).suiteTest !== undefined);
  const engines = await page.evaluate(() => (window as TestWindow).suiteTest?.drivers());
  expect(engines?.sort()).toEqual(BUILTIN_ENGINES);
  // DuckDB's native library loads on its first connection (WP 5.4): an in-memory one proves the build ships it, and
  // that the lazy stand-in hands the driver the real module.
  const tested = await page.evaluate(
    (draft) => (window as TestWindow).suiteTest?.testConnection(draft),
    DUCKDB_MEMORY,
  );
  expect(tested?.ok).toBe(true);
  expect(tested?.serverVersion).toMatch(/^DuckDB \d/);
  // ClickHouse's client is a lazy dependency too (WP 5.5): a refused connection proves it loads and sends its request
  // through the egress gate, rather than failing to load.
  const refused = await page.evaluate(
    (draft) => (window as TestWindow).suiteTest?.testConnection(draft),
    CLICKHOUSE_NOWHERE,
  );
  expect(refused?.ok).toBe(false);
  expect(refused?.steps.find((step) => step.status === 'error')?.error?.code).toBe('CONNECTION_REFUSED');
}

/**
 * The app shell mounted on Home, which the app opens on, or, while the core can't serve its startup calls yet
 * (settings.get arrives with WP 1.7), the renderer's start-failure screen naming UNSUPPORTED. Either proves the Vue
 * bundle loaded and ran mountApp().
 */
export async function expectShellOrPendingCore(page: Page): Promise<'shell' | 'pending-core'> {
  await expect(
    page.locator('[data-testid="shell.root"], [data-testid="app.startFailed"]').first(),
  ).toBeVisible();
  if ((await page.getByTestId('shell.root').count()) > 0) {
    await expect(page.getByTestId('shell.home')).toBeVisible();
    return 'shell';
  }
  await expect(page.getByTestId('app.startFailed')).toContainText('UNSUPPORTED');
  return 'pending-core';
}
