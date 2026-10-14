import type { ObjectRef, ResultInfo, CellValue } from '@suite/contracts';

import type { OriginPort, ResultStore, SafetyGate } from '#core/services';
import type { RuntimeConnectionManager } from '../connection-manager';
import type { SchemaService } from '../schema/service';
import { count, type CountParams } from './count';
import { keyColumns } from './key';
import { page, pageSql, type PageParams, type SqlParams } from './page';

// table.* (spec 01 §4.4, 02 §5.12): browsing on the `browse` session, with the connection's Dialect.

export interface TableDeps {
  connections: RuntimeConnectionManager;
  results: ResultStore;
  safety: SafetyGate;
  schema: SchemaService;
}

export interface TableService {
  page(
    params: PageParams,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<{ result: ResultInfo; sql: string; rows: CellValue[][] }>;
  sql(params: SqlParams): Promise<string>;
  count(params: CountParams, signal?: AbortSignal): Promise<{ count: number; exact: boolean }>;
  key(ref: ObjectRef): Promise<{ keyColumns: string[] | null; reason: 'noKey' | null }>;
}

export function createTableService(deps: TableDeps): TableService {
  return {
    page: (params, origin, signal) => page(deps, params, origin, signal),
    sql: (params) => Promise.resolve().then(() => pageSql(deps, params)),
    count: (params, signal) => count(deps, params, signal),
    async key(ref) {
      if (ref.kind !== 'table' && ref.kind !== 'partition') return { keyColumns: null, reason: 'noKey' };
      const key = keyColumns(await deps.schema.table(ref), ref.kind);
      return key ? { keyColumns: key, reason: null } : { keyColumns: null, reason: 'noKey' };
    },
  };
}
