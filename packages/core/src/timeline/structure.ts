import {
  isSuiteError,
  type ObjectRef,
  type SecurityOperation,
  type StructureOperation,
} from '@suite/contracts';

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

/** How an account change counts in its summary: by account, privilege, membership, password or setting. */
function counted(op: SecurityOperation): { word: string; count: number; unit: string | null } {
  switch (op.kind) {
    case 'createPrincipal':
      return { word: 'created', count: 1, unit: null };
    case 'alterPrincipal':
      return { word: 'changed', count: 1, unit: null };
    case 'dropPrincipal':
      return { word: 'dropped', count: 1, unit: null };
    case 'grant':
      return { word: 'granted', count: op.grants.length, unit: 'privilege' };
    case 'revoke':
      return { word: 'revoked', count: op.grants.length, unit: 'privilege' };
    case 'grantRole':
    case 'revokeRole':
      return { word: op.kind === 'grantRole' ? 'granted' : 'revoked', count: 1, unit: 'membership' };
    case 'setPassword':
      return { word: 'set', count: 1, unit: 'password' };
    case 'setConfig':
      return { word: 'changed', count: 1, unit: 'setting' };
  }
}

/** The accounts a batch names, at most 20. */
function accountsOf(ops: readonly SecurityOperation[]): string[] {
  const names = new Set<string>();
  for (const op of ops)
    switch (op.kind) {
      case 'createPrincipal':
        names.add(op.principal.name);
        break;
      case 'grant':
      case 'revoke':
        for (const grant of op.grants) names.add(grant.principal.name);
        break;
      case 'grantRole':
      case 'revokeRole':
        names.add(op.member.name);
        break;
      default:
        names.add(op.name);
    }
  return [...names].slice(0, 20);
}

/**
 * An applied users.apply batch (WP 5.11, Q6 (a)), as a structure change: "Accounts: created 1, granted 12 privileges,
 * revoked 3 privileges (17 statements)", with the operations counted by kind and the accounts named (at most 20).
 * One that failed part-way with statements left applied is recorded too, as failed (review of #232), as a schema diff
 * is. Never a password, a verifier or a statement.
 */
export async function recordAccessChange(
  services: Pick<CoreServices, 'connections' | 'store' | 'logger'>,
  applied: {
    connectionId: string;
    operations: readonly SecurityOperation[];
    executed: number;
    failed?: boolean;
  },
): Promise<void> {
  const { connectionId, operations, executed, failed = false } = applied;
  const totals = new Map<string, { count: number; unit: string | null }>();
  // Kinds as values, not keys: the timeline refuses a key that looks like a secret (`setPassword`).
  const kinds = new Map<SecurityOperation['kind'], number>();
  for (const op of operations) {
    kinds.set(op.kind, (kinds.get(op.kind) ?? 0) + 1);
    const { word, count, unit } = counted(op);
    const key = `${word} ${unit ?? ''}`;
    totals.set(key, { count: (totals.get(key)?.count ?? 0) + count, unit });
  }
  const parts = [...totals].map(([key, { count, unit }]) =>
    unit === null ? `${key.trim()} ${count}` : `${key.split(' ')[0] ?? ''} ${plural(count, unit)}`,
  );
  await recordOnProtected(services, connectionId, {
    summary: summaryLine(
      failed
        ? `Accounts: a batch stopped part-way: ${plural(executed, 'statement')} stayed applied`
        : `Accounts: ${parts.join(', ')} (${plural(executed, 'statement')})`,
    ),
    outcome: failed ? 'failed' : 'ok',
    data: {
      operations: [...kinds].map(([kind, count]) => ({ kind, count })),
      principals: accountsOf(operations),
      statements: executed,
    },
  });
}
