import { suiteError, type ExplainPlan } from '@suite/contracts';
import { reportStatement, type DriverSession, type IntrospectOptions } from '@suite/driver-api';

import { SqlserverSession } from '../session';
import { normalizeShowplan } from './normalize';

// `DriverDescriptor.explainPlan` for SQL Server (WP 5.3 plan §2.10): the batch's showplans, estimated without running
// it, or actual after running it (the core has gated that as a run and wrapped it in a transaction it rolls back).

export { normalizeShowplan } from './normalize';

export async function explainSqlserver(
  session: DriverSession,
  sql: string,
  opts: { analyze: boolean; signal: AbortSignal } & IntrospectOptions,
): Promise<ExplainPlan> {
  if (!(session instanceof SqlserverSession)) throw suiteError('INVALID_INPUT', 'Not a SQL Server session');
  const documents = await reportStatement(
    opts,
    sql,
    () => session.showplans(sql, opts.analyze, opts.signal),
    (plans) => plans.length,
  );
  return normalizeShowplan(documents, opts.analyze);
}
