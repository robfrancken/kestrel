import type {
  CellValue,
  DeploySmokeCheck,
  DeploySmokeSqlExpect,
  SmokeCheckReason,
  SmokeCheckResult,
  SmokeCheckStatus,
  SmokeCodeCheckResult,
  SmokeRunState,
  SmokeSqlCheckResult,
} from '@suite/contracts';
import { classify, countStatements, tokenize, type SqlDialect } from '@suite/sql-tools';

import type { SmokeCodeOutcome } from '#core/smoke';

// Deploy Phase 4 plan §3.1.2 and review focus 1 (DEPLOY-38): what a smoke check may run and what its result keeps.
// A SQL check runs only when it is one read, with no lock (FOR UPDATE, FOR SHARE, LOCK IN SHARE MODE) and no INTO,
// which classify reads as a read; it is refused before anything is sent, and the read-only session is the second line.
// Results keep no text (approval of the plan, PR 2; review of #394): a count, a number or a boolean, whether the
// expectation matched, an error's code, a code value's type, and an exception's class.

/** The words after FOR that lock rows, and MySQL's LOCK IN SHARE MODE. */
const LOCKS = new Set(['UPDATE', 'SHARE', 'NO', 'KEY']);

/** Whether `sql` is anything but one read without a lock or an INTO: refused before it reaches the database. */
export function sqlRefusal(sql: string, dialect: SqlDialect): boolean {
  // The statements classify finds: a T-SQL batch holds several without semicolons (WP 5.3).
  if (countStatements(sql, dialect) !== 1) return true;
  if (classify(sql, dialect).kind !== 'read') return true;
  const words = tokenize(sql, dialect)
    .filter((token) => token.type === 'keyword' || token.type === 'identifier')
    .map((token) => token.text.toUpperCase());
  return words.some(
    (word, index) =>
      word === 'INTO' ||
      (word === 'FOR' && LOCKS.has(words[index + 1] ?? '')) ||
      (word === 'LOCK' && words[index + 1] === 'IN'),
  );
}

const NUMERIC = /^-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?$/;

/** A number the drivers may send as text, when it is one exactly enough; else null. */
function numberOf(text: string): number | null {
  if (!NUMERIC.test(text.trim())) return null;
  const value = Number(text);
  if (!Number.isFinite(value)) return null;
  return /^-?\d+$/.test(text.trim()) && !Number.isSafeInteger(value) ? null : value;
}

/**
 * A cell as a result keeps it: a number, a boolean, or a tagged bigint or decimal, else null. Never text, even text that
 * reads as a number (review of #404): a card number in a text column is still a card number.
 */
export function cellValue(cell: CellValue | undefined): number | boolean | null {
  if (typeof cell === 'number') return Number.isFinite(cell) ? cell : null;
  if (typeof cell === 'boolean') return cell;
  if (cell !== null && cell !== undefined && typeof cell === 'object' && '$t' in cell)
    return cell.$t === 'bigint' || cell.$t === 'decimal' ? numberOf(cell.v) : null;
  return null;
}

/** A cell as a number to compare with, text that reads as one included; never kept. */
const comparable = (cell: CellValue | undefined): number | boolean | null =>
  typeof cell === 'string' ? numberOf(cell) : cellValue(cell);

/** The first cell as text, only to compare with the user's own expected text. */
const cellText = (cell: CellValue | undefined): string | null =>
  typeof cell === 'string'
    ? cell
    : typeof cell === 'number' || typeof cell === 'boolean'
      ? String(cell)
      : cell !== null && cell !== undefined && 'v' in cell && typeof cell.v === 'string'
        ? cell.v
        : null;

/** Whether the rows read meet the check's expectation. */
export function sqlMatched(expect: DeploySmokeSqlExpect, rows: readonly CellValue[][]): boolean {
  if (expect === 'rows') return rows.length > 0;
  if (expect === 'noRows') return rows.length === 0;
  const first = rows[0]?.[0];
  if (rows.length === 0 || first === undefined) return false;
  const { op, value } = expect;
  if (op === 'gt' || op === 'lt') {
    const got = comparable(first);
    if (typeof got !== 'number' || typeof value !== 'number') return false;
    return op === 'gt' ? got > value : got < value;
  }
  const same = typeof value === 'string' ? cellText(first) === value : comparable(first) === value;
  return op === 'eq' ? same : !same;
}

type Unread = [status: Exclude<SmokeCheckStatus, 'passed'>, reason: SmokeCheckReason, ms: number | null];

/** A check's result with nothing read: one that errored before it ran, or never started. */
export function blankResult(
  check: Extract<DeploySmokeCheck, { kind: 'sql' }>,
  ...unread: Unread
): SmokeSqlCheckResult;
export function blankResult(check: DeploySmokeCheck, ...unread: Unread): SmokeCheckResult;
export function blankResult(check: DeploySmokeCheck, ...[status, reason, ms]: Unread): SmokeCheckResult {
  const base = { id: check.id, name: check.name, status, ms, reason };
  return check.kind === 'sql'
    ? { ...base, kind: 'sql', rows: null, value: null, matched: null, errorCode: null }
    : { ...base, kind: 'code', valueType: null, value: null, exception: null };
}

/** A code check's result from what the runner saw. */
export function codeCheckResult(
  check: Extract<DeploySmokeCheck, { kind: 'code' }>,
  outcome: SmokeCodeOutcome,
  ms: number | null,
): SmokeCodeCheckResult {
  const base = { id: check.id, name: check.name, kind: 'code' as const, ms };
  switch (outcome.kind) {
    case 'value': {
      const passed = check.expect === 'noException' || outcome.truthy;
      return {
        ...base,
        status: passed ? 'passed' : 'failed',
        reason: passed ? null : 'failed',
        valueType: outcome.valueType,
        value: outcome.value,
        exception: null,
      };
    }
    case 'exception':
      return {
        ...base,
        status: 'failed',
        reason: 'failed',
        valueType: null,
        value: null,
        exception: outcome.exception,
      };
    case 'error':
      return {
        ...base,
        status: 'error',
        reason: outcome.reason,
        valueType: null,
        value: null,
        exception: outcome.exception,
      };
  }
}

/** A finished run's state: failed when a check failed, error when one errored, else passed. */
export function runState(results: readonly SmokeCheckResult[]): Exclude<SmokeRunState, 'running'> {
  if (results.some((result) => result.status === 'failed')) return 'failed';
  if (results.some((result) => result.status === 'error')) return 'error';
  return 'passed';
}
