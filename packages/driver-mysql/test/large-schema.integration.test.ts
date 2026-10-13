import { randomBytes } from 'node:crypto';
import { appendFileSync } from 'node:fs';

import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMysql, type MysqlSession } from '../src/connect';
import { params, PASSWORD, SERVERS, type TestServer } from './servers';

// WP 1.2 acceptance criterion 6, on 10,000 tables (local): objects() < 2 s, completion() < 3 s, table() < 200 ms.
// Run with SUITE_BENCH=1; setting SUITE_BENCH_OUT to a file path appends the timings there as well.

const TABLES = 10_000;
const BENCH_SERVERS = SERVERS.filter((s) => s.label === 'mysql84' || s.label === 'mariadb118');

async function timed<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const started = performance.now();
  const result = await fn();
  return [result, performance.now() - started];
}

describe.skipIf(!process.env['SUITE_BENCH']).each(BENCH_SERVERS)(
  'large schema: $label',
  (server: TestServer) => {
    const database = `suite_bench_${randomBytes(3).toString('hex')}`;
    let session: MysqlSession;
    const report = (line: string) => {
      const out = process.env['SUITE_BENCH_OUT'];
      if (out) appendFileSync(out, `${server.label}: ${line}\n`);
    };

    beforeAll(async () => {
      const pool = mysql.createPool({
        host: '127.0.0.1',
        port: server.port,
        user: 'root',
        password: PASSWORD,
        connectionLimit: 16,
        ssl: server.flavor === 'mysql' ? { rejectUnauthorized: false } : undefined,
      });
      try {
        await pool.query(`CREATE DATABASE \`${database}\``);
        await pool.query(`CREATE TABLE \`${database}\`.t_parent (id INT PRIMARY KEY)`);
        const names = Array.from({ length: TABLES }, (_, i) => `t_${String(i).padStart(5, '0')}`);
        let next = 0;
        const worker = async () => {
          while (next < names.length) {
            const index = next++;
            const name = names[index] ?? '';
            // Every 10th table references t_parent: 1,000 foreign keys for referencedBy, and a setup time the shared
            // Docker servers can manage (InnoDB creates a file per table).
            const fk =
              index % 10 === 0
                ? `, CONSTRAINT \`${name}_fk\` FOREIGN KEY (parent_id) REFERENCES t_parent (id)`
                : '';
            await pool.query(
              `CREATE TABLE \`${database}\`.\`${name}\` (id INT AUTO_INCREMENT PRIMARY KEY, parent_id INT,
               name VARCHAR(100) NOT NULL DEFAULT '', amount DECIMAL(10,2), created DATETIME DEFAULT CURRENT_TIMESTAMP,
               KEY by_name (name)${fk}) COMMENT 'bench table'`,
            );
          }
        };
        await Promise.all(Array.from({ length: 16 }, worker));
      } finally {
        await pool.end();
      }
      session = await connectMysql(params(server, { database }), new AbortController().signal, server.flavor);
    }, 90 * 60_000);

    afterAll(async () => {
      await session?.close();
      const connection = await mysql.createConnection({
        host: '127.0.0.1',
        port: server.port,
        user: 'root',
        password: PASSWORD,
        ssl: server.flavor === 'mysql' ? { rejectUnauthorized: false } : undefined,
      });
      await connection.query(`DROP DATABASE IF EXISTS \`${database}\``);
      await connection.end();
    }, 10 * 60_000);

    it('lists 10,000 tables with objects() in under 2 s', async () => {
      const [nodes, ms] = await timed(() => session.introspector.objects({ database, schema: null }));
      report(`objects() ${ms.toFixed(0)} ms for ${nodes.length} objects`);
      expect(nodes.length).toBeGreaterThanOrEqual(TABLES);
      expect(ms).toBeLessThan(2000);
    });

    it('builds completion data in under 3 s', async () => {
      const [completion, ms] = await timed(() => session.introspector.completion({ database, schema: null }));
      report(`completion() ${ms.toFixed(0)} ms for ${completion.tables.length} tables`);
      expect(completion.tables.length).toBeGreaterThanOrEqual(TABLES);
      expect(ms).toBeLessThan(3000);
    });

    it('reads one table in under 200 ms, and the parent that 1,000 tables reference', async () => {
      const ref = (name: string) => ({
        connectionId: '',
        database,
        schema: null,
        name,
        kind: 'table' as const,
      });
      await session.introspector.table(ref('t_00000')); // warm-up
      const [child, childMs] = await timed(() => session.introspector.table(ref('t_05000')));
      const [parent, parentMs] = await timed(() => session.introspector.table(ref('t_parent')));
      report(
        `table() ${childMs.toFixed(0)} ms; table(t_parent) with ${parent.referencedBy.length} referencedBy ${parentMs.toFixed(0)} ms`,
      );
      expect(child.foreignKeys).toHaveLength(1);
      expect(parent.referencedBy).toHaveLength(TABLES / 10);
      expect(childMs).toBeLessThan(200);
      expect(parentMs).toBeLessThan(200);
    });
  },
);
