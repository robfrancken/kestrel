import type { CellValue, ParameterStyle, QueryParams, StatementSummary } from '@suite/contracts';
import { findParameters, parametersKey, substituteParameters, usedParameters } from '@suite/sql-tools';

import { literal, sqlDialect, type MockEngine } from '../fixtures/engines';

// query.run `params` in the mock (WP 5.13): found and refused as the core does (sql-tools' findParameters and
// usedParameters, with the query.parameterStyles setting). The mock's toy engine can't bind, so each statement runs
// with its values inlined; the statements the gate, the events, the console log and history see keep their
// placeholders, and the confirmation token covers the values as the core's does.

export interface InlinedParams {
  /** The values the statements use, by key. */
  used: QueryParams;
  /** The values' canonical text, for the confirmation token; '' when nothing is used. */
  key: string;
  /** Each statement's text with its values inlined, by statement index, for running only. */
  statements: string[];
  /** Whether each statement holds parameters, by statement index. */
  bound: boolean[];
}

/** Throws INVALID_INPUT `missingParameter` or `unbindableValue` (with `data.key`) before anything runs. */
export function inlineParams(
  sql: string,
  statements: StatementSummary[],
  engine: MockEngine,
  params: QueryParams,
  styles: readonly ParameterStyle[],
): InlinedParams {
  const found = findParameters(sql, sqlDialect(engine), styles);
  const used = usedParameters(found, params);
  const bound: boolean[] = [];
  const inlined = statements.map((statement) => {
    let count = 0;
    const done = substituteParameters(
      { start: statement.start, end: statement.end, text: statement.sql },
      found,
      (parameter) => {
        count++;
        return literal(engine, used[parameter.key] as CellValue);
      },
    );
    bound.push(count > 0);
    return done.sql;
  });
  return { used, key: parametersKey(used), statements: inlined, bound };
}
