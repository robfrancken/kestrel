import type { SessionState } from '@suite/contracts';

import { runtimeInternals } from '../runtime/internals';
import { defineHandlers } from '../server/handlers';

// sessions.* (spec 02 §5.9). Windows name only `browse` and `tab:<id>` sessions; the params schema rejects the
// internal keys (meta, job:*, cancel) with INVALID_INPUT.
export default defineHandlers({
  async 'sessions.configure'({ connectionId, sessionKey, database, schema }, { services }) {
    const { connections } = runtimeInternals(services);
    const runtime = connections.ready(connectionId);
    // Postgres-like engines get a session bound to the new database; MySQL-like ones switch in place.
    const target =
      database === undefined ? runtime.selectedDatabase(sessionKey) : (database ?? runtime.defaultDatabase());
    const session = await connections.session(connectionId, sessionKey, { database: target });
    runtime.select(sessionKey, session.database);
    if (schema !== undefined && schema !== null) await session.setSchema(schema);
    runtime.broadcastSession(session);
    return session.state();
  },

  'sessions.state'({ connectionId, sessionKey }, { services }): SessionState {
    const runtime = runtimeInternals(services).connections.ready(connectionId);
    const database = runtime.selectedDatabase(sessionKey);
    const session = runtime.findSession(sessionKey, database);
    if (session) return session.state();
    return {
      connectionId,
      sessionKey,
      open: false,
      database,
      schema: database === runtime.defaultDatabase() ? (runtime.info?.currentSchema ?? null) : null,
      transaction: 'idle',
      busy: false,
    };
  },

  async 'sessions.close'({ connectionId, sessionKey, transaction }, { services }) {
    const { connections } = runtimeInternals(services);
    const runtime = connections.ready(connectionId);
    const open = runtime.findSession(sessionKey);
    await connections.closeSession(connectionId, sessionKey, transaction);
    if (!open)
      services.events.broadcast('session.state', {
        connectionId,
        sessionKey,
        open: false,
        database: runtime.selectedDatabase(sessionKey),
        schema: null,
        transaction: 'idle',
        busy: false,
      });
  },
});
