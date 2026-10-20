import {
  SECRET_NAME_PATTERN,
  suiteError,
  type CellValue,
  type QueryParams,
  type StatementSummary,
} from '@suite/contracts';
import { tokenize } from '@suite/sql-tools';

import { literal, sqlDialect, type MockEngine } from '../fixtures/engines';

// query.run `params` (WP 4.1 for WP 5.13): the mock inlines each value as a literal where the lexer reads a parameter,
// keyed as the contract says: `:name`, `@name` and `$name` by name, `$3` and `?3` by number, and each bare `?` by its
// 1-based position across the text. The core binds where the driver can; the mock always inlines and says so
// (`paramsInlined`).

/** The key a parameter token stands for; `ordinal` is the bare `?`'s position. */
function keyOf(text: string, ordinal: number): string {
  if (text === '?') return String(ordinal);
  return text.slice(1);
}

/**
 * Each statement's text with its parameters replaced by their values, for running only: the statements the gate,
 * the events, the console log and history see keep their placeholders. A bare `?` counts across the whole text.
 * INVALID_INPUT `missingParameter` when one has no value.
 */
export function inlineParams(
  statements: StatementSummary[],
  engine: MockEngine,
  params: QueryParams,
): string[] {
  let ordinal = 0;
  return statements.map((statement) =>
    tokenize(statement.sql, sqlDialect(engine))
      .map((token) => {
        if (token.type !== 'parameter') return token.text;
        if (token.text === '?') ordinal++;
        const key = keyOf(token.text, ordinal);
        if (!Object.hasOwn(params, key))
          throw suiteError('INVALID_INPUT', `No value for the parameter ${token.text}`, {
            data: { reason: 'missingParameter', key },
          });
        return literal(engine, params[key] as CellValue);
      })
      .join(''),
  );
}

/** The values history keeps: a key that looks like a secret keeps no value. */
export function historyParams(params: QueryParams): QueryParams {
  return Object.fromEntries(
    Object.entries(params).map(([key, value]) => [key, SECRET_NAME_PATTERN.test(key) ? '[redacted]' : value]),
  );
}
