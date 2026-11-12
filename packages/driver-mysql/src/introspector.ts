import type { IntrospectOptions, Introspector } from '@suite/driver-api';

import { databaseOf, type CatalogSession } from './introspect/catalog';
import { readCompletion } from './introspect/completion';
import { databaseNodes, listDatabases } from './introspect/databases';
import { readDdl } from './introspect/ddl';
import { estimateRows, listObjects } from './introspect/objects';
import { readTable, readTables } from './introspect/table';
import type { MysqlSession } from './session';

// The MySQL and MariaDB introspector (spec 02 §7.4, WP 1.2 item 9): information_schema plus SHOW CREATE, over the
// session's own connection. A null database means the session's current one; `objects` with no database lists the
// databases themselves. MySQL has no schemas and no user-defined types. Each query is reported to `opts.onStatement`
// for the console log (SQL-12).

export function createMysqlIntrospector(session: MysqlSession): Introspector {
  /** The session, reporting each query to `opts.onStatement` when there is one. */
  const on = (opts?: IntrospectOptions): CatalogSession =>
    opts?.onStatement
      ? {
          server: session.server,
          connection: session.connection,
          currentDatabase: () => session.currentDatabase(),
          introspect: opts,
        }
      : session;
  return {
    databases: (opts) => listDatabases(on(opts)),
    schemas: () => Promise.resolve([]),
    async objects(scope, kinds, opts) {
      const s = on(opts);
      if (scope.database === null || (kinds?.length === 1 && kinds[0] === 'database'))
        return databaseNodes(s);
      return listObjects(s, scope.database, kinds);
    },
    table: async (ref, opts) => {
      const s = on(opts);
      return readTable(s, await databaseOf(s, ref.database), ref);
    },
    tables: async (scope, opts) => {
      const s = on(opts);
      return readTables(s, await databaseOf(s, scope.database), null);
    },
    ddl: async (ref, opts) => {
      const s = on(opts);
      return readDdl(s, await databaseOf(s, ref.database), ref);
    },
    completion: async (scope, opts) => {
      const s = on(opts);
      return readCompletion(s, await databaseOf(s, scope.database));
    },
    types: () => Promise.resolve([]),
    async estimateCount(ref, opts) {
      if (ref.kind !== 'table') return null;
      const s = on(opts);
      return estimateRows(s, await databaseOf(s, ref.database), ref.name);
    },
  };
}
