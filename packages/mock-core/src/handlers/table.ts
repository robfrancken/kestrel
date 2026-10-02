import {
  ftError,
  FtErrorException,
  type CellValue,
  type ObjectRef,
  type ResultInfo,
} from '@freetable/contracts';

import { asMockEngine } from '../fixtures/engines';
import { lazyRows, structureOf, type MockRelation } from '../fixtures/servers';
import { defineMockHandlers } from '../runtime/define';
import { compareCells, matches } from '../runtime/filters';
import { countSql, selectSql } from '../runtime/sql';
import type { MockState } from '../runtime/state';
import { keyOf } from '../runtime/tables';

const SCAN_LIMIT = 200_000;

/** Indexes of the rows that pass `filters`, in `sort` order. */
function pick(
  relation: MockRelation,
  filters: Parameters<typeof matches>[0],
  sort: { column: string; direction: 'asc' | 'desc' }[],
): number[] | null {
  const total = relation.rows.count();
  if (filters === null && sort.length === 0) return null;
  if (total > SCAN_LIMIT)
    throw ftError(
      'UNSUPPORTED',
      `The mock core filters and sorts at most ${SCAN_LIMIT.toLocaleString('en')} rows`,
    );
  const names = relation.table.columns.map((c) => c.name);
  const at = (column: string): number => {
    const i = names.indexOf(column);
    if (i < 0) throw ftError('QUERY_ERROR', `column "${column}" does not exist`, { engineCode: '42703' });
    return i;
  };
  const order = sort.map((s) => ({ i: at(s.column), desc: s.direction === 'desc' }));
  const picked: number[] = [];
  for (let r = 0; r < total; r++) {
    const row = relation.rows.at(r) ?? [];
    if (matches(filters, (column) => row[at(column)] ?? null)) picked.push(r);
  }
  return picked.sort((a, b) => {
    for (const { i, desc } of order) {
      const c = compareCells(relation.rows.at(a)?.[i] ?? null, relation.rows.at(b)?.[i] ?? null);
      if (c !== 0) return desc ? -c : c;
    }
    return a - b;
  });
}

function failIfScenario(mock: MockState): void {
  if (mock.scenario.queryFailure) throw new FtErrorException(mock.scenario.queryFailure);
}

function logApp(mock: MockState, ref: ObjectRef, sql: string, rowCount: number | null): void {
  mock.console({
    connectionId: ref.connectionId,
    sessionKey: 'browse',
    origin: 'app',
    sql,
    startedAt: mock.iso(),
    durationMs: 1,
    status: 'ok',
    rowCount,
    rowsAffected: null,
    error: null,
  });
}

export default defineMockHandlers({
  'table.page': ({ ref, filters, sort, offset, limit, columns }, { mock }) => {
    failIfScenario(mock);
    const relation = mock.relation(ref);
    const { server } = mock.ready(ref.connectionId);
    const engine = asMockEngine(server.engine);
    const structure = structureOf(server, relation);
    const names = structure.columns.map((c) => c.name);
    const shown = columns?.length
      ? columns.map((c) => {
          const i = names.indexOf(c);
          if (i < 0) throw ftError('QUERY_ERROR', `column "${c}" does not exist`, { engineCode: '42703' });
          return i;
        })
      : names.map((_, i) => i);
    const order = pick(relation, filters, sort);
    const total = order ? order.length : relation.rows.count();
    const start = Math.min(offset, total);
    const count = Math.min(limit, total - start);
    const rowAt = (i: number): CellValue[] => {
      const row = relation.rows.at(order ? (order[start + i] ?? -1) : start + i) ?? [];
      return shown.map((c) => row[c] ?? null);
    };
    const key = relation.kind === 'table' ? keyOf(structure) : null;
    const editable: Pick<ResultInfo, 'editable' | 'notEditableReason'> =
      relation.kind !== 'table'
        ? { editable: null, notEditableReason: 'readOnly' }
        : key
          ? { editable: { table: structure.ref, keyColumns: key }, notEditableReason: null }
          : { editable: null, notEditableReason: 'noKeyColumns' };
    const result = mock.results.create({
      connectionId: ref.connectionId,
      engine,
      runId: null,
      statementIndex: null,
      columns: shown.map((i) => {
        const c = structure.columns[i];
        return {
          name: c?.name ?? '',
          typeName: c?.baseType ?? 'text',
          kind: relation.table.columns[i]?.kind ?? 'other',
          nullable: c?.nullable ?? null,
          source: {
            database: relation.database,
            schema: relation.schema,
            table: relation.name,
            column: c?.name ?? '',
          },
        };
      }),
      rows: lazyRows(count, rowAt),
      visible: count,
      complete: true,
      ...editable,
    });
    const sql = selectSql(engine, {
      ref: structure.ref,
      columns: columns ?? null,
      filters,
      sort,
      limit,
      offset,
    });
    logApp(mock, ref, sql, count);
    return { result, sql, rows: mock.results.rows(result.resultId, 0, 5000) };
  },
  'table.count': ({ ref, filters, mode }, { mock }) => {
    failIfScenario(mock);
    const relation = mock.relation(ref);
    if (mode === 'estimate') return { count: Math.round(relation.rows.count() / 10) * 10, exact: false };
    const engine = asMockEngine(mock.ready(ref.connectionId).server.engine);
    const order = pick(relation, filters, []);
    const count = order ? order.length : relation.rows.count();
    logApp(mock, ref, countSql(engine, ref, filters), 1);
    return { count, exact: true };
  },
  'table.sql': ({ ref, filters, sort, offset, limit }, { mock }) => {
    mock.relation(ref);
    const engine = asMockEngine(mock.ready(ref.connectionId).server.engine);
    return { sql: selectSql(engine, { ref, filters, sort, offset, limit }) };
  },
  'table.key': ({ ref }, { mock }) => {
    const relation = mock.relation(ref);
    const key =
      relation.kind === 'table' ? keyOf(structureOf(mock.ready(ref.connectionId).server, relation)) : null;
    return key ? { keyColumns: key, reason: null } : { keyColumns: null, reason: 'noKey' as const };
  },
});
