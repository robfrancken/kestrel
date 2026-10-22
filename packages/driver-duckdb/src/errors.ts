import { suiteError, SuiteErrorException, type SuiteErrorCode } from '@suite/contracts';

// DuckDB's errors as SuiteErrors (WP 5.4 plan §2.7). With `errors_as_json` (lockdown.ts) a message is JSON, sometimes
// after a "Parser Error: " prefix: its `exception_type`, `exception_message` and `position` decide the code.

interface Parsed {
  type: string;
  message: string;
  position: number | null;
}

function parse(raw: string): Parsed {
  const json = raw.indexOf('{');
  if (json !== -1) {
    try {
      const data = JSON.parse(raw.slice(json)) as Record<string, unknown>;
      if (typeof data['exception_type'] === 'string') {
        const position = Number(data['position']);
        return {
          type: data['exception_type'],
          message: typeof data['exception_message'] === 'string' ? data['exception_message'] : raw,
          position: Number.isInteger(position) && position >= 0 ? position : null,
        };
      }
    } catch {
      // Not JSON after all: read the plain form below.
    }
  }
  const plain = /^([A-Za-z][A-Za-z ]*?) Error: ([\s\S]*)$/.exec(raw);
  return plain
    ? { type: plain[1] ?? '', message: plain[2] ?? raw, position: null }
    : { type: '', message: raw, position: null };
}

/** An offset in `sql` as the editor's 1-based line and column. */
function positionIn(sql: string, offset: number): { offset: number; line: number; column: number } {
  const before = sql.slice(0, offset);
  const line = before.split('\n').length;
  return { offset, line, column: offset - before.lastIndexOf('\n') };
}

const QUERY_HINTS: Record<string, string> = {
  Dependency:
    "DuckDB can't change a table that has an index or that other tables reference. Drop the index first.",
  Permission: 'This connection reads only its own file. Open the other file as its own connection.',
  'Out of Memory': 'Try a smaller query, or raise memory_limit.',
};

/**
 * A SuiteError for an error DuckDB raised. `sql` gives a syntax error its line and column. `cause` says why an
 * interrupted statement stopped: a cancel (the default) or the statement timeout. A SuiteError passes through.
 */
export function duckdbError(
  error: unknown,
  sql: string | null,
  cause: 'cancel' | 'timeout' = 'cancel',
): SuiteErrorException {
  if (error instanceof SuiteErrorException) return error;
  const { type, message, position } = parse(error instanceof Error ? error.message : String(error));
  const at =
    position !== null && sql !== null && position <= sql.length
      ? { position: positionIn(sql, position) }
      : {};
  const make = (code: SuiteErrorCode, hint?: string) =>
    suiteError(code, message, { ...at, ...(hint ? { hint } : {}) });
  if (type === 'INTERRUPT' || type === 'Interrupt')
    return cause === 'timeout'
      ? suiteError('TIMEOUT', 'The statement ran past its timeout')
      : suiteError('CANCELLED', 'The statement was cancelled');
  if (/attached in read-only mode|read-only mode/i.test(message)) return make('READ_ONLY_VIOLATION');
  if (/Could not set lock/i.test(message))
    return make('QUERY_ERROR', 'The database is locked by another process.');
  if (
    /newer version|storage version|serialization/i.test(message) &&
    (type === 'IO' || type === 'Serialization')
  )
    return make('IO_ERROR', 'This file was written by a newer DuckDB than the one built in.');
  if (type === 'IO') return make('IO_ERROR');
  return make('QUERY_ERROR', QUERY_HINTS[type]);
}
