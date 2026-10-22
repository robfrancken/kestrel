import { isSuiteError, type ObjectRef, type StructureOperation } from '@suite/contracts';

import { runtimeInternals } from '../runtime/internals';
import type { CoreServices } from '../services';
import { summaryLine } from './text';

// Structure changes the database applet applies go to the timeline of every Project environment the connection is
// linked to that is protected (suite principles §6). Recording never fails the change: a problem only logs.

const VERBS: Record<StructureOperation['kind'], string> = {
  createTable: 'Created',
  alterTable: 'Changed',
  dropObject: 'Dropped',
  truncateTable: 'Emptied',
  renameObject: 'Renamed',
  createSchema: 'Created',
  createDatabase: 'Created',
};

/** The object an operation changed. */
function refOf(op: StructureOperation, connectionId: string): ObjectRef {
  switch (op.kind) {
    case 'createTable': {
      const { database, schema, name } = op.table;
      return { connectionId, database, schema, name, kind: 'table' };
    }
    case 'createSchema':
      return { connectionId, database: op.database, schema: null, name: op.name, kind: 'schema' };
    case 'createDatabase':
      return { connectionId, database: null, schema: null, name: op.name, kind: 'database' };
    default:
      return { ...op.ref, connectionId };
  }
}

/** "Created friends (1 statement)", as one line whatever the object's name holds. */
function summaryOf(op: StructureOperation, ref: ObjectRef, statements: number): string {
  return summaryLine(`${VERBS[op.kind]} ${ref.name} (${statements} statement${statements === 1 ? '' : 's'})`);
}

/** Appends an entry to the timeline of every protected Project environment `connectionId` is linked to. */
async function recordOnProtected(
  services: Pick<CoreServices, 'connections' | 'store' | 'logger'>,
  connectionId: string,
  entry: { summary: string; data: Record<string, unknown>; outcome?: 'ok' | 'failed' },
): Promise<void> {
  const internals = runtimeInternals(services);
  for (const link of services.store.projectLinks.forTarget('database', 'connection', connectionId)) {
    const { projectId, environmentKey } = link;
    try {
      const policy = await internals.protection.effective({ projectId, environmentKey });
      if (!policy.protected) continue;
      internals.timeline.append({
        projectId,
        environmentKey,
        applet: 'database',
        kind: 'structureChange',
        outcome: entry.outcome ?? 'ok',
        summary: entry.summary,
        targetRef: connectionId,
        rung: null,
        rungSource: null,
        link: null,
        data: entry.data,
      });
    } catch (error) {
      services.logger.warn('Recording a structure change on the timeline failed', {
        projectId,
        environmentKey,
        code: isSuiteError(error) ? error.code : undefined,
      });
    }
  }
}

export async function recordStructureChange(
  services: Pick<CoreServices, 'connections' | 'store' | 'logger'>,
  change: { connectionId: string; op: StructureOperation; executed: number },
): Promise<void> {
  const { connectionId, op, executed } = change;
  const ref = refOf(op, connectionId);
  await recordOnProtected(services, connectionId, {
    summary: summaryOf(op, ref, executed),
    data: { ref, statements: executed },
  });
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * An applied schema diff (WP 5.12): "Applied a schema diff: 12 changes, 3 destructive (20 statements)". One that
 * failed part-way without a transaction to undo it is recorded too, as failed, with the statements that stayed applied.
 */
export async function recordSchemaDiff(
  services: Pick<CoreServices, 'connections' | 'store' | 'logger'>,
  applied: {
    connectionId: string;
    scope: { database: string | null; schema: string | null };
    changes: number;
    destructive: number;
    statements: number;
    failed?: boolean;
  },
): Promise<void> {
  const { connectionId, scope, changes, destructive, statements, failed = false } = applied;
  const lossy = destructive === 0 ? 'none' : String(destructive);
  const summary = failed
    ? `A schema diff stopped part-way: ${plural(statements, 'statement')} stayed applied`
    : `Applied a schema diff: ${plural(changes, 'change')}, ${lossy} destructive (${plural(statements, 'statement')})`;
  await recordOnProtected(services, connectionId, {
    summary: summaryLine(summary),
    data: { scope, changes, destructive, statements },
    outcome: failed ? 'failed' : 'ok',
  });
}
