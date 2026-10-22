import { suiteError, type DriverCapabilities, type SecurityOperation } from '@suite/contracts';

// The database a batch runs in (WP 5.11 plan §2.4). Where a session is bound to one database (Postgres), schema and
// object grants run in their own database, so every one in a batch must name the same one; account changes,
// memberships, database-level grants and settings are cluster-wide and run there too. Elsewhere a batch runs on the
// default database, its names qualified by the dialect.

const oneDatabase = () =>
  suiteError('INVALID_INPUT', 'These changes grant on objects in more than one database.', {
    hint: 'Apply the changes for each database separately.',
    data: { reason: 'oneDatabase' },
  });

export function targetDatabase(
  ops: readonly SecurityOperation[],
  runtime: { capabilities: DriverCapabilities | null; defaultDatabase(): string | null },
): string | null {
  const fallback = runtime.defaultDatabase();
  if (runtime.capabilities?.databaseSwitchInSession !== false) return fallback;
  const named = new Set<string | null>();
  for (const op of ops) {
    if (op.kind !== 'grant' && op.kind !== 'revoke') continue;
    for (const { object } of op.grants) {
      if (object.kind === 'object') named.add(object.ref.database ?? fallback);
      else if (object.kind === 'schema') named.add(object.database ?? fallback);
    }
  }
  if (named.size > 1) throw oneDatabase();
  const [database] = named;
  return database === undefined ? fallback : database;
}
