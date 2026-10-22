import type { SchemaDiff } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { compareSchemas } from '#core/diff';
import type { CoreServices } from '#core/services';
import { OPTIONS } from '../diff/models';
import { windowA } from '../runtime/fakes';
import { liveDatabase, server } from './live';

// DIFF-4 (WP 5.12 Task 5.3) against the shared Docker servers (`pnpm test:env:up`): 500 tables with an index and a
// foreign key each, and 50 views, on both sides, 20 differences between them; diff.compare takes under 10 s. The time
// is printed. SQLite's run is in the unit suite (test/diff/large.test.ts).

const TABLES = 500;
const VIEWS = 50;
const BUDGET_MS = 10_000;

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const discard = () => ({
  origin: 'editor' as const,
  signal: new AbortController().signal,
  batchSize: 100,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
});

/** The schema's DDL, `q` qualifying each name; `changed` says which tables differ and how. */
function schema(q: (name: string) => string, changed: (i: number) => 'same' | 'missing' | 'extra'): string[] {
  const statements: string[] = [];
  for (let i = 0; i < TABLES; i++) {
    const how = changed(i);
    if (how === 'missing') continue;
    // A table-level key: MySQL parses an inline REFERENCES and ignores it.
    const parent =
      i === 0 ? '' : `, parent_id integer, FOREIGN KEY (parent_id) REFERENCES ${q(`t_${i - 1}`)} (id)`;
    const extra = how === 'extra' ? ', legacy text' : '';
    statements.push(
      `CREATE TABLE ${q(`t_${i}`)} (id integer PRIMARY KEY, name varchar(100) NOT NULL${extra}${parent})`,
    );
    statements.push(`CREATE INDEX t_${i}_name_idx ON ${q(`t_${i}`)} (name)`);
  }
  for (let i = 0; i < VIEWS; i++)
    statements.push(`CREATE VIEW ${q(`v_${i}`)} AS SELECT id, name FROM ${q(`t_${i * 2}`)}`);
  return statements;
}

/** 10 tables only in the source and 10 with a column only in the target. */
const differences = (i: number) =>
  i >= TABLES - 10 ? 'missing' : i < 400 && i % 40 === 1 ? 'extra' : 'same';

for (const service of ['pg18', 'mysql84']) {
  describe(`a large schema diff on ${service}`, () => {
    it(`compares ${TABLES} tables and ${VIEWS} views in under 10 s`, { timeout: 600_000 }, async () => {
      const target = server(service);
      const live = await liveDatabase(target);
      cleanups.push(live.cleanup);
      const postgres = target.engine === 'postgres';
      const sourceDatabase = postgres ? live.database : `${live.database}_src`;
      const run = async (database: string, statements: string[]) => {
        const session = await live.internals.connections.session('db', 'tab:seed', { database });
        for (const sql of statements) await session.execute(sql, discard());
      };
      if (postgres) {
        await run(live.database, ['CREATE SCHEMA src']);
        await run(
          live.database,
          schema(
            (name) => `src.${name}`,
            () => 'same',
          ),
        );
        await run(
          live.database,
          schema((name) => `public.${name}`, differences),
        );
      } else {
        const admin = await live.internals.connections.session('admin', 'tab:admin');
        await admin.execute(`CREATE DATABASE \`${sourceDatabase}\``, discard());
        cleanups.push(async () => {
          await admin
            .execute(`DROP DATABASE IF EXISTS \`${sourceDatabase}\``, discard())
            .catch(() => undefined);
        });
        await run(
          sourceDatabase,
          schema(
            (name) => name,
            () => 'same',
          ),
        );
        await run(
          live.database,
          schema((name) => name, differences),
        );
      }
      const services = live.runtime as unknown as CoreServices;
      const started = performance.now();
      const diff: SchemaDiff = await compareSchemas(
        services,
        {
          source: { connectionId: 'db', database: sourceDatabase, schema: postgres ? 'src' : null },
          target: { connectionId: 'db', database: live.database, schema: postgres ? 'public' : null },
          options: OPTIONS,
        },
        windowA,
        new AbortController().signal,
      );
      const elapsed = performance.now() - started;
      console.info(`schema diff of ${TABLES} tables on ${service}: ${Math.round(elapsed)} ms`);
      expect(diff.items.filter((i) => i.kind === 'table' && i.change === 'added')).toHaveLength(10);
      expect(diff.items.filter((i) => i.kind === 'column' && i.change === 'removed')).toHaveLength(10);
      expect(elapsed).toBeLessThan(BUDGET_MS);
    });
  });
}
