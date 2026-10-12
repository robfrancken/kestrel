import type { ConnectionConfig } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

import { mariadbConnection, mysqlConnection, postgresConnection } from './connections';
import { runSql } from './fixtures';
import { testEnv } from './test-env';

// Per-test databases (WP 2.9 item 2), named with `testDatabaseName()` (04 §2.4) so `pnpm test:env:up` drops any a
// crashed run leaves behind. Created and dropped through an admin connection of the core client.

export interface TestDatabase {
  name: string;
  /** Drops the database; safe to call twice. */
  drop(): Promise<void>;
}

const quote = (engine: 'postgres' | 'mysql' | 'mariadb', name: string): string =>
  engine === 'postgres' ? `"${name}"` : `\`${name}\``;

export async function createTestDatabase(
  core: CoreClient,
  adminConnectionId: string,
  engine: 'postgres' | 'mysql' | 'mariadb',
  suite: string,
): Promise<TestDatabase> {
  const name = (await testEnv()).testDatabaseName(suite);
  await runSql(core, adminConnectionId, `CREATE DATABASE ${quote(engine, name)}`, {
    sessionKey: 'tab:e2e-admin',
  });
  let dropped = false;
  return {
    name,
    async drop() {
      if (dropped) return;
      dropped = true;
      const force = engine === 'postgres' ? ' WITH (FORCE)' : '';
      await runSql(core, adminConnectionId, `DROP DATABASE IF EXISTS ${quote(engine, name)}${force}`, {
        sessionKey: 'tab:e2e-admin',
      });
    },
  };
}

export interface TestDatabases {
  /**
   * A fresh database on the `engine` server, and a saved connection to it. Both are cleaned up after the test, even
   * when it fails.
   */
  create(engine: 'postgres' | 'mysql' | 'mariadb', suite?: string): Promise<SeededDatabase>;
  /** Drops everything created so far (the fixture calls this after the test). */
  dropAll(): Promise<void>;
}

export interface SeededDatabase {
  name: string;
  connection: ConnectionConfig;
}

export function testDatabases(core: CoreClient): TestDatabases {
  const admins = new Map<string, Promise<ConnectionConfig>>();
  const created: { database: TestDatabase; connectionId: string }[] = [];
  const connect = {
    postgres: postgresConnection,
    mysql: mysqlConnection,
    mariadb: mariadbConnection,
  } as const;
  const adminFor = (engine: 'postgres' | 'mysql' | 'mariadb'): Promise<ConnectionConfig> => {
    let admin = admins.get(engine);
    if (!admin) {
      admin = connect[engine](core);
      admins.set(engine, admin);
    }
    return admin;
  };
  return {
    async create(engine, suite = 'e2e') {
      const admin = await adminFor(engine);
      const database = await createTestDatabase(core, admin.id, engine, suite);
      const connection = await connect[engine](core, database.name);
      created.push({ database, connectionId: connection.id });
      return { name: database.name, connection };
    },
    async dropAll() {
      // Best effort: one database that can't be dropped doesn't keep the others (the janitor removes leftovers
      // after 24 hours); the first error is reported once every drop was tried.
      const errors: Error[] = [];
      for (const { database, connectionId } of created.splice(0).reverse()) {
        await core.connections.close({ id: connectionId }).catch(() => undefined);
        await database.drop().catch((error: unknown) => {
          errors.push(error instanceof Error ? error : new Error(String(error)));
        });
      }
      if (errors[0]) throw errors[0];
    },
  };
}
