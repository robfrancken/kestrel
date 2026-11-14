import {
  MCP_TABLES_PER_SCHEMA_MAX,
  MCP_TEXT_MAX,
  type McpTable,
  type ObjectKind,
  type TableStructure,
} from '@suite/contracts';

import { connectionSecrets } from '#core/runtime/connection-secrets';
import { runtimeInternals } from '#core/runtime/internals';
import type { CoreServices } from '#core/services';
import type { BridgeMethodHandler } from '../handlers';
import { cutText } from './cells';
import { agentError } from './errors';
import { connectionOf, openForAgent } from './read';

// WP 5.18 plan §3.2.2: what an agent may know of a connection's structure, from the core's cached introspection
// (catalog reads, never the agent's SQL). Names of tables and views per schema, 500 per schema and 64 KiB of names in
// all; one table field by field, with no DDL text and no statistics; and a summary of one line per table. System
// schemas are left out.

const KINDS: ObjectKind[] = ['table', 'view'];

/** Each non-system schema of `database`, or one null schema for an engine without them. */
async function schemasOf(services: CoreServices, connectionId: string, database: string | null) {
  const listed = await runtimeInternals(services).schema.schemas(connectionId, database);
  const names = listed.filter((s) => !s.isSystem).map((s) => s.name);
  return listed.length === 0 ? [null] : names;
}

export const schemas: BridgeMethodHandler<'bridge.schemas'> = async (_params, context) => {
  const { services, client, signal } = context;
  const config = connectionOf(context);
  await openForAgent(services, config, client.origin, signal);
  const { schema } = runtimeInternals(services);
  try {
    let bytes = 0;
    let omitted = 0;
    const databases = [];
    for (const database of await schema.databases(config.id)) {
      const listed = [];
      for (const name of await schemasOf(services, config.id, database)) {
        const objects = await schema.objects(config.id, database, name, KINDS);
        const tables: string[] = [];
        for (const object of objects) {
          const size = object.ref.name.length + 3;
          if (tables.length >= MCP_TABLES_PER_SCHEMA_MAX || bytes + size > MCP_TEXT_MAX) omitted++;
          else {
            tables.push(object.ref.name);
            bytes += size;
          }
        }
        listed.push({ name, tables });
      }
      databases.push({ name: database, schemas: listed });
    }
    return { databases, omitted };
  } catch (error) {
    throw agentError(error, await connectionSecrets(services, config));
  }
};

/** The schema that holds `table` when the call names none: the first that does, or null for an engine without. */
async function schemaHolding(
  services: CoreServices,
  connectionId: string,
  database: string | null,
  table: string,
): Promise<string | null> {
  const names = await schemasOf(services, connectionId, database);
  for (const name of names) {
    const objects = await runtimeInternals(services).schema.objects(connectionId, database, name, KINDS);
    if (objects.some((o) => o.ref.name === table)) return name;
  }
  return names[0] ?? null;
}

const toTable = (structure: TableStructure): McpTable => ({
  database: structure.ref.database,
  schema: structure.ref.schema,
  name: structure.ref.name,
  comment: structure.comment,
  columns: structure.columns.map((c) => ({
    name: c.name,
    type: c.dataType,
    nullable: c.nullable,
    default: c.default,
    comment: c.comment,
  })),
  primaryKey: structure.primaryKey ?? [],
  indexes: structure.indexes.map((i) => ({
    name: i.name,
    columns: i.columns.map((c) => c.name ?? c.expression ?? ''),
    unique: i.unique,
  })),
  foreignKeys: structure.foreignKeys.map((fk) => ({
    name: fk.name,
    columns: fk.columns,
    references: { schema: fk.referencedSchema, table: fk.referencedTable, columns: fk.referencedColumns },
  })),
  referencedBy: structure.referencedBy.map((r) => ({ schema: r.schema, table: r.table, columns: r.columns })),
  checks: structure.checks.map((c) => ({ name: c.name, expression: c.expression })),
});

export const describeTable: BridgeMethodHandler<'bridge.describeTable'> = async (params, context) => {
  const { services, client, signal } = context;
  const config = connectionOf(context);
  await openForAgent(services, config, client.origin, signal);
  const { connections, schema } = runtimeInternals(services);
  try {
    const database = params.database ?? connections.ready(config.id).defaultDatabase();
    const name = params.schema ?? (await schemaHolding(services, config.id, database, params.table));
    const structure = await schema.table({
      connectionId: config.id,
      database,
      schema: name,
      name: params.table,
      kind: 'table',
    });
    return toTable(structure);
  } catch (error) {
    throw agentError(error, await connectionSecrets(services, config));
  }
};

export const schemaSummary: BridgeMethodHandler<'bridge.schemaSummary'> = async (_params, context) => {
  const { services, client, signal } = context;
  const config = connectionOf(context);
  await openForAgent(services, config, client.origin, signal);
  const { connections, schema } = runtimeInternals(services);
  try {
    const database = connections.ready(config.id).defaultDatabase();
    const lines: string[] = [];
    for (const name of await schemasOf(services, config.id, database)) {
      const { items } = await schema.tables(config.id, database, name, signal);
      for (const table of items) {
        const columns = table.columns.map((c) => `${c.name} ${c.dataType}`).join(', ');
        lines.push(`${name === null ? '' : `${name}.`}${table.ref.name}(${columns})`);
      }
    }
    const all = lines.join('\n');
    const text = cutText(all, MCP_TEXT_MAX);
    return { text, truncated: text.length < all.length };
  } catch (error) {
    throw agentError(error, await connectionSecrets(services, config));
  }
};
