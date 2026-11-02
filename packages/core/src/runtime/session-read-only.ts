import type { EngineId } from '@suite/contracts';

// Read-only for sessions that are already open (spec 01 §4.5 item 6, SAFE-3). A new session gets read-only from its
// connect params; an open one, when the connection's level changes, from these statements before its next statement.
// Switching in place keeps the session's own state (temp tables, an in-memory SQLite database). `null` reconnects the
// session instead: an engine without such statements, or a SQLite session whose file was opened read-only.

/**
 * The statements that turn an open session's read-only mode on or off (`openedReadOnly`: its driver was connected
 * read-only), or null to reconnect it.
 */
export type ReadOnlyStatements = (on: boolean, openedReadOnly: boolean) => string[] | null;

export function readOnlyStatements(engine: EngineId): ReadOnlyStatements | null {
  switch (engine) {
    case 'postgres':
    case 'cockroachdb':
      return (on) => [`SET SESSION CHARACTERISTICS AS TRANSACTION ${on ? 'READ ONLY' : 'READ WRITE'}`];
    // WP 5.6: whether Redshift enforces the Postgres statement is unverified (PR 7's checklist), so it has none. WP 5.3
    // §2.18: SQL Server has no such statement; its driver's rollback wrap is the driver's own, not a setting.
    case 'redshift':
    case 'sqlserver':
      return null;
    case 'mysql':
    case 'mariadb':
      return (on) => [`SET SESSION TRANSACTION ${on ? 'READ ONLY' : 'READ WRITE'}`];
    case 'sqlite':
      return (on, openedReadOnly) =>
        on ? ['PRAGMA query_only = ON'] : openedReadOnly ? null : ['PRAGMA query_only = OFF'];
    // WP 5.5 (§2.11): the driver keeps `readonly = 2` itself and sends it with every request, so a profile that already
    // sets it isn't refused. Turning read-only off reconnects, cheap over stateless HTTP: the driver refuses `SET
    // readonly = 0`.
    case 'clickhouse':
      return (on) => (on ? ['SET readonly = 2'] : null);
    default:
      return null;
  }
}
