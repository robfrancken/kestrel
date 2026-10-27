import { readdirSync } from 'node:fs';

import { afterEach, describe, expect, it, type TestContext } from 'vitest';

import { runtimeInternals } from '#core/runtime/internals';
import { snapshotsOf } from '#core/snapshots/service';
import { toolStatuses } from '#core/transfer/tools/status';
import { windowA } from '../runtime/fakes';
import { server, type Server } from './live';
import { liveTransfer } from './transfer-live';

// Capture and snapshot design §10.2, §13 and §18 (WP 13.19c), against the Docker test databases (`pnpm test:env:up`):
// a masked clone of chosen tables into a new local database, per engine. Emails and names masked by name, the
// password a secret, the session table emptied; the other columns as they were; no staging database left on the
// server and no file in the tools' temporary folder. Skips without the dump and client tools. Run by the dev run.

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
});

const SETUP: Record<Server['engine'], string[]> = {
  postgres: [
    'CREATE TABLE users (id integer PRIMARY KEY, email text NOT NULL, full_name text, password text NOT NULL, plan text)',
    "INSERT INTO users VALUES (1, 'ada@example.com', 'Ada L', 'h1', 'pro'), (2, 'bo@example.com', NULL, 'h2', 'free')",
    'CREATE TABLE orders (id integer PRIMARY KEY, user_id integer REFERENCES users (id), total numeric(8, 2))',
    'INSERT INTO orders VALUES (10, 1, 12.50), (11, 2, 3.00)',
    'CREATE TABLE sessions (id text PRIMARY KEY, payload text NOT NULL, last_activity integer)',
    "INSERT INTO sessions VALUES ('s1', 'serialized', 1)",
  ],
  mysql: [
    'CREATE TABLE users (id int PRIMARY KEY, email varchar(100) NOT NULL, full_name varchar(100), password varchar(100) NOT NULL, plan varchar(10))',
    "INSERT INTO users VALUES (1, 'ada@example.com', 'Ada L', 'h1', 'pro'), (2, 'bo@example.com', NULL, 'h2', 'free')",
    'CREATE TABLE orders (id int PRIMARY KEY, user_id int, total decimal(8, 2), FOREIGN KEY (user_id) REFERENCES users (id))',
    'INSERT INTO orders VALUES (10, 1, 12.50), (11, 2, 3.00)',
    // A trigger, which RENAME TABLE refuses to move: the clone copies none (the review of #381).
    'CREATE TRIGGER orders_total BEFORE UPDATE ON orders FOR EACH ROW SET NEW.total = NEW.total',
    'CREATE TABLE sessions (id varchar(40) PRIMARY KEY, payload text NOT NULL, last_activity int)',
    "INSERT INTO sessions VALUES ('s1', 'serialized', 1)",
  ],
  mariadb: [
    'CREATE TABLE users (id int PRIMARY KEY, email varchar(100) NOT NULL, full_name varchar(100), password varchar(100) NOT NULL, plan varchar(10))',
    "INSERT INTO users VALUES (1, 'ada@example.com', 'Ada L', 'h1', 'pro'), (2, 'bo@example.com', NULL, 'h2', 'free')",
    'CREATE TABLE orders (id int PRIMARY KEY, user_id int, total decimal(8, 2), FOREIGN KEY (user_id) REFERENCES users (id))',
    'INSERT INTO orders VALUES (10, 1, 12.50), (11, 2, 3.00)',
    // A trigger, which RENAME TABLE refuses to move: the clone copies none (the review of #381).
    'CREATE TRIGGER orders_total BEFORE UPDATE ON orders FOR EACH ROW SET NEW.total = NEW.total',
    'CREATE TABLE sessions (id varchar(40) PRIMARY KEY, payload text NOT NULL, last_activity int)',
    "INSERT INTO sessions VALUES ('s1', 'serialized', 1)",
  ],
};

const quoted = (engine: Server['engine'], name: string) =>
  engine === 'postgres' ? `"${name}"` : `\`${name}\``;

describe.each([server('pg18'), server('mysql84'), server('mariadb118')])(
  'masked clones on $label',
  (target) => {
    it('clones chosen tables masked into a new database, and leaves nothing unmasked behind', async (ctx: TestContext) => {
      const t = await liveTransfer(target);
      cleanups.push(t.cleanup);
      const tools = await toolStatuses(t.services, 'db', { windowId: null });
      const needed = target.engine === 'postgres' ? ['pg_dump', 'psql'] : [];
      if (
        needed.some(
          (name) => !tools.some((s) => s.name === name && s.path !== null && s.compatible !== false),
        )
      )
        ctx.skip('pg_dump and psql unavailable');
      if (
        target.engine !== 'postgres' &&
        tools.filter((s) => s.path !== null && s.compatible !== false).length < 2
      )
        ctx.skip('no dump tool and client for this server');
      await t.sql(...SETUP[target.engine]);

      const connections = runtimeInternals(t.services).connections;
      const query = async (connectionId: string, sql: string): Promise<unknown[][]> => {
        const session = await connections.session(connectionId, 'tab:check');
        const out: unknown[][] = [];
        await session.execute(sql, {
          origin: 'editor',
          signal: new AbortController().signal,
          batchSize: 1000,
          onColumns: () => undefined,
          onRows: (batch) => {
            out.push(...batch);
            return Promise.resolve();
          },
        });
        return out;
      };
      const clone = `${t.database}_clone`;
      cleanups.push(async () => {
        await query(
          'admin',
          target.engine === 'postgres'
            ? `DROP DATABASE IF EXISTS ${quoted(target.engine, clone)} WITH (FORCE)`
            : `DROP DATABASE IF EXISTS ${quoted(target.engine, clone)}`,
        );
      });

      const service = snapshotsOf(t.services);
      const plan = await service.plan(
        {
          action: 'clone',
          from: { connectionId: 'db', database: t.database, tables: ['users', 'orders', 'sessions'] },
          into: { connectionId: 'admin', database: clone },
          masking: 'project',
        },
        windowA,
      );
      expect(plan.masking).toEqual([
        { table: 'users', column: 'email', fn: 'email', reason: 'name' },
        { table: 'users', column: 'full_name', fn: 'name', reason: 'name' },
        { table: 'users', column: 'password', fn: 'text', reason: 'secret' },
      ]);
      const { jobId } = await service.apply(
        { planId: plan.planId, ...(plan.confirmation ? { confirmationToken: plan.confirmation.token } : {}) },
        windowA,
      );
      expect(await t.finished(jobId, 600_000)).toMatchObject({ status: 'ok', error: null });

      // The clone, through a connection of its own.
      const admin = t.store.connections.get('admin')!;
      t.store.connections.save({ ...admin, id: 'clone', name: 'clone', database: clone });
      t.store.secrets.copy('admin', 'clone');
      await t.services.connections.open('clone', windowA);
      try {
        const users = await query(
          'clone',
          'SELECT id, email, full_name, password, plan FROM users ORDER BY id',
        );
        expect(users.map((row) => row.map(String))).toEqual([
          [
            '1',
            expect.stringMatching(/^user-[0-9a-f]{12}@example\.test$/),
            expect.stringMatching(/^Person [0-9a-f]{12}$/),
            '[masked]',
            'pro',
          ],
          ['2', expect.stringMatching(/^user-[0-9a-f]{12}@example\.test$/), 'null', '[masked]', 'free'],
        ]);
        expect((await query('clone', 'SELECT count(*) FROM orders')).map((row) => Number(row[0]))).toEqual([
          2,
        ]);
        expect((await query('clone', 'SELECT count(*) FROM sessions')).map((row) => Number(row[0]))).toEqual([
          0,
        ]);
        // MySQL and MariaDB clones copy no triggers (the review of #381).
        if (target.engine !== 'postgres') {
          const triggers = await query(
            'clone',
            `SELECT count(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = '${clone}'`,
          );
          expect(triggers.map((row) => Number(row[0]))).toEqual([0]);
        }
      } finally {
        await t.services.connections.close('clone', windowA);
      }

      const left =
        target.engine === 'postgres'
          ? await query('admin', "SELECT datname FROM pg_database WHERE datname LIKE '%\\_\\_masking\\_%'")
          : await query(
              'admin',
              "SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME LIKE '%\\_\\_masking\\_%'",
            );
      expect(left).toEqual([]);
      expect(readdirSync(t.services.paths.tempDir).filter((name) => !name.startsWith('.'))).toEqual([]);
      expect(service.list({ connectionId: 'admin' })).toEqual([]);
    });
  },
);
