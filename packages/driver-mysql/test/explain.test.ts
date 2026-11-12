import type { CellValue } from '@suite/contracts';
import type { DriverSession, ExecuteOptions, IntrospectionStatement, ServerInfo } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { mariadbDescriptor, mysqlDescriptor } from '../src';
import { mysqlCapabilitiesFor } from '../src/capabilities';
import { explainMysql, explainSql } from '../src/explain';

// explainPlan on MySQL and MariaDB without a server (WP 5.9 plan, Task D2): the EXPLAIN it sends for each flavour and
// version, the format it reads back, and the features it declares. explain.integration.test.ts runs it on the servers.

const mysql = (versionNumber: number | null): ServerInfo => ({ version: '', versionNumber, flavor: 'mysql' });
const mariadb = (versionNumber: number | null): ServerInfo => ({
  version: '',
  versionNumber,
  flavor: 'mariadb',
});

/** A session that answers every statement with one cell, and remembers what it was sent. */
function fakeSession(server: ServerInfo, cell: CellValue) {
  const sent: string[] = [];
  const session = {
    server,
    execute: async (sql: string, opts: ExecuteOptions) => {
      sent.push(sql);
      opts.onColumns([]);
      await opts.onRows([[cell]]);
      return { kind: 'rows', rowCount: 1 };
    },
  } as unknown as DriverSession;
  return { session, sent };
}

const signal = () => new AbortController().signal;
const TREE = '-> Table scan on c  (cost=0.45 rows=2) (actual time=0.03..0.04 rows=2 loops=1)';
const JSON_PLAN = '{"query_block": {"select_id": 1, "table": {"table_name": "c", "access_type": "ALL"}}}';

describe('explainSql', () => {
  it('asks for JSON when it only plans, on both', () => {
    expect(explainSql('SELECT 1', mysql(80043), false)).toBe('EXPLAIN FORMAT=JSON SELECT 1');
    expect(explainSql('SELECT 1', mariadb(110803), false)).toBe('EXPLAIN FORMAT=JSON SELECT 1');
  });

  it('analyses with MySQL’s tree, named from 8.0.21, and MariaDB’s ANALYZE FORMAT=JSON', () => {
    expect(explainSql('SELECT 1', mysql(80043), true)).toBe('EXPLAIN ANALYZE FORMAT=TREE SELECT 1');
    expect(explainSql('SELECT 1', mysql(80019), true)).toBe('EXPLAIN ANALYZE SELECT 1');
    expect(explainSql('SELECT 1', mariadb(101114), true)).toBe('ANALYZE FORMAT=JSON SELECT 1');
  });
});

describe('explainMysql', () => {
  it('reads MySQL’s JSON plan, resolving the statement’s aliases', async () => {
    const { session, sent } = fakeSession(mysql(80043), JSON_PLAN);
    const plan = await explainMysql(session, 'SELECT * FROM suite_customers c', {
      analyze: false,
      signal: signal(),
    });
    expect(sent).toEqual(['EXPLAIN FORMAT=JSON SELECT * FROM suite_customers c']);
    expect(plan).toMatchObject({ engine: 'mysql', analyzed: false });
    expect(plan.root.children[0]?.relation).toMatchObject({ name: 'suite_customers' });
  });

  it('reads MySQL’s tree when it analyses', async () => {
    const { session } = fakeSession(mysql(80043), TREE);
    const plan = await explainMysql(session, 'SELECT * FROM suite_customers c', {
      analyze: true,
      signal: signal(),
    });
    expect(plan).toMatchObject({ engine: 'mysql', analyzed: true, raw: { format: 'text' } });
    expect(plan.root).toMatchObject({ type: 'Table scan', relation: { name: 'suite_customers' }, loops: 1 });
  });

  it('reads MariaDB’s JSON, from a json cell too', async () => {
    const { session, sent } = fakeSession(mariadb(110803), { $t: 'json', v: JSON_PLAN });
    const plan = await explainMysql(session, 'SELECT 1', { analyze: true, signal: signal() });
    expect(sent).toEqual(['ANALYZE FORMAT=JSON SELECT 1']);
    expect(plan).toMatchObject({ engine: 'mariadb', analyzed: true });
  });

  it('refuses ANALYZE before 8.0.18 without sending anything', async () => {
    const { session, sent } = fakeSession(mysql(80017), TREE);
    await expect(
      explainMysql(session, 'SELECT 1', { analyze: true, signal: signal() }),
    ).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
    expect(sent).toEqual([]);
  });

  it('reports the EXPLAIN it sent', async () => {
    const { session } = fakeSession(mysql(80043), JSON_PLAN);
    const reported: IntrospectionStatement[] = [];
    await explainMysql(session, 'SELECT 1', {
      analyze: false,
      signal: signal(),
      onStatement: (statement) => reported.push(statement),
    });
    expect(reported).toEqual([
      expect.objectContaining({ sql: 'EXPLAIN FORMAT=JSON SELECT 1', status: 'ok' }),
    ]);
  });

  it('refuses an answer that holds no plan', async () => {
    const { session } = fakeSession(mysql(80043), 42);
    await expect(
      explainMysql(session, 'SELECT 1', { analyze: false, signal: signal() }),
    ).rejects.toMatchObject({
      code: 'INTERNAL',
    });
  });
});

describe('the explain features', () => {
  /** The explain features among a capability list that also has the activity and users ones. */
  const explainFeatures = (features: readonly string[] | undefined) =>
    (features ?? []).filter((feature) => feature.startsWith('explain'));

  it('declares explainPlan everywhere and explainAnalyze where the server has it', () => {
    expect(explainFeatures(mysqlCapabilitiesFor(mysql(80018)).features)).toEqual([
      'explainPlan',
      'explainAnalyze',
    ]);
    expect(explainFeatures(mysqlCapabilitiesFor(mysql(90400)).features)).toEqual([
      'explainPlan',
      'explainAnalyze',
    ]);
    expect(explainFeatures(mysqlCapabilitiesFor(mariadb(101114)).features)).toEqual([
      'explainPlan',
      'explainAnalyze',
    ]);
  });

  it('declares them beside the activity and users features', () => {
    expect(mysqlCapabilitiesFor(mysql(80043)).features).toEqual([
      'explainPlan',
      'explainAnalyze',
      'processList',
      'locks',
      'killProcess',
      'serverStatus',
      'serverVariables',
      'principals',
      'privileges',
      'securityDdl',
    ]);
  });

  it('explainAnalyze is not declared on 8.0.17', () => {
    expect(explainFeatures(mysqlCapabilitiesFor(mysql(80017)).features)).toEqual(['explainPlan']);
    expect(explainFeatures(mysqlCapabilitiesFor(mysql(null)).features)).toEqual(['explainPlan']);
  });

  it('wires explainPlan into both descriptors, and the static info offers ANALYZE only where every version has it', () => {
    expect([mysqlDescriptor, mariadbDescriptor].map((d) => d.explainPlan === explainMysql)).toEqual([
      true,
      true,
    ]);
    expect(explainFeatures(mysqlDescriptor.info.capabilities.features)).toEqual(['explainPlan']);
    expect(explainFeatures(mariadbDescriptor.info.capabilities.features)).toEqual([
      'explainPlan',
      'explainAnalyze',
    ]);
  });
});
