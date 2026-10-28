import { expect, it, vi } from 'vitest';

// WP 5.3 plan §2.1 and §7 (laziness): the desktop build hands the core a stand-in for tedious that loads it the first
// time code touches it (apps/desktop LAZY_DEPENDENCIES, PR 6), and the core loads every driver at start. So importing
// this one, describing it and building a connection's settings must touch nothing of tedious.

const touched: string[] = [];

vi.mock('tedious', () => {
  const trap = (name: string): unknown =>
    new Proxy(function stand() {}, {
      get(_target, key) {
        touched.push(`${name}.${String(key)}`);
        throw new Error(`${name} was used while the driver loaded`);
      },
      apply() {
        touched.push(`${name}()`);
        throw new Error(`${name} was called while the driver loaded`);
      },
      construct() {
        touched.push(`new ${name}`);
        throw new Error(`${name} was constructed while the driver loaded`);
      },
    });
  return Object.fromEntries(['Connection', 'Request', 'TYPES'].map((name) => [name, trap(name)]));
});

it(
  'loads, describes itself and builds connection settings without touching tedious',
  { timeout: 30_000 },
  async () => {
    const driver = await import('../src');
    const { connectionConfig } = await import('../src/connect');
    expect(driver.sqlserverInfo.engine).toBe('sqlserver');
    expect(driver.parseSqlserverUrl('mssql://u@db.example.test/shop').draft).toMatchObject({
      engine: 'sqlserver',
    });
    expect(
      connectionConfig({
        host: 'db.example.test',
        port: null,
        socketPath: null,
        user: 'u',
        password: null,
        database: null,
        file: null,
        ssl: { mode: 'verify-full', ca: null, cert: null, key: null, servername: null },
        options: {},
        readOnly: false,
        applicationName: 'suite-test',
        connectTimeoutMs: 1000,
        statementTimeoutMs: null,
      }).server,
    ).toBe('db.example.test');
    expect(touched).toEqual([]);
  },
);
