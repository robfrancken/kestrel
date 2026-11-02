import type { CellValue, CORE_METHODS, ParsedParamsOf } from '@suite/contracts';
import { suiteError } from '@suite/contracts';

import type { TableDeps } from './index';
import { browseSession, checkAppReads, collect, summaries } from './statements';

export type CountParams = ParsedParamsOf<typeof CORE_METHODS, 'table.count'>;

function asCount(value: CellValue | undefined): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Number(value);
  if (value && typeof value === 'object' && 'v' in value && typeof value.v === 'string')
    return Number(value.v);
  throw suiteError('INTERNAL', 'The count query returned no number');
}

/**
 * table.count (spec 01 §4.4): `estimate` reads the catalog statistics through the introspector (falling back to an
 * exact count when the engine has none); `exact` runs the dialect's COUNT on `browse`, cancelled with the request.
 */
export async function count(
  deps: TableDeps,
  params: CountParams,
  signal?: AbortSignal,
): Promise<{ count: number; exact: boolean }> {
  const { connections, safety } = deps;
  const { ref, filters } = params;
  if (params.mode === 'estimate') {
    const database = ref.database ?? connections.ready(ref.connectionId).defaultDatabase();
    const meta = await connections.session(ref.connectionId, 'meta', { database });
    const label = `Row estimate of ${ref.schema ? `${ref.schema}.` : ''}${ref.name}`;
    const estimate = await meta.introspect(label, (i) => i.estimateCount({ ...ref, connectionId: '' }));
    if (estimate !== null) return { count: estimate, exact: false };
  }
  const session = await browseSession(connections, ref);
  // Written for the session it runs on, as it reads literals (ROB-96).
  const dialect = session.dialect();
  const sql = await dialect.count({ ref, filters });
  await checkAppReads(safety, ref.connectionId, 'browse', summaries([sql], dialect.sqlToolsDialect));
  const { collected, options } = collect(signal);
  await session.execute(sql, { ...options, origin: 'app' });
  return { count: asCount(collected.rows[0]?.[0]), exact: true };
}
