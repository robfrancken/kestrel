import { createHash } from 'node:crypto';

import {
  suiteError,
  type ConfirmationRequired,
  type ObjectRef,
  type StatementSummary,
  type StructureOperation,
} from '@suite/contracts';

import { capabilityRefusal, transactionsOff } from '../capabilities';
import { statementsDigest } from '../edits/preview';
import type { RuntimeSession } from '../managed-session';
import { summaries } from '../table/statements';
import type { StructureDeps } from './index';

export interface GeneratedStructure {
  statements: string[];
  warnings: string[];
  transactional: boolean;
  summaries: StatementSummary[];
}

/** The object an operation changes, when it names one. */
export function refOf(op: StructureOperation): ObjectRef | null {
  return op.kind === 'alterTable' ||
    op.kind === 'dropObject' ||
    op.kind === 'truncateTable' ||
    op.kind === 'renameObject'
    ? op.ref
    : null;
}

/** The database an operation runs in: the one asked for, else the one it names; null for the default one. */
export const targetDatabase = (database: string | null, op: StructureOperation): string | null =>
  database ?? refOf(op)?.database ?? (op.kind === 'createTable' ? op.table.database : null) ?? null;

/** The `browse` session an operation's statements run on, in its target database. */
export function structureSession(
  deps: StructureDeps,
  connectionId: string,
  database: string | null,
  op: StructureOperation,
): Promise<RuntimeSession> {
  return deps.connections.session(connectionId, 'browse', {
    database: targetDatabase(database, op) ?? deps.connections.ready(connectionId).defaultDatabase(),
  });
}

export const previewKey = (connectionId: string, database: string | null, op: StructureOperation): string =>
  createHash('sha256')
    .update(JSON.stringify([connectionId, database, op]))
    .digest('hex');

/**
 * The statements for `op`. An ALTER is built from the table's current structure, read from the catalog (not the
 * cache) so a change by another client shows as different SQL. Transactional only when both the dialect says so for
 * this operation and the engine has transactional DDL.
 */
export async function generate(
  deps: StructureDeps,
  connectionId: string,
  database: string | null,
  op: StructureOperation,
): Promise<GeneratedStructure> {
  const { connections, schema } = deps;
  // Written for the session they run on, as it reads literals (ROB-96).
  const dialect = (await structureSession(deps, connectionId, database, op)).dialect();
  const current =
    op.kind === 'alterTable'
      ? // The table in the database the statements will run in.
        await schema.table(
          { ...op.ref, connectionId, database: database ?? op.ref.database },
          { fresh: true },
        )
      : null;
  const { capabilities } = connections.ready(connectionId);
  // An engine that lists the operations, changes or column parts it takes (WP 5.5) gets only those.
  const refused = capabilityRefusal(capabilities, op, current);
  if (refused !== null) throw suiteError('UNSUPPORTED', refused);
  const built = await dialect.structure(op, current);
  const transactionalDdl = capabilities?.transactionalDdl === true && !transactionsOff(capabilities);
  return {
    statements: built.statements,
    warnings: built.warnings,
    transactional: built.transactional && transactionalDdl,
    summaries: summaries(built.statements, dialect.sqlToolsDialect),
  };
}

/** structure.preview (spec 02 §5.14): statements, warnings, how they will run, and the gate's confirmation. */
export async function preview(
  deps: StructureDeps,
  connectionId: string,
  database: string | null,
  op: StructureOperation,
): Promise<{
  statements: string[];
  warnings: string[];
  transactional: boolean;
  confirmation: ConfirmationRequired | null;
}> {
  const generated = await generate(deps, connectionId, database, op);
  const confirmation = deps.safety.confirmationFor({
    connectionId,
    sessionKey: 'browse',
    statements: generated.summaries,
    origin: 'structure',
  });
  deps.previews.remember(previewKey(connectionId, database, op), statementsDigest(generated.statements));
  const { statements, warnings, transactional } = generated;
  return { statements, warnings, transactional, confirmation };
}
