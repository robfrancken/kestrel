import {
  suiteError,
  SuiteErrorException,
  isSuiteError,
  toSuiteError,
  type CellValue,
  type ColumnMeta,
  type ConfirmationRequired,
  type SuiteError,
  type ResultInfo,
  type SessionKey,
  type SessionState,
  type QueryParams,
  type RunOrigin,
  type StatementSummary,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';
import { historyParameters } from '@suite/sql-tools';

import { asMockEngine, isMysqlFamily, type MockEngine } from '../fixtures/engines';
import { lazyRows, schemaKey, structureOf, type MockRelation, type MockRows } from '../fixtures/servers';
import { configureSession, sessionState, updateSession, type OpenConnection } from './connections';
import { sleep } from './latency';
import { inlineParams, type InlinedParams } from './params';
import { arrayRows } from './results';
import { effectiveLevel, summarize } from './safety';
import { keyOf, rowEditsOff } from './tables';
import type { MockState } from './state';
import {
  blankComments,
  commandOf,
  lineColumn,
  parseMagic,
  parseSelectFrom,
  parseSelectList,
  sleepSeconds,
  type Magic,
} from './statements';

// query.run (spec 01 §4.2): split, gate, then run each statement and emit statementStarted → resultOpened →
// resultProgress (≤ 10 per second) → statementFinished, then runFinished. Every statement goes to the console log and
// history.

export interface Run {
  runId: string;
  connectionId: string;
  controller: AbortController;
}

export interface RunParams {
  connectionId: string;
  sessionKey: SessionKey;
  database?: string | null | undefined;
  sql: string;
  sqlOffset: number;
  params?: QueryParams | undefined;
  /** WP 5.17: `ai` for text the user accepted from AI; the gate, the console and history get it. */
  origin?: RunOrigin | undefined;
  options?:
    | { stopOnError?: boolean | undefined; maxRows?: number | undefined; explain?: boolean | undefined }
    | undefined;
  confirmationToken?: string | undefined;
}

interface Outcome {
  columns: ColumnMeta[] | null;
  rows: MockRows;
  rowsAffected: number | null;
  command: string | null;
  /** The relation a `SELECT … FROM` read, for the result's editability (WP 3.1). */
  relation?: MockRelation;
  /** The statement joins or combines row sources: never editable. */
  joined?: boolean;
}

const STREAM_THRESHOLD = 20_000;

function queryError(message: string, engineCode: string, at?: number): SuiteErrorException {
  return suiteError('QUERY_ERROR', message, {
    engineCode,
    ...(at === undefined ? {} : { position: { offset: at, line: 1, column: at + 1 } }),
  });
}

function missingTable(
  engine: MockEngine,
  name: string,
  database: string | null,
  at: number,
): SuiteErrorException {
  if (isMysqlFamily(engine)) return queryError(`Table '${database ?? ''}.${name}' doesn't exist`, '1146', at);
  if (engine === 'sqlite') return queryError(`no such table: ${name}`, 'SQLITE_ERROR', at);
  return queryError(`relation "${name}" does not exist`, '42P01', at);
}

function findRelation(open: OpenConnection, session: SessionState, parts: string[]): MockRelation | null {
  const { server } = open;
  const name = parts[parts.length - 1] ?? '';
  const qualifier = parts.length >= 2 ? parts[parts.length - 2] : undefined;
  const engine = server.engine;
  const database =
    isMysqlFamily(engine) && qualifier !== undefined
      ? qualifier
      : parts.length === 3
        ? parts[0]
        : session.database;
  const db = server.databases.get(database ?? server.defaultDatabase);
  if (!db) return null;
  if (engine !== 'postgres') return db.schemas.get('')?.relations.get(name) ?? null;
  const schemas = qualifier !== undefined ? [qualifier] : [session.schema ?? 'public', 'public'];
  for (const schema of schemas) {
    const relation = db.schemas.get(schemaKey(schema))?.relations.get(name);
    if (relation) return relation;
  }
  return null;
}

const GENERIC_COLUMNS: ColumnMeta[] = [
  { name: 'id', typeName: 'int4', kind: 'number', nullable: false, source: null },
  { name: 'name', typeName: 'text', kind: 'text', nullable: true, source: null },
  { name: 'amount', typeName: 'numeric', kind: 'decimal', nullable: true, source: null },
  { name: 'created_at', typeName: 'timestamptz', kind: 'timestamp', nullable: true, source: null },
  { name: 'active', typeName: 'bool', kind: 'boolean', nullable: true, source: null },
];

/** `-- mock:rows=N`: N generated rows of five columns. */
function genericRows(count: number): MockRows {
  return lazyRows(count, (i): CellValue[] => [
    i + 1,
    `row ${i + 1}`,
    { $t: 'decimal', v: ((i * 7.31) % 1000).toFixed(2) },
    { $t: 'timestamp', v: `2026-09-${String((i % 28) + 1).padStart(2, '0')} 10:00:00+00`, tz: true },
    i % 3 !== 0,
  ]);
}

/** Like the core's decideEditability (WP 3.1): one table, its key among the columns, no computed columns. */
function editability(
  mock: MockState,
  open: OpenConnection,
  connectionId: string,
  outcome: Outcome,
): Pick<ResultInfo, 'editable' | 'notEditableReason'> {
  const no = (reason: NonNullable<ResultInfo['notEditableReason']>) => ({
    editable: null,
    notEditableReason: reason,
  });
  if (rowEditsOff(mock, connectionId)) return no('asyncMutations');
  if (effectiveLevel(mock, connectionId).level === 'readOnly') return no('readOnly');
  const columns = outcome.columns ?? [];
  const sourced = columns.filter((c) => c.source !== null);
  if (sourced.length === 0 || !outcome.relation) return no('unknownSource');
  if (outcome.joined) return no('multipleTables');
  if (sourced.length < columns.length) return no('computedColumns');
  const structure = structureOf(open.server, outcome.relation);
  const key = outcome.relation.kind === 'table' ? keyOf(structure) : null;
  const names = (key ?? []).map((k) => columns.find((c) => c.source?.column === k)?.name);
  if (!key || names.some((n) => n === undefined)) return no('noKeyColumns');
  return { editable: { table: structure.ref, keyColumns: names as string[] }, notEditableReason: null };
}

function relationColumns(open: OpenConnection, relation: MockRelation): ColumnMeta[] {
  const structure = structureOf(open.server, relation);
  return structure.columns.map((c, i) => ({
    name: c.name,
    typeName: c.baseType,
    kind: relation.table.columns[i]?.kind ?? 'other',
    nullable: c.nullable,
    source: { database: relation.database, schema: relation.schema, table: relation.name, column: c.name },
  }));
}

function selectFrom(open: OpenConnection, session: SessionState, text: string): Outcome | null {
  const select = parseSelectFrom(text);
  if (!select) return null;
  const relation = findRelation(open, session, select.table);
  if (!relation)
    throw missingTable(open.server.engine, select.table.join('.'), session.database, select.tableAt);
  const all = relationColumns(open, relation);
  const total = relation.rows.count();
  const start = Math.min(select.offset, total);
  const end = select.limit === null ? total : Math.min(total, start + select.limit);
  if (select.items.length === 1 && /^count\s*\(\s*\*\s*\)$/i.test(select.items[0] ?? '')) {
    return {
      columns: [{ name: 'count', typeName: 'int8', kind: 'bigint', nullable: false, source: null }],
      rows: arrayRows([[total]]),
      rowsAffected: null,
      command: 'SELECT',
    };
  }
  const star = select.items.length === 1 && select.items[0] === '*';
  // Plain column names (with an optional alias) select those columns; any other expression shows as an empty column.
  const parts = select.items.map((item) => {
    const alias = /^([\s\S]+?)\s+AS\s+("(?:[^"]|"")+"|`[^`]+`|[A-Za-z_]\w*)$/i.exec(item);
    const expression = (alias?.[1] ?? item).trim();
    const name = expression.replace(/^.*\./, '').replace(/^["`](.*)["`]$/, '$1');
    return {
      expression,
      alias: alias?.[2]?.replace(/^["`](.*)["`]$/, '$1') ?? null,
      index: all.findIndex((c) => c.name === name),
    };
  });
  const picked = star ? all.map((_, i) => i) : parts.map((p) => p.index);
  const columns = star
    ? all
    : parts.map((p, n): ColumnMeta => {
        const column = all[p.index];
        if (column) return p.alias === null ? column : { ...column, name: p.alias };
        return {
          name: p.alias ?? select.items[n] ?? '?column?',
          typeName: 'text',
          kind: 'text',
          nullable: null,
          source: null,
        };
      });
  // A result keeps the rows as they were when it ran, as the core's store does: later edits and structure changes
  // to the table don't move or change them. Generated rows never change, so they stay lazy.
  const snapshot =
    relation.rows
      .stored()
      ?.slice(start, end)
      .map((row) => [...row]) ?? null;
  return {
    columns,
    rows: lazyRows(end - start, (i) => {
      const row = (snapshot ? snapshot[i] : relation.rows.at(start + i)) ?? [];
      return picked.map((p) => (p < 0 ? null : (row[p] ?? null)));
    }),
    rowsAffected: null,
    command: 'SELECT',
    relation,
    joined:
      /\b(JOIN|STRAIGHT_JOIN|UNION|INTERSECT|EXCEPT)\b/i.test(text) ||
      /\bFROM\s+[\w."`]+(\s+(AS\s+)?\w+)?\s*,/i.test(text),
  };
}

async function execute(
  mock: MockState,
  open: OpenConnection,
  session: SessionState,
  statement: StatementSummary,
  magic: Magic,
  explain: boolean,
  signal: AbortSignal,
): Promise<Outcome> {
  const text = blankComments(statement.sql);
  const { classification } = statement;
  const none = (command: string | null, rowsAffected: number | null = null): Outcome => ({
    columns: null,
    rows: arrayRows([]),
    rowsAffected,
    command,
  });
  if (explain) {
    return {
      columns: [{ name: 'QUERY PLAN', typeName: 'text', kind: 'text', nullable: null, source: null }],
      rows: arrayRows([['Seq Scan on mock  (cost=0.00..35.50 rows=2550 width=4)'], ['  (mock plan)']]),
      rowsAffected: null,
      command: 'EXPLAIN',
    };
  }
  if (magic.rows !== null)
    return { columns: GENERIC_COLUMNS, rows: genericRows(magic.rows), rowsAffected: null, command: 'SELECT' };
  const seconds = sleepSeconds(text);
  if (seconds !== null) {
    await sleep(seconds * 1000, signal);
    return {
      columns: [{ name: 'sleep', typeName: 'void', kind: 'other', nullable: true, source: null }],
      rows: arrayRows([[null]]),
      rowsAffected: null,
      command: 'SELECT',
    };
  }
  const command = commandOf(text);
  switch (classification.kind) {
    case 'transaction': {
      const begins = /^\s*(BEGIN|START)/i.test(text);
      updateSession(mock, session, { open: true, transaction: begins ? 'active' : 'idle' });
      return none(command);
    }
    case 'session': {
      const use = /^\s*USE\s+(\S+)/i.exec(text);
      if (use?.[1])
        configureSession(mock, {
          connectionId: open.connectionId,
          sessionKey: session.sessionKey,
          database: use[1].replace(/[`"]/g, ''),
        });
      return none(command);
    }
    case 'ddl':
      mock.events.broadcast('schema.invalidated', {
        connectionId: open.connectionId,
        database: session.database,
        schema: session.schema,
        ref: null,
      });
      return none(command);
    case 'write': {
      const tuples = /\bVALUES\b/i.test(text) ? (text.match(/\)\s*,\s*\(/g)?.length ?? 0) + 1 : 1;
      return none(command, classification.reasons.includes('deleteAll') ? 42 : tuples);
    }
    case 'read': {
      const fromTable = selectFrom(open, session, text);
      if (fromTable) return fromTable;
      const list = parseSelectList(text);
      if (list) {
        return {
          columns: list.map(({ name, value }) => ({
            name,
            typeName: typeof value === 'number' ? 'numeric' : typeof value === 'boolean' ? 'bool' : 'text',
            kind: typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'boolean' : 'text',
            nullable: null,
            source: null,
          })),
          rows: arrayRows([list.map((c) => c.value)]),
          rowsAffected: null,
          command: 'SELECT',
        };
      }
      return {
        columns: [{ name: 'result', typeName: 'text', kind: 'text', nullable: null, source: null }],
        rows: arrayRows([['ok']]),
        rowsAffected: null,
        command,
      };
    }
    case 'unknown':
      return none(command);
  }
}

/** Maps a statement-relative error position to the editor (spec 02 §3: offset after sqlOffset mapping). */
function placed(error: SuiteError, params: RunParams, statement: StatementSummary): SuiteError {
  if (!error.position) return error;
  const absolute = statement.start + error.position.offset;
  return { ...error, position: { offset: params.sqlOffset + absolute, ...lineColumn(params.sql, absolute) } };
}

/** Rows a `-- mock:progress` statement reads: the server's estimate, and what it reads by the end. */
const PROGRESS_ROWS = 1_000_000;

/**
 * `-- mock:progress=MS` (WP 5.5): the statement runs for MS, and the server's progress arrives as ClickHouse sends it,
 * at most 4 times a second and once at the end.
 */
async function reportProgress(
  mock: MockState,
  origin: OriginPort,
  base: { runId: string; index: number },
  totalMs: number,
  signal: AbortSignal,
): Promise<void> {
  const steps = Math.max(1, Math.ceil(totalMs / 250));
  for (let step = 1; step <= steps; step++) {
    await sleep(totalMs / steps, signal);
    const share = step / steps;
    const readRows = Math.round(PROGRESS_ROWS * share);
    mock.events.toOrigin(origin, 'query.statementProgress', {
      ...base,
      progress: {
        readRows,
        readBytes: readRows * 8,
        totalRows: PROGRESS_ROWS,
        elapsedMs: Math.round(totalMs * share),
      },
    });
  }
}

async function runAll(
  mock: MockState,
  origin: OriginPort,
  run: Run,
  params: RunParams,
  statements: StatementSummary[],
  inlined: InlinedParams | null,
): Promise<void> {
  const started = mock.now().getTime();
  const signal = run.controller.signal;
  const open = mock.ready(params.connectionId);
  const connection = mock.connection(params.connectionId);
  const session = sessionState(mock, params.connectionId, params.sessionKey);
  const stopOnError = params.options?.stopOnError ?? mock.settings['query.stopOnError'];
  const maxRows = params.options?.maxRows ?? mock.settings['query.maxResultRows'];
  const engine = asMockEngine(connection.engine);
  updateSession(mock, session, { open: true, busy: true });
  let halted: 'error' | 'cancelled' | null = null;
  let anyError = false;
  let previousEnd = 0;
  for (const statement of statements) {
    const magic = parseMagic(params.sql.slice(previousEnd, statement.end));
    previousEnd = statement.end;
    const base = { runId: run.runId, index: statement.index };
    if (halted !== null) {
      mock.events.toOrigin(origin, 'query.statementFinished', {
        ...base,
        status: 'skipped',
        durationMs: 0,
        rowsAffected: null,
        notices: [],
        error: null,
        resultId: null,
        command: null,
      });
      continue;
    }
    const startedAt = mock.iso();
    // The values this statement uses, if any: what its history entry keeps (review of #212).
    const used = inlined?.usedBy[statement.index];
    const statementParams = used && Object.keys(used).length > 0 ? used : null;
    const t0 = mock.now().getTime();
    mock.events.toOrigin(origin, 'query.statementStarted', { ...base, startedAt });
    let resultId: string | null = null;
    let outcome: Outcome | null = null;
    let error: SuiteError | null = null;
    let rowCount: number | null = null;
    try {
      if (magic.delayMs !== null) await sleep(magic.delayMs, signal);
      if (magic.progressMs !== null) await reportProgress(mock, origin, base, magic.progressMs, signal);
      if (magic.error !== null)
        throw suiteError(
          magic.error,
          magic.error === 'QUERY_ERROR' ? 'mock error requested by -- mock:error' : `Mock ${magic.error}`,
        );
      if (mock.scenario.queryFailure) throw new SuiteErrorException(mock.scenario.queryFailure);
      outcome = await execute(
        mock,
        open,
        session,
        inlined === null
          ? statement
          : { ...statement, sql: inlined.statements[statement.index] ?? statement.sql },
        magic,
        params.options?.explain ?? false,
        signal,
      );
      if (outcome.columns) {
        const total = outcome.rows.count();
        const limit = maxRows > 0 ? Math.min(total, maxRows) : total;
        const streaming = limit > STREAM_THRESHOLD;
        const info = mock.results.create({
          ...editability(mock, open, params.connectionId, outcome),
          connectionId: params.connectionId,
          engine,
          runId: run.runId,
          statementIndex: statement.index,
          columns: outcome.columns,
          rows: outcome.rows,
          visible: streaming ? 0 : limit,
          complete: !streaming,
          truncated: limit < total,
        });
        resultId = info.resultId;
        mock.events.toOrigin(origin, 'query.resultOpened', { ...base, result: info });
        for (let step = 1; streaming && step <= 10; step++) {
          await sleep(100, signal);
          const visible = Math.round((limit * step) / 10);
          mock.results.grow(info.resultId, visible, step === 10);
          mock.events.toOrigin(origin, 'query.resultProgress', {
            resultId: info.resultId,
            rowCount: visible,
          });
        }
        if (!streaming)
          mock.events.toOrigin(origin, 'query.resultProgress', { resultId: info.resultId, rowCount: limit });
        rowCount = limit;
      }
    } catch (caught) {
      if (signal.aborted || (isSuiteError(caught) && caught.code === 'CANCELLED')) halted = 'cancelled';
      else error = placed(toSuiteError(caught), params, statement);
    }
    const durationMs = mock.now().getTime() - t0;
    const finished = error ? 'error' : halted === 'cancelled' ? 'cancelled' : 'ok';
    if (error) {
      anyError = true;
      if (stopOnError) halted = 'error';
    }
    mock.events.toOrigin(origin, 'query.statementFinished', {
      ...base,
      status: finished,
      durationMs,
      rowsAffected: outcome?.rowsAffected ?? null,
      notices: magic.notices,
      error,
      resultId,
      command: outcome?.command ?? commandOf(statement.sql),
      // What the core reports for a binding driver; `-- mock:inline-params` shows the other case.
      ...(magic.inlineParams && statementParams ? { paramsInlined: true } : {}),
    });
    mock.console({
      connectionId: params.connectionId,
      sessionKey: params.sessionKey,
      origin: params.origin ?? 'editor',
      sql: statement.sql,
      startedAt,
      durationMs,
      status: finished,
      rowCount,
      rowsAffected: outcome?.rowsAffected ?? null,
      error: error?.message ?? null,
    });
    mock.history.push({
      id: mock.id(),
      connectionId: params.connectionId,
      connectionName: connection.name,
      database: session.database,
      sql: statement.sql,
      executedAt: startedAt,
      durationMs,
      status: finished,
      rowCount,
      rowsAffected: outcome?.rowsAffected ?? null,
      errorMessage: error?.message ?? null,
      origin: params.origin ?? 'editor',
      ...(statementParams ? { params: historyParameters(statementParams) } : {}),
    });
  }
  const status = halted ?? (anyError ? 'error' : 'ok');
  mock.persist('history');
  updateSession(mock, session, {
    busy: false,
    ...(status === 'error' && session.transaction === 'active' && engine === 'postgres'
      ? { transaction: 'failed' as const }
      : {}),
  });
  mock.runs.delete(run.runId);
  mock.events.toOrigin(origin, 'query.runFinished', {
    runId: run.runId,
    status,
    durationMs: mock.now().getTime() - started,
  });
}

const hasParams = (params: RunParams): params is RunParams & { params: QueryParams } =>
  params.params !== undefined && Object.keys(params.params).length > 0;

/** query.run: returns at once; the statements run afterwards and report through events. */
export function startRun(
  mock: MockState,
  origin: OriginPort,
  params: RunParams,
): { status: 'started'; runId: string; statements: StatementSummary[] } | ConfirmationRequired {
  const connection = mock.connection(params.connectionId);
  mock.ready(params.connectionId);
  if (params.database !== undefined)
    configureSession(mock, {
      connectionId: params.connectionId,
      sessionKey: params.sessionKey,
      database: params.database,
    });
  const statements = summarize(params.sql, asMockEngine(connection.engine));
  // The mock can't bind, so it runs each statement with its values inlined; everything else keeps the placeholders.
  const inlined = hasParams(params)
    ? inlineParams(
        params.sql,
        statements,
        asMockEngine(connection.engine),
        params.params,
        mock.settings['query.parameterStyles'],
      )
    : null;
  const gate = mock.tokens.check({
    connectionId: params.connectionId,
    sessionKey: params.sessionKey,
    statements,
    origin: params.origin ?? 'editor',
    ...(inlined && inlined.key !== '' ? { params: inlined.key } : {}),
    confirmationToken: params.confirmationToken,
  });
  if ('status' in gate) return gate;
  const run: Run = {
    runId: mock.runtimeId('run'),
    connectionId: params.connectionId,
    controller: new AbortController(),
  };
  mock.runs.set(run.runId, run);
  // After the response: events for this run must not arrive before the window knows its runId.
  setTimeout(() => {
    void runAll(mock, origin, run, params, statements, inlined).catch(() => {
      mock.runs.delete(run.runId);
      mock.events.toOrigin(origin, 'query.runFinished', { runId: run.runId, status: 'error', durationMs: 0 });
    });
  }, 0);
  return { status: 'started', runId: run.runId, statements };
}

/** query.cancel: the running statement ends `cancelled`, the rest `skipped`. A finished run is left alone. */
export function cancelRun(mock: MockState, runId: string): void {
  mock.runs.get(runId)?.controller.abort();
}
