import {
  capSchemaTables,
  SCHEMA_TABLES_MAX,
  suiteError,
  type ObjectKind,
  type ObjectRef,
  type SchemaNode,
} from '@suite/contracts';

import { asMockEngine, quoteIdentifier } from '../fixtures/engines';
import {
  refOf,
  schemaKey,
  structureOf,
  type MockDatabase,
  type MockSchema,
  type MockServer,
} from '../fixtures/servers';
import { BUILTIN_TYPES } from '../fixtures/types';
import { defineMockHandlers } from '../runtime/define';
import { ddlSql, qualify } from '../runtime/sql';

function database(server: MockServer, name: string | null): MockDatabase {
  const db = server.databases.get(name ?? server.defaultDatabase);
  if (!db)
    throw suiteError('DATABASE_NOT_FOUND', `database "${name ?? ''}" does not exist`, {
      engineCode: '3D000',
    });
  return db;
}

function schemaOf(server: MockServer, db: MockDatabase, name: string | null): MockSchema {
  const key = server.engine === 'postgres' ? schemaKey(name ?? server.defaultSchema) : '';
  const schema = db.schemas.get(key);
  if (!schema)
    throw suiteError('NOT_FOUND', `schema "${name ?? ''}" does not exist`, { engineCode: '3F000' });
  return schema;
}

/** Every object in a schema as explorer nodes. */
function nodes(server: MockServer, db: MockDatabase, schema: MockSchema): SchemaNode[] {
  const ref = (name: string, kind: ObjectKind, signature?: string): ObjectRef => ({
    connectionId: server.connectionId,
    database: db.name,
    schema: schema.name,
    name,
    kind,
    ...(signature === undefined ? {} : { signature }),
  });
  const relations = [...schema.relations.values()].sort((a, b) => a.name.localeCompare(b.name));
  return [
    ...relations.map((r): SchemaNode => ({
      ref: refOf(server, r),
      ...(r.table.comment === undefined ? {} : { comment: r.table.comment }),
      ...(r.kind === 'view' ? {} : { rowEstimate: r.rows.count() }),
      ...(schema.isSystem ? { isSystem: true } : {}),
    })),
    ...schema.routines.map((r): SchemaNode => ({ ref: ref(r.name, r.kind, r.signature) })),
    ...relations.flatMap((r) =>
      (r.table.triggers ?? []).map((t): SchemaNode => ({ ref: ref(t.name, 'trigger'), parentName: r.name })),
    ),
    ...schema.sequences.map((name): SchemaNode => ({ ref: ref(name, 'sequence') })),
    ...schema.types.map((t): SchemaNode => ({ ref: ref(t.name, 'type') })),
  ];
}

/** Fuzzy match: every query character in order. Returns the score and matched indexes, or null. */
function fuzzy(name: string, query: string): { score: number; highlights: number[] } | null {
  const lower = name.toLowerCase();
  const needle = query.toLowerCase();
  const highlights: number[] = [];
  let from = 0;
  for (const ch of needle) {
    const at = lower.indexOf(ch, from);
    if (at < 0) return null;
    highlights.push(at);
    from = at + 1;
  }
  let score = 100 - name.length;
  if (lower.startsWith(needle)) score += 100;
  else if (lower.includes(needle)) score += 50;
  for (let i = 1; i < highlights.length; i++) if (highlights[i] === (highlights[i - 1] ?? -2) + 1) score += 5;
  return { score, highlights };
}

export default defineMockHandlers({
  'schema.databases': ({ connectionId }, { mock }) => [...mock.ready(connectionId).server.databases.keys()],
  'schema.schemas': ({ connectionId, database: name }, { mock }) => {
    const { server } = mock.ready(connectionId);
    const db = database(server, name);
    if (server.engine !== 'postgres') return [];
    return [...db.schemas.values()].map((s) => ({ name: s.name ?? '', isSystem: s.isSystem }));
  },
  'schema.objects': ({ connectionId, database: name, schema, kinds }, { mock }) => {
    const { server } = mock.ready(connectionId);
    const db = database(server, name);
    const found = nodes(server, db, schemaOf(server, db, schema));
    return kinds ? found.filter((n) => kinds.includes(n.ref.kind)) : found;
  },
  'schema.table': ({ ref }, { mock }) => {
    if (!['table', 'view', 'materializedView', 'partition', 'foreignTable'].includes(ref.kind))
      throw suiteError('INVALID_INPUT', `schema.table describes tables and views, not ${ref.kind}s`);
    const relation = mock.relation(ref);
    return structuredClone(structureOf(mock.ready(ref.connectionId).server, relation));
  },
  // WP 5.8: the scope's tables in schema.objects order, capped as the core caps them. One past the count cap is
  // enough to know the answer is truncated, so the huge scenario's 10,000 tables aren't all described.
  'schema.tables': ({ connectionId, database: name, schema }, { mock }) => {
    const { server } = mock.ready(connectionId);
    const db = database(server, name);
    const tables = [...schemaOf(server, db, schema).relations.values()]
      .filter((r) => r.kind === 'table')
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, SCHEMA_TABLES_MAX + 1);
    return capSchemaTables(tables.map((r) => structuredClone(structureOf(server, r))));
  },
  'schema.ddl': ({ ref }, { mock }) => {
    const { server } = mock.ready(ref.connectionId);
    const engine = server.engine;
    const db = database(server, ref.database);
    const schema = schemaOf(server, db, ref.schema);
    const relation = schema.relations.get(ref.name);
    if (relation && ['table', 'view', 'materializedView'].includes(ref.kind))
      return { sql: ddlSql(engine, structureOf(server, relation)) };
    const name = qualify(engine, ref);
    const routine = schema.routines.find((r) => r.name === ref.name && r.kind === ref.kind);
    if (routine) {
      const word = routine.kind === 'function' ? 'FUNCTION' : 'PROCEDURE';
      return {
        sql: `CREATE OR REPLACE ${word} ${name}(${routine.signature})\nLANGUAGE sql AS $$\n${routine.definition}\n$$;`,
      };
    }
    const trigger = [...schema.relations.values()]
      .flatMap((r) => (r.table.triggers ?? []).map((t) => ({ t, r })))
      .find((x) => x.t.name === ref.name);
    if (ref.kind === 'trigger' && trigger)
      return {
        sql: `CREATE TRIGGER ${quoteIdentifier(engine, trigger.t.name)} ${trigger.t.timing} ${trigger.t.events.join(' OR ')} ON ${quoteIdentifier(engine, trigger.r.name)}\nFOR EACH ROW ${trigger.t.definition};`,
      };
    if (ref.kind === 'sequence' && schema.sequences.includes(ref.name))
      return { sql: `CREATE SEQUENCE ${name};` };
    const type = schema.types.find((t) => t.name === ref.name);
    if (ref.kind === 'type' && type)
      return { sql: `CREATE TYPE ${name} AS ENUM (${type.values.map((v) => `'${v}'`).join(', ')});` };
    throw suiteError('NOT_FOUND', `${ref.kind} "${ref.name}" not found`);
  },
  'schema.search': ({ connectionId, query, kinds, limit }, { mock }) => {
    const { server, info } = mock.ready(connectionId);
    const db = database(server, info?.currentDatabase ?? null);
    const items = [...db.schemas.values()]
      .filter((s) => !s.isSystem)
      .flatMap((s) => nodes(server, db, s))
      .filter((n) => !kinds || kinds.includes(n.ref.kind))
      .flatMap((n) => {
        const match = fuzzy(n.ref.name, query);
        return match ? [{ ref: n.ref, ...match }] : [];
      })
      .sort((a, b) => b.score - a.score || a.ref.name.localeCompare(b.ref.name));
    return { items: items.slice(0, limit) };
  },
  'schema.completion': ({ connectionId, database: name, schema }, { mock }) => {
    const { server } = mock.ready(connectionId);
    const db = database(server, name);
    const focus = server.engine === 'postgres' ? (schema ?? server.defaultSchema) : null;
    const schemas = [...db.schemas.values()].filter((s) => !s.isSystem);
    return {
      defaultSchema: server.defaultSchema,
      schemas: schemas.flatMap((s) => (s.name === null ? [] : [s.name])),
      tables: schemas.flatMap((s) =>
        [...s.relations.values()].map((r) => ({
          schema: r.schema,
          name: r.name,
          kind: r.kind,
          columns:
            s.name === focus
              ? structureOf(server, r).columns.map((c) => ({ name: c.name, dataType: c.dataType }))
              : null,
        })),
      ),
      functions: schemas.flatMap((s) =>
        s.routines.map((r) => ({ schema: s.name, name: r.name, signature: r.signature })),
      ),
      truncated: false,
    };
  },
  'schema.types': ({ connectionId, database: name }, { mock }) => {
    const { server } = mock.ready(connectionId);
    const db = database(server, name);
    const engine = asMockEngine(server.engine);
    const enums = [...db.schemas.values()].flatMap((s) =>
      s.types.map((t) => ({
        name: t.name,
        category: 'enum' as const,
        params: 'none' as const,
        userDefined: true,
      })),
    );
    return [...structuredClone(BUILTIN_TYPES[engine]), ...enums];
  },
  'schema.refresh': ({ connectionId, database: name, schema }, { mock }) => {
    mock.ready(connectionId);
    mock.events.broadcast('schema.invalidated', {
      connectionId,
      database: name ?? null,
      schema: schema ?? null,
      ref: null,
    });
  },
});
