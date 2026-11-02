import type { SchemaDiff } from '@suite/contracts';
import { splitStatements } from '@suite/sql-tools';
import { afterEach, describe, expect, it } from 'vitest';

import { applySchemaDiff, compareSchemas, scriptDiff } from '#core/diff';
import { silentLogger } from '#core/server/logger';
import type { CoreServices } from '#core/services';
import { OPTIONS, summary } from '../diff/models';
import { windowA } from '../runtime/fakes';
import { liveDatabase, server, type Server } from './live';

// Schema diff against the shared Docker servers (`pnpm test:env:up`), DIFF-1 and DIFF-2: two scopes with every kind of
// difference, the whole diff applied through diff.apply and the safety gate (WP 5.12 PR 5), then a second compare that
// finds nothing, in either direction, so the source is untouched too. Postgres compares two schemas of one database,
// MySQL and MariaDB two databases.

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  // Newest first: the source database goes before the test database and its admin session.
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const POSTGRES_SOURCE = (s: string) => [
  `CREATE SCHEMA ${s}`,
  `CREATE TYPE ${s}.mood AS ENUM ('ok', 'meh', 'bad')`,
  `CREATE TABLE ${s}.customers (id serial PRIMARY KEY, email varchar(255) NOT NULL UNIQUE, mood ${s}.mood DEFAULT 'ok')`,
  `CREATE TABLE ${s}.orders (id serial PRIMARY KEY, customer_id integer NOT NULL, total numeric(12,2) CHECK (total >= 0), note text,
     CONSTRAINT orders_customer_fk FOREIGN KEY (customer_id) REFERENCES ${s}.customers (id) ON DELETE CASCADE)`,
  `CREATE INDEX orders_customer_idx ON ${s}.orders (customer_id)`,
  `CREATE TABLE ${s}.a (id integer PRIMARY KEY, b_id integer)`,
  `CREATE TABLE ${s}.b (id integer PRIMARY KEY, a_id integer)`,
  `ALTER TABLE ${s}.a ADD CONSTRAINT a_b_fk FOREIGN KEY (b_id) REFERENCES ${s}.b (id)`,
  `ALTER TABLE ${s}.b ADD CONSTRAINT b_a_fk FOREIGN KEY (a_id) REFERENCES ${s}.a (id)`,
  `CREATE VIEW ${s}.order_totals AS SELECT customer_id, sum(total) AS total FROM ${s}.orders GROUP BY customer_id`,
  `CREATE VIEW ${s}.big_customers AS SELECT customer_id FROM ${s}.order_totals WHERE total > 100`,
  `CREATE FUNCTION ${s}.add(a integer, b integer) RETURNS integer LANGUAGE sql AS $$ SELECT a + b $$`,
  `CREATE FUNCTION ${s}.touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.note := 'x'; RETURN NEW; END $$`,
  `CREATE TRIGGER orders_touch BEFORE INSERT ON ${s}.orders FOR EACH ROW EXECUTE FUNCTION ${s}.touch()`,
];

const POSTGRES_TARGET = [
  `CREATE TYPE public.mood AS ENUM ('ok', 'bad', 'gone')`,
  `CREATE TABLE public.customers (id serial PRIMARY KEY, email varchar(100) NOT NULL UNIQUE, mood public.mood DEFAULT 'ok')`,
  `CREATE TABLE public.orders (id serial PRIMARY KEY, customer_id integer NOT NULL, total numeric(10,2), legacy text,
     CONSTRAINT orders_customer_fk FOREIGN KEY (customer_id) REFERENCES public.customers (id))`,
  `CREATE TABLE public.legacy (id integer PRIMARY KEY)`,
  `CREATE VIEW public.order_totals AS SELECT customer_id, sum(total) AS total FROM public.orders GROUP BY customer_id`,
];

const MYSQL_SOURCE = [
  `CREATE TABLE customers (id int AUTO_INCREMENT PRIMARY KEY, email varchar(255) NOT NULL,
     status enum('new','paid','void') NOT NULL DEFAULT 'new', UNIQUE KEY customers_email_key (email)) ENGINE=InnoDB`,
  `CREATE TABLE orders (id int AUTO_INCREMENT PRIMARY KEY, customer_id int NOT NULL, total decimal(12,2), note text,
     KEY orders_customer_idx (customer_id),
     CONSTRAINT orders_customer_fk FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE CASCADE) ENGINE=InnoDB`,
  `CREATE TABLE a (id int PRIMARY KEY, b_id int) ENGINE=InnoDB`,
  `CREATE TABLE b (id int PRIMARY KEY, a_id int) ENGINE=InnoDB`,
  `ALTER TABLE a ADD CONSTRAINT a_b_fk FOREIGN KEY (b_id) REFERENCES b (id)`,
  `ALTER TABLE b ADD CONSTRAINT b_a_fk FOREIGN KEY (a_id) REFERENCES a (id)`,
  `CREATE VIEW order_totals AS SELECT customer_id, sum(total) AS total FROM orders GROUP BY customer_id`,
];

const MYSQL_TARGET = [
  `CREATE TABLE customers (id int AUTO_INCREMENT PRIMARY KEY, email varchar(100) NOT NULL,
     status enum('new','paid') NOT NULL DEFAULT 'new', UNIQUE KEY customers_email_key (email)) ENGINE=InnoDB`,
  `CREATE TABLE orders (id int AUTO_INCREMENT PRIMARY KEY, customer_id int NOT NULL, total decimal(10,2), legacy text,
     KEY orders_customer_idx (customer_id),
     CONSTRAINT orders_customer_fk FOREIGN KEY (customer_id) REFERENCES customers (id)) ENGINE=InnoDB`,
  `CREATE TABLE legacy (id int PRIMARY KEY) ENGINE=InnoDB`,
];

const discard = () => ({
  origin: 'editor' as const,
  signal: new AbortController().signal,
  batchSize: 100,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
});

/** The scenario's two scopes on a fresh test database, and the way to compare and script them. */
async function scenario(target: Server) {
  const live = await liveDatabase(target);
  cleanups.push(live.cleanup);
  const services = {
    ...live.runtime,
    store: live.store,
    events: live.events,
    logger: silentLogger,
  } as unknown as CoreServices;
  const postgres = target.engine === 'postgres';
  const sourceDatabase = postgres ? live.database : `${live.database}_src`;
  const run = async (database: string, statements: string[]) => {
    const session = await live.internals.connections.session('db', 'tab:seed', { database });
    for (const sql of statements) await session.execute(sql, discard());
  };
  if (postgres) {
    await run(live.database, POSTGRES_SOURCE('src'));
    await run(live.database, POSTGRES_TARGET);
  } else {
    const admin = await live.internals.connections.session('admin', 'tab:admin');
    await admin.execute(`CREATE DATABASE \`${sourceDatabase}\``, discard());
    cleanups.push(async () => {
      await admin.execute(`DROP DATABASE IF EXISTS \`${sourceDatabase}\``, discard()).catch(() => undefined);
    });
    await run(sourceDatabase, MYSQL_SOURCE);
    await run(live.database, MYSQL_TARGET);
  }
  const scopes = {
    source: { connectionId: 'db', database: sourceDatabase, schema: postgres ? 'src' : null },
    target: { connectionId: 'db', database: live.database, schema: postgres ? 'public' : null },
  };
  const compare = (from = scopes.source, to = scopes.target): Promise<SchemaDiff> =>
    compareSchemas(
      services,
      { source: from, target: to, options: OPTIONS },
      windowA,
      new AbortController().signal,
    );
  const script = (diff: SchemaDiff) =>
    scriptDiff(services, { diffId: diff.diffId, selection: diff.items.map((i) => i.id) });

  /** Applies the whole diff through diff.apply: the connection is at `off`, so nothing asks. */
  const apply = (diff: SchemaDiff) =>
    applySchemaDiff(services, { diffId: diff.diffId, selection: diff.items.map((i) => i.id) });
  return { live, scopes, compare, script, apply };
}

for (const service of ['pg14', 'pg18']) {
  describe(`schema diff on ${service}`, () => {
    it('finds every kind of difference between two schemas, and the script removes them all', async () => {
      const { compare, script, apply, scopes } = await scenario(server(service));
      const diff = await compare();
      expect(summary(diff)).toEqual(
        expect.arrayContaining([
          'table:added:a',
          'table:added:b',
          'foreignKey:added:a_b_fk',
          'table:changed:customers',
          'column:changed:email',
          'table:removed:legacy',
          'column:removed:legacy',
          'column:added:note',
          'column:changed:total',
          'index:added:orders_customer_idx',
          'foreignKey:changed:orders_customer_fk',
          'trigger:added:orders_touch',
          'view:added:big_customers',
          'routine:added:add(a integer, b integer)',
          'enum:changed:mood',
        ]),
      );
      expect(
        diff.items
          .filter((i) => i.destructive)
          .map((i) => i.name)
          .sort(),
      ).toEqual(['legacy', 'legacy', 'mood']);
      const scripted = await script(diff);
      expect(scripted.transactional).toBe(true);
      expect(splitStatements(scripted.text, 'postgres').map((s) => s.text.trim())).toEqual(
        scripted.statements.map((s) => s.trim()),
      );
      // Retargeted: nothing the script runs names the source schema.
      expect(scripted.statements.filter((s) => /\bsrc\./.test(s))).toEqual([]);
      expect(scripted.warnings.join('\n')).toContain('Recreates view order_totals');
      await expect(apply(diff)).resolves.toEqual({ status: 'done', executed: scripted.statements.length });
      expect(summary(await compare())).toEqual([]);
      expect(summary(await compare(scopes.target, scopes.source))).toEqual([]);
    });
  });
}

for (const service of ['mysql84', 'mariadb118']) {
  describe(`schema diff on ${service}`, () => {
    it('finds every kind of difference between two databases, and the script removes them all', async () => {
      const { compare, script, apply, scopes } = await scenario(server(service));
      const diff = await compare();
      expect(summary(diff)).toEqual(
        expect.arrayContaining([
          'table:added:a',
          'table:added:b',
          'table:changed:customers',
          'column:changed:email',
          'column:changed:status',
          'table:removed:legacy',
          'column:removed:legacy',
          'column:added:note',
          'column:changed:total',
          'foreignKey:changed:orders_customer_fk',
          'view:added:order_totals',
        ]),
      );
      const scripted = await script(diff);
      expect(scripted.transactional).toBe(false);
      expect(splitStatements(scripted.text, 'mysql').map((s) => s.text.trim())).toEqual(
        scripted.statements.map((s) => s.trim()),
      );
      await expect(apply(diff)).resolves.toEqual({ status: 'done', executed: scripted.statements.length });
      expect(summary(await compare())).toEqual([]);
      expect(summary(await compare(scopes.target, scopes.source))).toEqual([]);
    });
  });
}
