import type { EngineId } from '@suite/contracts';

// Read-only for sessions that are already open (spec 01 §4.5 item 6, SAFE-3). A new session gets read-only from its
// connect params; an open one, when the connection's level changes, from these statements before its next statement.
// An engine without them (SQLite opens the file read-only) reconnects the session instead: `null`.

/** The statements that turn an open session's read-only mode on or off, or null to reconnect it. */
export function readOnlyStatements(engine: EngineId): ((on: boolean) => string[]) | null {
  switch (engine) {
    case 'postgres':
      return (on) => [`SET SESSION CHARACTERISTICS AS TRANSACTION ${on ? 'READ ONLY' : 'READ WRITE'}`];
    case 'mysql':
    case 'mariadb':
      return (on) => [`SET SESSION TRANSACTION ${on ? 'READ ONLY' : 'READ WRITE'}`];
    default:
      return null;
  }
}
