import {
  suiteError,
  type CellValue,
  type CORE_METHODS,
  type ParsedParamsOf,
  type ResultInfo,
} from '@suite/contracts';

import type { OriginPort, ResultWriter } from '#core/services';
import { rowEditsOff } from '../capabilities';
import type { TableDeps } from './index';
import { keyColumns } from './key';
import { browseSession, checkAppReads, summaries } from './statements';

export type PageParams = ParsedParamsOf<typeof CORE_METHODS, 'table.page'>;
export type SqlParams = ParsedParamsOf<typeof CORE_METHODS, 'table.sql'>;

/** Rows returned with the page; the rest come from results.rows (spec 02 §5.12). */
const FIRST_WINDOW = 5000;

/** The page's SELECT, exactly as table.page runs it: written for the `browse` session it runs on (ROB-96). */
export async function pageSql(deps: TableDeps, params: SqlParams & { columns?: string[] }): Promise<string> {
  return (await browseSession(deps.connections, params.ref)).dialect().select({
    ref: params.ref,
    columns: params.columns && params.columns.length > 0 ? params.columns : null,
    filters: params.filters,
    sort: params.sort,
    limit: params.limit,
    offset: params.offset,
  });
}

/**
 * table.page (spec 01 §4.4): the dialect's SELECT on the `browse` session (origin `app`), stored as a result with no
 * run, marked editable when the table has a key.
 */
export async function page(
  deps: TableDeps,
  params: PageParams,
  origin: OriginPort,
  signal?: AbortSignal,
): Promise<{ result: ResultInfo; sql: string; rows: CellValue[][] }> {
  const { connections, results, safety, schema } = deps;
  const { ref } = params;
  const sql = await pageSql(deps, params);
  const dialect = connections.dialect(ref.connectionId);
  await checkAppReads(safety, ref.connectionId, 'browse', summaries([sql], dialect.sqlToolsDialect));
  const session = await browseSession(connections, ref);
  const { config } = connections.ready(ref.connectionId);
  const source = { connectionId: ref.connectionId, engine: config.engine, savedAt: config.updatedAt };
  let writer: ResultWriter | null = null;
  try {
    await session.execute(sql, {
      origin: 'app',
      signal: signal ?? new AbortController().signal,
      batchSize: 1000,
      onColumns(columns) {
        writer = results.create({
          columns,
          runId: null,
          statementIndex: null,
          origin,
          source,
        });
      },
      async onRows(rows) {
        await writer?.append(rows);
      },
    });
  } catch (error) {
    const opened = writer as ResultWriter | null;
    if (opened) results.close([opened.id]);
    throw error;
  }
  const opened = writer as ResultWriter | null;
  if (!opened) throw suiteError('INTERNAL', 'The table page returned no columns');
  opened.complete({ truncated: false });

  let notEditableReason: ResultInfo['notEditableReason'] = 'readOnly';
  try {
    // An engine that edits rows later (WP 5.5) never offers a page for editing.
    const rowEdits = !rowEditsOff(connections.ready(ref.connectionId).capabilities);
    if (!rowEdits) notEditableReason = 'asyncMutations';
    const key =
      rowEdits && (ref.kind === 'table' || ref.kind === 'partition')
        ? keyColumns(await schema.table(ref), ref.kind)
        : null;
    if (key) {
      results.setEditable(opened.id, { table: ref, keyColumns: key });
      notEditableReason = null;
    } else if (rowEdits && (ref.kind === 'table' || ref.kind === 'partition'))
      notEditableReason = 'noKeyColumns';
    // Cancelled after the statement finished: the client never sees this result's id, so nobody else closes it.
    if (signal?.aborted) throw suiteError('CANCELLED', 'Cancelled');
  } catch (error) {
    results.close([opened.id]);
    throw error;
  }
  // The store keeps no reason; the page reports it with the result it opened.
  const result = { ...results.info(opened.id), notEditableReason };
  return { result, sql, rows: results.rows(opened.id, 0, FIRST_WINDOW) };
}
