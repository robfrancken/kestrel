import {
  suiteError,
  SuiteErrorException,
  type CellValue,
  type ObjectRef,
  type ResultInfo,
} from '@suite/contracts';

import { asMockEngine } from '../fixtures/engines';
import { lazyRows, structureOf, type MockRelation } from '../fixtures/servers';
import { defineMockHandlers } from '../runtime/define';
import { compareCells, matches } from '../runtime/filters';
import { countSql, selectSql } from '../runtime/sql';
import type { MockState } from '../runtime/state';
import { keyOf, rowEditsOff } from '../runtime/tables';

// Filtering and sorting scan every row. Up to a million (the huge scenario's big_events, WP 2.2 acceptance
// criterion 1): sort keys are read once per row rather than per comparison, and for generated tables, which never
// change, the last orders are kept so paging through a sorted million rows doesn't sort again.
const SCAN_LIMIT = 1_000_000;
const CACHED_ORDERS = 4;
const orders = new WeakMap<MockRelation, Map<string, number[]>>();

/** Indexes of the rows that pass `filters`, in `sort` order. */
function pick(
  relation: MockRelation,
  filters: Parameters<typeof matches>[0],
  sort: { column: string; direction: 'asc' | 'desc' }[],
): number[] | null {
  const total = relation.rows.count();
  if (filters === null && sort.length === 0) return null;
  if (total > SCAN_LIMIT)
    throw suiteError(
      'UNSUPPORTED',
      `The mock core filters and sorts at most ${SCAN_LIMIT.toLocaleString('en')} rows`,
    );
  // Only generated tables never change; a view's rows come from its (editable) base table.
  const generated = relation.kind === 'table' && relation.rows.stored() === null;
  const cacheKey = JSON.stringify([filters, sort]);
  const cached = generated ? orders.get(relation)?.get(cacheKey) : undefined;
  if (cached) return cached;
  const names = relation.table.columns.map((c) => c.name);
  const at = (column: string): number => {
    const i = names.indexOf(column);
    if (i < 0) throw suiteError('QUERY_ERROR', `column "${column}" does not exist`, { engineCode: '42703' });
    return i;
  };
  const order = sort.map((s) => ({ i: at(s.column), desc: s.direction === 'desc' }));
  const picked: number[] = [];
  const keys = new Map<number, CellValue[]>();
  for (let r = 0; r < total; r++) {
    const row = relation.rows.at(r) ?? [];
    if (!matches(filters, (column) => row[at(column)] ?? null)) continue;
    picked.push(r);
    if (order.length > 0)
      keys.set(
        r,
        order.map(({ i }) => row[i] ?? null),
      );
  }
  if (order.length > 0)
    picked.sort((a, b) => {
      const ka = keys.get(a) ?? [];
      const kb = keys.get(b) ?? [];
      for (const [k, { desc }] of order.entries()) {
        const c = compareCells(ka[k] ?? null, kb[k] ?? null);
        if (c !== 0) return desc ? -c : c;
      }
      return a - b;
    });
  if (generated) {
    const kept = orders.get(relation) ?? new Map<string, number[]>();
    kept.set(cacheKey, picked);
    while (kept.size > CACHED_ORDERS) kept.delete(kept.keys().next().value ?? '');
    orders.set(relation, kept);
  }
  return picked;
}

function failIfScenario(mock: MockState): void {
  if (mock.scenario.queryFailure) throw new SuiteErrorException(mock.scenario.queryFailure);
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
          if (i < 0) throw suiteError('QUERY_ERROR', `column "${c}" does not exist`, { engineCode: '42703' });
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
    const editable: Pick<ResultInfo, 'editable' | 'notEditableReason'> = rowEditsOff(mock, ref.connectionId)
      ? { editable: null, notEditableReason: 'asyncMutations' }
      : relation.kind !== 'table'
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
