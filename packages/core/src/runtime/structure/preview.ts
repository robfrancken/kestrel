import { createHash } from 'node:crypto';

import type { ConfirmationRequired, ObjectRef, StatementSummary, StructureOperation } from '@suite/contracts';

import { statementsDigest } from '../edits/preview';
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
  const dialect = connections.dialect(connectionId);
  const current =
    op.kind === 'alterTable'
      ? // The table in the database the statements will run in.
        await schema.table(
          { ...op.ref, connectionId, database: database ?? op.ref.database },
          { fresh: true },
        )
      : null;
  const built = dialect.structure(op, current);
  const transactionalDdl = connections.ready(connectionId).capabilities?.transactionalDdl === true;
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
