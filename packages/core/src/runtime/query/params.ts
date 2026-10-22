import { createHash } from 'node:crypto';

import {
  SECRET_NAME_PATTERN,
  suiteError,
  type CellValue,
  type ParameterStyle,
  type QueryParams,
  type StatementSummary,
} from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';
import {
  classify,
  findParameters,
  parametersKey,
  splitStatements,
  substituteParameters,
  usedParameters,
  type FoundParameter,
  type SqlDialect,
} from '@suite/sql-tools';

// query.run's params (WP 5.13, plan §2.5): the parameters are found once over the submitted text, and each statement
// is rewritten to the driver's own placeholders ($1… or ?) with its values passed beside it, so a value never enters
// the SQL. Only a driver without Dialect.parameterStyle gets literals (Dialect.literal()), and the run says so.

/** One statement, ready for the driver. */
export interface BoundStatement {
  sql: string;
  /** In the driver's placeholder order; undefined when the statement has none, or they were inlined. */
  values: CellValue[] | undefined;
  /** The values were written into `sql` as literals: the driver can't bind. */
  inlined: boolean;
  /** An offset in `sql` → the offset in the statement as the user wrote it. */
  originalOffset: (offset: number) => number;
}

export interface ParameterPlan {
  /** The values the statements use, by key. */
  used: QueryParams;
  /** SHA-256 hex over the used values, for the confirmation token; '' when nothing is used. */
  digest: string;
  /** The statement rewritten for this session's dialect. */
  bind(statement: StatementSummary, dialect: Pick<Dialect, 'parameterStyle' | 'literal'>): BoundStatement;
}

/**
 * Finds the parameters of `sql` in `styles` (query.parameterStyles) and takes their values from `params`. Throws
 * INVALID_INPUT `missingParameter` or `unbindableValue` (sql-tools' usedParameters) before anything runs.
 */
export function planParameters(input: {
  sql: string;
  sqlDialect: SqlDialect;
  styles: readonly ParameterStyle[];
  params: QueryParams;
}): ParameterPlan {
  const found = findParameters(input.sql, input.sqlDialect, input.styles);
  const used = usedParameters(found, input.params);
  const key = parametersKey(used);
  const value = (parameter: FoundParameter): CellValue => used[parameter.key] as CellValue;
  return {
    used,
    digest: key === '' ? '' : createHash('sha256').update(key).digest('hex'),
    bind(statement, dialect) {
      const range = { start: statement.start, end: statement.end, text: statement.sql };
      const values: CellValue[] = [];
      let replace: (parameter: FoundParameter) => string;
      switch (dialect.parameterStyle) {
        case 'dollarNumber': {
          // A key used twice binds once: `$n` is its position among the statement's distinct keys.
          const numbers = new Map<string, number>();
          replace = (parameter) => {
            let n = numbers.get(parameter.key);
            if (n === undefined) {
              values.push(value(parameter));
              n = values.length;
              numbers.set(parameter.key, n);
            }
            return `$${n}`;
          };
          break;
        }
        case 'questionMark':
          replace = (parameter) => {
            values.push(value(parameter));
            return '?';
          };
          break;
        case undefined:
          replace = (parameter) => dialect.literal(value(parameter));
          break;
      }
      let replaced = 0;
      const done = substituteParameters(range, found, (parameter) => {
        replaced++;
        return replace(parameter);
      });
      const inlined = dialect.parameterStyle === undefined && replaced > 0;
      if (inlined) checkInlined(done.sql, statement, input.sqlDialect);
      return {
        sql: done.sql,
        values: values.length > 0 ? values : undefined,
        inlined,
        originalOffset: done.originalOffset,
      };
    },
  };
}

/**
 * A second check on the literal() fallback: the inlined statement must still be one statement of the same kind as
 * the one the gate judged. A literal never changes that, so a failure is a dialect bug.
 */
function checkInlined(sql: string, statement: StatementSummary, sqlDialect: SqlDialect): void {
  const split = splitStatements(sql, sqlDialect);
  const after = split.length === 1 ? classify(sql, sqlDialect) : null;
  if (
    after === null ||
    after.kind !== statement.classification.kind ||
    after.destructive !== statement.classification.destructive
  )
    throw suiteError('INTERNAL', 'Writing the parameters into the statement changed what it does', {
      data: { reason: 'inlineChangedStatement' },
    });
}

/** A value's text, where it has one. */
const textOf = (value: CellValue): string | null => {
  if (typeof value === 'string') return value;
  if (value !== null && typeof value === 'object' && 'v' in value && typeof value.v === 'string')
    return value.v;
  return null;
};

/**
 * `message` with the values of secret-looking keys (SECRET_NAME_PATTERN, 4 characters or more) replaced by
 * `[redacted]`: a server quotes a bad input value in its error ("invalid input syntax for type uuid: …").
 */
export function redactParamValues(message: string, used: QueryParams): string {
  let redacted = message;
  for (const [key, value] of Object.entries(used)) {
    const text = SECRET_NAME_PATTERN.test(key) ? textOf(value) : null;
    if (text !== null && text.length >= 4) redacted = redacted.replaceAll(text, '[redacted]');
  }
  return redacted;
}
