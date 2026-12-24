import {
  suiteError,
  SuiteErrorException,
  toSuiteError,
  type CellValue,
  type ConfirmationRequired,
  type EditValue,
  type FilterGroup,
  type ObjectRef,
  type RowChange,
} from '@suite/contracts';

import type { RuntimeSession } from '../managed-session';
import { windowRow } from '../results/values';
import { browseSession, exclusive, rollbackQuietly, runCollecting, summaries } from '../table/statements';
import type { EditsDeps } from './index';
import { generate, previewKey, statementsDigest, type GeneratedEdits } from './preview';

export type CommitResult =
  | {
      status: 'applied';
      results: { index: number; rowsAffected: number; row: Record<string, CellValue> | null }[];
    }
  | ConfirmationRequired;

const isDefault = (value: EditValue | undefined): value is { $default: true } =>
  typeof value === 'object' && value !== null && '$default' in value;

/** lastInsertId as a key value: a number when it fits, else a bigint. */
const insertId = (id: string): CellValue =>
  Number.isSafeInteger(Number(id)) ? Number(id) : { $t: 'bigint', v: id };

/** The key of the row a change left behind, when it can be known without RETURNING. */
function keyAfter(
  change: RowChange,
  generated: GeneratedEdits,
  lastInsertId: string | null,
): Record<string, CellValue> | null {
  const key = generated.keyColumns;
  if (change.op === 'delete') return null;
  if (change.op === 'update') {
    const after: Record<string, CellValue> = {};
    for (const column of key) {
      const set = change.set[column];
      if (isDefault(set)) return null;
      after[column] = column in change.set ? (set ?? null) : (change.key[column] ?? null);
    }
    return after;
  }
  const given = key.every((column) => column in change.values && !isDefault(change.values[column]));
  if (given) return Object.fromEntries(key.map((column) => [column, change.values[column] as CellValue]));
  const [only] = key;
  const auto = generated.structure.columns.find((c) => c.name === only)?.autoIncrement === true;
  if (key.length === 1 && only !== undefined && auto && lastInsertId !== null)
    return { [only]: insertId(lastInsertId) };
  return null;
}

/**
 * An update or a delete whose key matched no row (hunt 8 F2): another client deleted the row, or changed its key,
 * since it was loaded. Counting that as saved would drop the user's edit without a word.
 */
const rowGone = () =>
  suiteError(
    'NOT_FOUND',
    'A row you changed is no longer in the table: it was deleted, or its key changed, since it was loaded. ' +
      'Nothing was saved.',
    { hint: 'Reload the rows to see them as they are now. Your changes are still there to save again.' },
  );

const keyFilter = (key: Record<string, CellValue>): FilterGroup => ({
  type: 'group',
  id: 'key',
  enabled: true,
  op: 'and',
  items: Object.entries(key).map(([column, value], i) => ({
    type: 'condition' as const,
    id: `key${i}`,
    enabled: true,
    column,
    operator: value === null ? ('isNull' as const) : ('eq' as const),
    value,
  })),
});

/** A returned row as the grid gets it: windowed like a result page, so large text and binary stay previews. */
const toRecord = (columns: { name: string }[], row: CellValue[]): Record<string, CellValue> => {
  const shown = windowRow(row);
  return Object.fromEntries(columns.map((c, i) => [c.name, shown[i] ?? null]));
};

/** Re-selects a row by key inside the transaction (engines without RETURNING). */
async function reselect(
  deps: EditsDeps,
  session: RuntimeSession,
  ref: ObjectRef,
  key: Record<string, CellValue>,
): Promise<Record<string, CellValue> | null> {
  const dialect = session.dialect();
  const sql = await dialect.select({
    ref,
    columns: null,
    filters: keyFilter(key),
    sort: [],
    limit: 1,
    offset: 0,
  });
  await deps.safety.check({
    connectionId: ref.connectionId,
    sessionKey: 'browse',
    statements: summaries([sql], dialect.sqlToolsDialect),
    origin: 'grid',
  });
  const { columns, rows } = await runCollecting(session, sql, 'grid');
  const [row] = rows;
  return columns && row ? toRecord(columns, row) : null;
}

/**
 * edits.commit (spec 01 §4.4, 02 §5.13): regenerates the statements, refuses them unless they are the previewed ones
 * (the gate's token, or the remembered preview when the level issues none), then runs them in one transaction on
 * `browse`. Rows come from RETURNING, or from a re-select by key. An update or a delete that matched no row fails the
 * commit. Any failure rolls everything back.
 */
export async function commit(
  deps: EditsDeps,
  ref: ObjectRef,
  changes: RowChange[],
  confirmationToken?: string,
): Promise<CommitResult> {
  const generated = await generate(deps, ref, changes);
  const requestKey = previewKey(ref, changes);
  deps.previews.check(requestKey, statementsDigest(generated.statements));
  const gate = await deps.safety.check({
    connectionId: ref.connectionId,
    sessionKey: 'browse',
    statements: generated.summaries,
    origin: 'grid',
    ...(confirmationToken === undefined ? {} : { confirmationToken }),
  });
  if ('status' in gate) return gate;
  deps.previews.forget(requestKey);

  const session = await browseSession(deps.connections, ref);
  return exclusive(session, async () => {
    const results: { index: number; rowsAffected: number; row: Record<string, CellValue> | null }[] = [];
    await runCollecting(session, 'BEGIN', 'grid');
    let index = 0;
    try {
      for (const [i, sql] of generated.statements.entries()) {
        index = i;
        const change = changes[i] as RowChange;
        const { result, columns, rows } = await runCollecting(session, sql, 'grid');
        // A row-returning statement (MariaDB's INSERT … RETURNING) may report no count: it affected what it returned.
        const affected = result.rowsAffected ?? (result.returnedRows ? rows.length : null);
        if (affected === 0 && change.op !== 'insert') throw rowGone();
        let row: Record<string, CellValue> | null = null;
        const [returned] = rows;
        if (result.returnedRows && columns && returned) row = toRecord(columns, returned);
        else if (!result.returnedRows) {
          const key = keyAfter(change, generated, result.lastInsertId);
          if (key) row = await reselect(deps, session, ref, key);
        }
        results.push({ index: i, rowsAffected: affected ?? 0, row });
      }
      index = generated.statements.length;
      await runCollecting(session, 'COMMIT', 'grid');
    } catch (error) {
      await rollbackQuietly(session, 'grid');
      const failure = toSuiteError(error);
      const at = index < generated.statements.length ? { index } : {};
      throw new SuiteErrorException({ ...failure, data: { ...failure.data, ...at } });
    }
    return { status: 'applied', results };
  });
}
