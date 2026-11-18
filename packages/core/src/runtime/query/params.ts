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
  parametersFor,
  parametersKey,
  splitStatements,
  substituteParameters,
  tokenize,
  type FoundParameter,
  type SqlDialect,
} from '@suite/sql-tools';

import { redactTexts } from '#core/util/redact';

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
  /** SHA-256 hex over the used values and the parameter styles, for the confirmation token; '' when nothing is used. */
  digest: string;
  /** The values one statement uses, by key: what its history entry keeps. */
  usedIn(statement: StatementSummary): QueryParams;
  /** The statement rewritten for this session's dialect. */
  bind(statement: StatementSummary, dialect: Pick<Dialect, 'parameterStyle' | 'literal'>): BoundStatement;
}

/**
 * Finds the parameters of `sql` in `styles` (query.parameterStyles) and takes their values from `params`. Throws
 * INVALID_INPUT `missingParameter`, `unbindableValue` or `unreportedPlaceholder` (sql-tools' parametersFor) before
 * anything runs.
 */
export function planParameters(input: {
  sql: string;
  sqlDialect: SqlDialect;
  styles: readonly ParameterStyle[];
  params: QueryParams;
}): ParameterPlan {
  const { found, used } = parametersFor(input.sql, input.sqlDialect, input.styles, input.params);
  const key = parametersKey(used, input.styles);
  const inside = (statement: StatementSummary): FoundParameter[] =>
    found.filter((parameter) => parameter.start >= statement.start && parameter.end <= statement.end);
  const value = (parameter: FoundParameter): CellValue => used[parameter.key] as CellValue;
  return {
    used,
    digest: key === '' ? '' : createHash('sha256').update(key).digest('hex'),
    usedIn: (statement) =>
      Object.fromEntries(inside(statement).map((parameter) => [parameter.key, value(parameter)])),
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
          // A space first: pasted against the user's text, `-1` after `5 -` reads as a `--` comment (#212 review).
          replace = (parameter) => ` ${dialect.literal(value(parameter))}`;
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
 * the one the gate judged, with no comment the original didn't have (a comment would hide the rest of a line, as
 * `--1` once did: review of #212). A literal never changes these, so a failure is a dialect bug.
 */
function checkInlined(sql: string, statement: StatementSummary, sqlDialect: SqlDialect): void {
  const split = splitStatements(sql, sqlDialect);
  const after = split.length === 1 ? classify(sql, sqlDialect) : null;
  const comments = (text: string): number =>
    tokenize(text, sqlDialect).filter((token) => token.type === 'comment').length;
  if (
    after === null ||
    after.kind !== statement.classification.kind ||
    after.destructive !== statement.classification.destructive ||
    comments(sql) !== comments(statement.sql)
  )
    throw suiteError('INTERNAL', 'Writing the parameters into the statement changed what it does', {
      data: { reason: 'inlineChangedStatement' },
    });
}

/** A value's text, where it has one; a number's as it is written (review of #212). */
const textOf = (value: CellValue): string | null => {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (value !== null && typeof value === 'object' && 'v' in value && typeof value.v === 'string')
    return value.v;
  return null;
};

/**
 * `message` with the values of secret-looking keys (SECRET_NAME_PATTERN, 4 characters or more) replaced by
 * `[redacted]`: a server quotes a bad input value in its error ("invalid input syntax for type uuid: …").
 */
export function redactParamValues(message: string, used: QueryParams): string {
  const secrets = Object.entries(used).flatMap(([key, value]) => {
    const text = SECRET_NAME_PATTERN.test(key) ? textOf(value) : null;
    return text === null ? [] : [text];
  });
  return redactTexts(message, secrets);
}
