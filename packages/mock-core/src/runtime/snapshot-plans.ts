import type { ApprovalRequest, ConnectionConfig, Rung, SnapshotAction, SnapshotPlan } from '@suite/contracts';

import { maskExpression, maskingFor } from './masking';
import {
  chunks,
  DUMP,
  exists,
  isLocal,
  linkedTags,
  LOAD,
  quote,
  refuse,
  requireLocal,
  short,
  snapshotOf,
  storeOf,
  tablesOf,
} from './snapshot-targets';
import type { MockState } from './state';

// The plan of each snapshot action in the mock (capture and snapshot design §10–§13): the statements and tool runs
// the core would use, the approval it asks (§12), and the change apply records.

export interface Built {
  plan: Omit<SnapshotPlan, 'planId'>;
  approval: Pick<ApprovalRequest, 'riskClass' | 'target' | 'context' | 'summary'> & { atLeast?: Rung };
  connectionId: string;
  /** Records the change; the snapshot and reason snapshots.changed names, if any. */
  apply: () => { snapshotId: string; reason: 'created' | 'removed' | 'restored' } | null;
}

/** Steps that put a database of `engine` where `database` is: dropped first when it is replaced. */
function loadSteps(
  into: ConnectionConfig,
  database: string,
  replaced: boolean,
  source: string,
): SnapshotPlan['steps'] {
  const q = (name: string) => quote(into, name);
  if (into.engine === 'sqlite')
    return [{ title: `Copy ${source} beside ${database}, then rename it over it`, sql: null, argv: null }];
  return [
    ...(replaced ? [{ title: `Drop ${database}`, sql: `DROP DATABASE ${q(database)}`, argv: null }] : []),
    { title: `Create ${database}`, sql: `CREATE DATABASE ${q(database)}`, argv: null },
    { title: `Load ${source}`, sql: null, argv: [...(LOAD[into.engine] ?? []), database] },
  ];
}

function create(
  mock: MockState,
  action: Extract<SnapshotAction, { action: 'create' }>,
  newId: string,
): Built {
  const connection = mock.connection(action.connectionId);
  requireLocal(mock, connection);
  tablesOf(mock, connection, action.database);
  const { database } = action;
  const method =
    connection.engine === 'sqlite' ? 'file' : connection.engine === 'postgres' ? 'template' : 'dump';
  const steps: SnapshotPlan['steps'] =
    method === 'file'
      ? [{ title: `Copy ${database} with SQLite’s online backup`, sql: null, argv: null }]
      : method === 'template'
        ? [
            {
              title: `Copy ${database} on its server`,
              sql: `CREATE DATABASE ${quote(connection, `${database}__snap_${short(newId)}`)} TEMPLATE ${quote(connection, database)}`,
              argv: null,
            },
          ]
        : [
            {
              title: `Dump ${database}`,
              sql: null,
              argv: [
                DUMP[connection.engine] ?? 'mysqldump',
                '--single-transaction',
                '--routines',
                '--triggers',
                '--events',
                database,
              ],
            },
          ];
  return {
    plan: {
      action: 'create',
      target: null,
      steps,
      masking: [],
      checkByHand: [],
      estimateBytes: 8_192_000,
      confirmation: null,
      warnings: [],
    },
    approval: {
      riskClass: 'write',
      target: `${connection.name}/${database}`,
      context: { tag: connection.environment, name: connection.name },
      summary: `Take a snapshot of ${database} on ${connection.name}`,
    },
    connectionId: connection.id,
    apply: () => {
      storeOf(mock).snapshots.set(newId, {
        id: newId,
        kind: 'restorable',
        engine: connection.engine,
        connectionId: connection.id,
        database,
        method,
        label: action.label ?? null,
        origin: 'user',
        siteId: null,
        bytes: 8_192_000,
        createdAt: mock.iso(),
      });
      return { snapshotId: newId, reason: 'created' };
    },
  };
}

/** Into an existing database: destructive, typed with its name, on every environment (§12). */
function intoApproval(into: ConnectionConfig, database: string, replaced: boolean, summary: string) {
  return replaced
    ? {
        riskClass: 'destructive' as const,
        target: `${into.name}/${database}`,
        context: { tag: into.environment, name: database },
        summary: `${summary}, replacing it`,
        atLeast: 'typed' as const,
      }
    : {
        riskClass: 'write' as const,
        target: `${into.name}/${database}`,
        context: { tag: into.environment, name: into.name },
        summary,
      };
}

function restore(mock: MockState, action: Extract<SnapshotAction, { action: 'restore' }>): Built {
  const snapshot = snapshotOf(mock, action.snapshotId);
  const into = mock.connection(action.into.connectionId);
  requireLocal(mock, into);
  const { database } = action.into;
  const replaced = exists(mock, into, database);
  const label = snapshot.label ?? `the snapshot of ${snapshot.database}`;
  return {
    plan: {
      action: 'restore',
      target: { connectionName: into.name, database, environment: into.environment, replaced },
      steps: loadSteps(into, database, replaced, label),
      masking: [],
      checkByHand: [],
      estimateBytes: snapshot.bytes,
      confirmation: null,
      warnings: [],
    },
    approval: intoApproval(into, database, replaced, `Restore ${label} into ${into.name}/${database}`),
    connectionId: into.id,
    apply: () => ({ snapshotId: snapshot.id, reason: 'restored' }),
  };
}

function clone(mock: MockState, action: Extract<SnapshotAction, { action: 'clone' }>, newId: string): Built {
  const from = mock.connection(action.from.connectionId);
  const into = mock.connection(action.into.connectionId);
  requireLocal(mock, into);
  if ([from.environment, ...linkedTags(mock, from.id)].includes('production'))
    throw refuse(
      'productionSource',
      `${from.name} is a production database: clones from production aren’t offered`,
    );
  const sourceLocal = isLocal(mock, from);
  if (action.masking === 'none' && !sourceLocal)
    throw refuse('maskingRequired', `A clone from ${from.name} is masked by the project file’s rules`);
  const all = tablesOf(mock, from, action.from.database);
  const tables = action.from.tables ? all.filter((t) => action.from.tables?.includes(t.name)) : all;
  const { masking, checkByHand } =
    action.masking === 'project' ? maskingFor(mock, from.id, tables) : { masking: [], checkByHand: [] };
  const { database } = action.into;
  const replaced = exists(mock, into, database);
  const staging = `${database}__masking_${short(newId)}`;
  const q = (name: string) => quote(into, name);
  const masked = [...new Set(masking.map((m) => m.table))];
  const names = tables.map((t) => t.name);
  const steps: SnapshotPlan['steps'] = [
    { title: `Create the staging database ${staging}`, sql: `CREATE DATABASE ${q(staging)}`, argv: null },
    ...chunks(names).map((part) => ({
      title: `Stream ${part.length} tables from ${from.name} into it, through no file`,
      sql: null,
      argv: [DUMP[from.engine] ?? 'mysqldump', '--single-transaction', action.from.database, ...part],
    })),
    ...masked.map((table) => ({
      title: `Mask ${table}`,
      sql: `UPDATE ${q(table)} SET ${masking
        .filter((m) => m.table === table)
        .map((m) => `${q(m.column)} = ${maskExpression(m.fn, q(m.column), q('id'))}`)
        .join(', ')}`,
      argv: null,
    })),
    ...(masking.length > 0 ? [{ title: 'Check every masked column', sql: null, argv: null }] : []),
    ...(replaced ? [{ title: `Drop ${database}`, sql: `DROP DATABASE ${q(database)}`, argv: null }] : []),
    ...chunks(names).map((part) => ({
      title: `Move ${part.length} tables into ${database}`,
      sql: `RENAME TABLE ${part.map((t) => `${q(staging)}.${q(t)} TO ${q(database)}.${q(t)}`).join(', ')}`,
      argv: null,
    })),
    { title: `Drop ${staging}`, sql: `DROP DATABASE ${q(staging)}`, argv: null },
  ];
  const summary = `Clone ${tables.length} tables from ${from.name} (${from.environment}) into ${into.name}/${database}${action.masking === 'project' ? ', masked by the project file’s rules' : ''}`;
  const approval = intoApproval(into, database, replaced, summary);
  return {
    plan: {
      action: 'clone',
      target: { connectionName: into.name, database, environment: into.environment, replaced },
      steps,
      masking,
      checkByHand,
      estimateBytes: null,
      confirmation: null,
      warnings: [],
    },
    approval: replaced || sourceLocal ? approval : { ...approval, atLeast: 'confirm' },
    connectionId: into.id,
    apply: () => null,
  };
}

function remove(mock: MockState, action: Extract<SnapshotAction, { action: 'remove' }>): Built {
  const snapshot = snapshotOf(mock, action.snapshotId);
  const connection = mock.connections.get(snapshot.connectionId);
  const steps: SnapshotPlan['steps'] =
    snapshot.method === 'template' && connection
      ? [
          {
            title: 'Drop the snapshot’s database',
            sql: `DROP DATABASE ${quote(connection, `${snapshot.database}__snap_${short(snapshot.id)}`)}`,
            argv: null,
          },
        ]
      : [{ title: 'Delete the snapshot’s file', sql: null, argv: null }];
  const name = connection?.name ?? snapshot.database;
  return {
    plan: {
      action: 'remove',
      target: null,
      steps,
      masking: [],
      checkByHand: [],
      estimateBytes: null,
      confirmation: null,
      warnings: [],
    },
    approval: {
      riskClass: 'write',
      target: `${name}/${snapshot.database}`,
      context: { tag: connection?.environment ?? 'local', name },
      summary: `Remove the snapshot of ${snapshot.database}`,
    },
    connectionId: snapshot.connectionId,
    apply: () => {
      storeOf(mock).snapshots.delete(snapshot.id);
      return { snapshotId: snapshot.id, reason: 'removed' };
    },
  };
}

export function build(mock: MockState, action: SnapshotAction, newId: string): Built {
  switch (action.action) {
    case 'create':
      return create(mock, action, newId);
    case 'restore':
      return restore(mock, action);
    case 'clone':
      return clone(mock, action, newId);
    case 'remove':
      return remove(mock, action);
  }
}
