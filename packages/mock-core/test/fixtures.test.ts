import { CellKindSchema, ConnectionConfigSchema, DriverInfoSchema } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { FIXTURE_CONNECTIONS, FIXTURE_GROUPS } from '../src/fixtures/connections';
import { DRIVERS } from '../src/fixtures/drivers';
import { addHugeObjects, BIG_EVENTS_ROWS, HUGE_TABLES } from '../src/fixtures/huge';
import { SCENARIOS, SCENARIO_NAMES } from '../src/fixtures/scenarios';
import { buildServer, structureOf } from '../src/fixtures/servers';
import { SHOP_TABLES } from '../src/fixtures/shop';

// The fixtures of WP 0.2 item 7, checked on their own before any handler uses them.

describe('fixture connections and drivers', () => {
  it('are valid contract objects', () => {
    for (const c of FIXTURE_CONNECTIONS) expect(ConnectionConfigSchema.parse(c)).toEqual(c);
    for (const d of DRIVERS) expect(DriverInfoSchema.parse(d)).toEqual(d);
    expect(DRIVERS.map((d) => d.engine)).toEqual([
      'clickhouse',
      'cockroachdb',
      'duckdb',
      'libsql',
      'mysql',
      'mariadb',
      'postgres',
      'redshift',
      'sqlite',
    ]);
  });

  it('are the four named connections in two groups', () => {
    expect(FIXTURE_GROUPS).toHaveLength(2);
    expect(
      FIXTURE_CONNECTIONS.map((c) => [c.name, c.engine, c.environment, c.ssh?.hops.length ?? 0]),
    ).toEqual([
      ['prod-eu', 'postgres', 'production', 2],
      ['staging-shop', 'mysql', 'staging', 0],
      ['dev-maria', 'mariadb', 'development', 0],
      ['local.sqlite', 'sqlite', 'local', 0],
    ]);
  });

  it('defines the five scenarios of spec 03 §13', () => {
    expect([...SCENARIO_NAMES]).toEqual([
      'default',
      'empty',
      'huge',
      'slow',
      'errors',
      'projects',
      'code',
      'themes',
      'files',
      'sites',
      'sites-nodocker',
      'sites-nophp',
      'sites-shared',
      'review',
      'review-empty',
      'deploy',
      'bigPlan',
      'erDiagram',
      // WPs 5.16 and 5.17 (2.42.0).
      'ai',
      // WP 5.1 (2.44.0).
      'externalDrivers',
      // WP 5.19 (2.45.0).
      'cloudToolsMissing',
      // WP 5.20 (2.47.0).
      'sync',
      // WP 5.2 (2.48.0).
      'plugins',
      // WP 16.6 (2.58.0).
      'monitor',
      'monitor-empty',
      'monitor-first-check',
      'monitor-sign-in',
      // 2.84.0.
      'agent-proposal',
    ]);
    expect(Object.keys(SCENARIOS).sort()).toEqual([...SCENARIO_NAMES].sort());
  });
});

describe('the shop schema', () => {
  it('has about 30 tables covering every CellKind, with one table that has no key', () => {
    expect(SHOP_TABLES.length).toBeGreaterThanOrEqual(28);
    const kinds = new Set(SHOP_TABLES.flatMap((t) => t.columns.map((c) => c.kind)));
    expect([...kinds].sort()).toEqual([...CellKindSchema.options].sort());
    expect(SHOP_TABLES.filter((t) => t.primaryKey === null).map((t) => t.name)).toEqual(['event_log']);
  });

  it('builds each engine’s databases', () => {
    expect([...buildServer('c', 'postgres').databases.keys()]).toEqual(['postgres', 'shop']);
    expect([...buildServer('c', 'mysql').databases.keys()]).toEqual(['shop', 'shop_archive']);
    expect([...buildServer('c', 'mariadb').databases.keys()]).toEqual(['shop_dev']);
    expect([...buildServer('c', 'sqlite').databases.keys()]).toEqual(['main']);
  });

  it('generates the same rows every time, with unique primary keys', () => {
    const rows = (engine: 'postgres' | 'sqlite') =>
      buildServer('c', engine)
        .databases.get(engine === 'postgres' ? 'shop' : 'main')
        ?.schemas.get(engine === 'postgres' ? 'public' : '')
        ?.relations.get('inventory')
        ?.rows.stored();
    const a = rows('postgres');
    expect(a).toEqual(rows('sqlite'));
    const keys = new Set(a?.map((r) => JSON.stringify([r[0], r[1]])));
    expect(keys.size).toBe(a?.length);
  });

  it('uses each engine’s type names', () => {
    const typeOf = (engine: 'postgres' | 'mysql' | 'sqlite', db: string, schema: string) => {
      const server = buildServer('c', engine);
      const orders = server.databases.get(db)?.schemas.get(schema)?.relations.get('orders');
      return orders
        ? structureOf(server, orders).columns.find((c) => c.name === 'status')?.dataType
        : undefined;
    };
    expect(typeOf('postgres', 'shop', 'public')).toBe('order_status');
    expect(typeOf('mysql', 'shop', '')).toBe(
      "enum('pending','paid','shipped','delivered','cancelled','refunded')",
    );
    expect(typeOf('sqlite', 'main', '')).toBe('TEXT');
  });

  it('adds 10,000 tables and a 1,000,000-row table for the huge scenario, without materializing them', () => {
    const server = buildServer('c', 'postgres');
    addHugeObjects(server);
    const shop = server.databases.get('shop');
    expect(shop?.schemas.get('bulk')?.relations.size).toBe(HUGE_TABLES);
    const big = shop?.schemas.get('public')?.relations.get('big_events');
    expect(big?.rows.count()).toBe(BIG_EVENTS_ROWS);
    expect(big?.rows.stored()).toBeNull();
    expect(big?.rows.at(BIG_EVENTS_ROWS - 1)).toHaveLength(20);
  });
});
