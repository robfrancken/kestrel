import { createHash } from 'node:crypto';

import {
  suiteError,
  type ConfirmationRequired,
  type ObjectRef,
  type RowChange,
  type StatementSummary,
  type TableStructure,
} from '@suite/contracts';

import { rowEditsOff, rowEditsRefused } from '../capabilities';
import type { EditsDeps } from './index';
import { keyColumns } from '../table/key';
import { browseSession, summaries } from '../table/statements';

export interface GeneratedEdits {
  structure: TableStructure;
  keyColumns: string[];
  statements: string[];
  summaries: StatementSummary[];
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** Identifies a preview by what was asked: the same table and the same changes. */
export const previewKey = (ref: ObjectRef, changes: RowChange[]): string =>
  sha256(JSON.stringify([ref.connectionId, ref.database, ref.schema, ref.name, ref.kind, changes]));

export const statementsDigest = (statements: string[]): string => sha256(statements.join('\u0000'));

/**
 * The statements for `changes` from the table's current structure (read from the catalog, not the cache, so a
 * change by another client shows as different SQL). READ_ONLY_VIOLATION at level readOnly, NOT_EDITABLE without a key.
 */
export async function generate(
  deps: EditsDeps,
  ref: ObjectRef,
  changes: RowChange[],
): Promise<GeneratedEdits> {
  const { connections, safety, schema } = deps;
  if (rowEditsOff(connections.ready(ref.connectionId).capabilities)) throw rowEditsRefused();
  if (safety.effectiveLevel(ref.connectionId).level === 'readOnly')
    throw suiteError('READ_ONLY_VIOLATION', 'The connection is read-only: its rows cannot be edited', {
      hint: 'Change the safe mode of the connection to edit data.',
    });
  if (ref.kind !== 'table' && ref.kind !== 'partition')
    throw suiteError('NOT_EDITABLE', `${ref.name} is not a table, so its rows cannot be edited`);
  const structure = await schema.table(ref, { fresh: true });
  const key = keyColumns(structure, ref.kind);
  if (!key)
    throw suiteError(
      'NOT_EDITABLE',
      `${ref.name} has no primary key or unique key, so its rows cannot be edited`,
      {
        hint: 'Add a primary key to the table to edit it.',
      },
    );
  // Written for the session they run on, as it reads literals (ROB-96).
  const dialect = (await browseSession(connections, ref)).dialect();
  const returning = connections.ready(ref.connectionId).capabilities?.returning ?? 'none';
  const statements = await dialect.rowChanges({
    ref,
    structure,
    keyColumns: key,
    changes,
    returning: returning !== 'none',
  });
  return {
    structure,
    keyColumns: key,
    statements,
    summaries: summaries(statements, dialect.sqlToolsDialect),
  };
}

/** edits.preview (spec 02 §5.13): the exact statements, and the gate's confirmation for origin `grid`. */
export async function preview(
  deps: EditsDeps,
  ref: ObjectRef,
  changes: RowChange[],
): Promise<{ statements: string[]; confirmation: ConfirmationRequired | null }> {
  const generated = await generate(deps, ref, changes);
  const confirmation = deps.safety.confirmationFor({
    connectionId: ref.connectionId,
    sessionKey: 'browse',
    statements: generated.summaries,
    origin: 'grid',
  });
  deps.previews.remember(previewKey(ref, changes), statementsDigest(generated.statements));
  return { statements: generated.statements, confirmation };
}
