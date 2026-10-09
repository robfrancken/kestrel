import type { Introspector } from '@suite/driver-api';

import { databaseOf } from './introspect/catalog';
import { readCompletion } from './introspect/completion';
import { databaseNodes, listDatabases } from './introspect/databases';
import { readDdl } from './introspect/ddl';
import { estimateRows, listObjects } from './introspect/objects';
import { readTable } from './introspect/table';
import type { MysqlSession } from './session';

// The MySQL and MariaDB introspector (spec 02 §7.4, WP 1.2 item 9): information_schema plus SHOW CREATE, over the
// session's own connection. A null database means the session's current one; `objects` with no database lists the
// databases themselves. MySQL has no schemas and no user-defined types.

export function createMysqlIntrospector(session: MysqlSession): Introspector {
  return {
    databases: () => listDatabases(session),
    schemas: () => Promise.resolve([]),
    async objects(scope, kinds) {
      if (scope.database === null || (kinds?.length === 1 && kinds[0] === 'database'))
        return databaseNodes(session);
      return listObjects(session, scope.database, kinds);
    },
    table: async (ref) => readTable(session, await databaseOf(session, ref.database), ref),
    ddl: async (ref) => readDdl(session, await databaseOf(session, ref.database), ref),
    completion: async (scope) => readCompletion(session, await databaseOf(session, scope.database)),
    types: () => Promise.resolve([]),
    async estimateCount(ref) {
      if (ref.kind !== 'table') return null;
      return estimateRows(session, await databaseOf(session, ref.database), ref.name);
    },
  };
}
