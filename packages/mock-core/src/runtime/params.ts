import type { CellValue, ParameterStyle, QueryParams, StatementSummary } from '@suite/contracts';
import { parametersFor, parametersKey, substituteParameters } from '@suite/sql-tools';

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
  /** The values each statement uses, by statement index: what its history entry keeps. */
  usedBy: QueryParams[];
}

/**
 * Throws INVALID_INPUT `missingParameter`, `unbindableValue` or `unreportedPlaceholder` (sql-tools' parametersFor)
 * before anything runs.
 */
export function inlineParams(
  sql: string,
  statements: StatementSummary[],
  engine: MockEngine,
  params: QueryParams,
  styles: readonly ParameterStyle[],
): InlinedParams {
  const { found, used } = parametersFor(sql, sqlDialect(engine), styles, params);
  const usedBy: QueryParams[] = [];
  const inlined = statements.map((statement) => {
    const mine: QueryParams = {};
    const done = substituteParameters(
      { start: statement.start, end: statement.end, text: statement.sql },
      found,
      (parameter) => {
        const value = used[parameter.key] as CellValue;
        mine[parameter.key] = value;
        // A space first, as the core's literal() fallback: `-1` after `5 -` must not read as a comment.
        return ` ${literal(engine, value)}`;
      },
    );
    usedBy.push(mine);
    return done.sql;
  });
  return { used, key: parametersKey(used, styles), statements: inlined, usedBy };
}
