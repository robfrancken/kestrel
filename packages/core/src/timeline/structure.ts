import { isSuiteError, type ObjectRef, type StructureOperation } from '@suite/contracts';

import { runtimeInternals } from '../runtime/internals';
import type { CoreServices } from '../services';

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

const SUMMARY_MAX = 500;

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

/** One line of at most SUMMARY_MAX characters, whatever the object's name holds. */
function summaryOf(op: StructureOperation, ref: ObjectRef, statements: number): string {
  // eslint-disable-next-line no-control-regex
  const name = ref.name.replace(/[\u0000-\u001f\u007f]+/g, ' ');
  const text = `${VERBS[op.kind]} ${name} (${statements} statement${statements === 1 ? '' : 's'})`;
  return text.length <= SUMMARY_MAX ? text : `${text.slice(0, SUMMARY_MAX - 1)}…`;
}

export async function recordStructureChange(
  services: Pick<CoreServices, 'connections' | 'store' | 'logger'>,
  change: { connectionId: string; op: StructureOperation; executed: number },
): Promise<void> {
  const { connectionId, op, executed } = change;
  const internals = runtimeInternals(services);
  const ref = refOf(op, connectionId);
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
        outcome: 'ok',
        summary: summaryOf(op, ref, executed),
        targetRef: connectionId,
        rung: null,
        rungSource: null,
        link: null,
        data: { ref, statements: executed },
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
