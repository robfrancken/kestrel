import type { ObjectRef, SchemaNode } from '@freetable/contracts';

import type { Introspector } from '../types';
import { createFakeDialect, fakeRef } from './dialect';
import { withOp } from './ops';
import type { FakeServer } from './server';
import { findTable, structureOf, type FakeDatabase } from './tables';

/** Runs `fn` so that a throw becomes a rejection. */
const attempt = <T>(fn: () => T): Promise<T> => new Promise((resolve) => resolve(fn()));

/** Introspection over the fake engine's own data. `ddl()` returns one statement that recreates the object. */
export function createFakeIntrospector(db: () => FakeDatabase, server: FakeServer): Introspector {
  const dialect = createFakeDialect();
  const objectsIn = (schema: string | null) =>
    [...db().tables.values()].filter((t) => t.def.schema === (schema ?? 'public'));
  return {
    databases: () => attempt(() => [...server.databases.keys()].sort()),
    schemas: () => attempt(() => [...db().schemas].sort().map((name) => ({ name, isSystem: false }))),
    objects: (scope, kinds) =>
      attempt(() =>
        objectsIn(scope.schema)
          .filter((t) => !kinds || kinds.includes(t.kind))
          .map((t): SchemaNode => {
            const ref: ObjectRef = {
              connectionId: '',
              database: scope.database,
              schema: t.def.schema,
              name: t.def.name,
              kind: t.kind,
            };
            return {
              ref,
              ...(t.kind === 'table' ? { rowEstimate: t.rows.length } : {}),
              ...(t.def.comment === null ? {} : { comment: t.def.comment }),
            };
          })
          .sort((a, b) => a.ref.name.localeCompare(b.ref.name)),
      ),
    table: (ref) => attempt(() => structureOf(db(), findTable(db(), fakeRef(ref)), ref)),
    ddl: (ref) =>
      attempt(() => {
        const name = fakeRef(ref);
        const table = findTable(db(), name);
        if (table.kind === 'view' && table.viewOf) {
          const of = table.viewOf;
          return withOp(
            `CREATE VIEW "${name.schema}"."${name.name}" AS SELECT * FROM "${of.schema}"."${of.name}"`,
            { op: 'createView', ref: name, of },
          );
        }
        const [statement = ''] = dialect.structure(
          { kind: 'createTable', table: table.def },
          null,
        ).statements;
        return statement;
      }),
    completion: (scope) =>
      attempt(() => ({
        defaultSchema: 'public',
        schemas: [...db().schemas].sort(),
        tables: objectsIn(scope.schema).map((t) => ({
          schema: t.def.schema,
          name: t.def.name,
          kind: t.kind,
          columns: t.def.columns.map((c) => ({ name: c.name, dataType: c.dataType })),
        })),
        functions: [],
        truncated: false,
      })),
    types: () => attempt(() => []),
    estimateCount: (ref) => attempt(() => findTable(db(), fakeRef(ref)).rows.length),
  };
}
