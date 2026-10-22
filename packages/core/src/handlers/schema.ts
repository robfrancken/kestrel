import { runtimeInternals } from '../runtime/internals';
import { defineHandlers } from '../server/handlers';

// schema.* (spec 02 §5.8): cached introspection through the connection's meta session. schema.tables (WP 5.8) reads a
// whole scope's tables at once, through the same per-table cache as schema.table.
export default defineHandlers({
  'schema.databases': ({ connectionId }, { services }) =>
    runtimeInternals(services).schema.databases(connectionId),

  'schema.schemas': ({ connectionId, database }, { services }) =>
    runtimeInternals(services).schema.schemas(connectionId, database),

  'schema.objects': ({ connectionId, database, schema, kinds }, { services }) =>
    runtimeInternals(services).schema.objects(connectionId, database, schema, kinds),

  'schema.table': ({ ref }, { services }) => runtimeInternals(services).schema.table(ref),

  'schema.tables': ({ connectionId, database, schema }, { services, signal }) =>
    runtimeInternals(services).schema.tables(connectionId, database, schema, signal),

  'schema.ddl': async ({ ref }, { services }) => ({ sql: await runtimeInternals(services).schema.ddl(ref) }),

  'schema.completion': ({ connectionId, database, schema }, { services }) =>
    runtimeInternals(services).schema.completion(connectionId, database, schema),

  'schema.types': ({ connectionId, database }, { services }) =>
    runtimeInternals(services).schema.types(connectionId, database),

  'schema.refresh': ({ connectionId, database, schema }, { services }) => {
    runtimeInternals(services).schema.refresh(connectionId, { database, schema });
  },

  'schema.search': ({ connectionId, query, kinds, limit }, { services }) =>
    runtimeInternals(services).schema.search(connectionId, query, kinds, limit),
});
