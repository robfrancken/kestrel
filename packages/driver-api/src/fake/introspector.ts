import type { ObjectRef, SchemaNode } from '@suite/contracts';

import { reportStatement } from '../report';
import type { IntrospectOptions, Introspector } from '../types';
import { createFakeDialect, fakeRef } from './dialect';
import { withOp } from './ops';
import type { FakeServer } from './server';
import { findTable, structureOf, type FakeDatabase, type FakeTable } from './tables';

/**
 * Runs `fn` so that a throw becomes a rejection, reporting it as one statement, `SELECT fake_introspect('<method>')`.
 * The admin methods (`admin.ts`) report theirs the same way.
 */
export const attempt = <T>(
  method: string,
  opts: IntrospectOptions | undefined,
  fn: () => T | Promise<T>,
): Promise<T> =>
  reportStatement(
    opts,
    `SELECT fake_introspect('${method}')`,
    () => new Promise<T>((resolve) => resolve(fn())),
    (value) => (Array.isArray(value) ? value.length : 1),
  );

type Scope = { database: string | null; schema: string | null };

/**
 * Introspection over the fake engine's own data. `ddl()` returns one statement that recreates the object. Each call
 * reports one statement to `opts.onStatement`. `tables()` is there unless `server.options.bulkTables` is false.
 */
export function createFakeIntrospector(db: () => FakeDatabase, server: FakeServer): Introspector {
  const dialect = createFakeDialect();
  const objectsIn = (schema: string | null) =>
    [...db().tables.values()].filter((t) => t.def.schema === (schema ?? 'public'));
  const byName = (a: FakeTable, b: FakeTable) => a.def.name.localeCompare(b.def.name);
  const refOf = (scope: Scope, t: FakeTable): ObjectRef => ({
    connectionId: '',
    database: scope.database,
    schema: t.def.schema,
    name: t.def.name,
    kind: t.kind,
  });
  const tables: Pick<Introspector, 'tables'> = server.options.bulkTables
    ? {
        tables: (scope, opts) =>
          attempt('tables', opts, () =>
            objectsIn(scope.schema)
              .sort(byName)
              .map((t) => structureOf(db(), t, refOf(scope, t))),
          ),
      }
    : {};
  return {
    databases: (opts) => attempt('databases', opts, () => [...server.databases.keys()].sort()),
    schemas: (_database, opts) =>
      attempt('schemas', opts, () => [...db().schemas].sort().map((name) => ({ name, isSystem: false }))),
    objects: (scope, kinds, opts) =>
      attempt('objects', opts, () =>
        objectsIn(scope.schema)
          .filter((t) => !kinds || kinds.includes(t.kind))
          .sort(byName)
          .map((t): SchemaNode => ({
            ref: refOf(scope, t),
            ...(t.kind === 'table' ? { rowEstimate: t.rows.length } : {}),
            ...(t.def.comment === null ? {} : { comment: t.def.comment }),
          })),
      ),
    table: (ref, opts) => attempt('table', opts, () => structureOf(db(), findTable(db(), fakeRef(ref)), ref)),
    ...tables,
    ddl: (ref, opts) =>
      attempt('ddl', opts, () => {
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
    completion: (scope, opts) =>
      attempt('completion', opts, () => ({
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
    types: (_database, opts) => attempt('types', opts, () => []),
    estimateCount: (ref, opts) =>
      attempt('estimateCount', opts, () => findTable(db(), fakeRef(ref)).rows.length),
  };
}
