import { runtimeInternals } from '../runtime/internals';
import { defineHandlers, pendingHandlers } from '../server/handlers';

// schema.* (spec 02 §5.8): cached introspection through the connection's meta session. schema.tables is frozen for
// WP 5.8's core PR, which replaces its stub.
export default defineHandlers({
  ...pendingHandlers('5.8', ['schema.tables']),
  'schema.databases': ({ connectionId }, { services }) =>
    runtimeInternals(services).schema.databases(connectionId),

  'schema.schemas': ({ connectionId, database }, { services }) =>
    runtimeInternals(services).schema.schemas(connectionId, database),

  'schema.objects': ({ connectionId, database, schema, kinds }, { services }) =>
    runtimeInternals(services).schema.objects(connectionId, database, schema, kinds),

  'schema.table': ({ ref }, { services }) => runtimeInternals(services).schema.table(ref),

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
