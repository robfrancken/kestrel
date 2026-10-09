import type { Classification, SafetyReason, StatementKind } from '@suite/contracts';

import { significant, tokenize } from './tokenize';
import type { SqlDialect, Token } from './types';

// The classifier (spec 02 §2.8, WP 1.4 item 4). It reads tokens, never text, so strings and comments can't fool it,
// and it is conservative: whatever it can't place is `unknown`, which the safety gate treats as a write. It never
// returns `read` for a statement that can modify data; the README lists every data-modifying form it knows.

const READ_ONLY_SETTINGS = new Set([
  'DEFAULT_TRANSACTION_READ_ONLY',
  'TRANSACTION_READ_ONLY',
  'TX_READ_ONLY',
  'READ_ONLY',
  'SUPER_READ_ONLY',
  'QUERY_ONLY',
]);
/** Values that turn a boolean setting off. `DEFAULT` counts: every read-only setting defaults to off. */
const OFF_VALUES = new Set(['OFF', 'FALSE', '0', 'NO', 'DEFAULT']);
const TRUE_VALUES = new Set(['TRUE', 'ON', 'YES']);

const TRANSACTION = new Set(['BEGIN', 'COMMIT', 'ROLLBACK', 'SAVEPOINT', 'RELEASE', 'END', 'ABORT', 'XA']);
const DDL = new Set(['CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'RENAME', 'GRANT', 'REVOKE']);
const MAINTENANCE = new Set([
  'VACUUM',
  'ANALYZE',
  'ANALYSE',
  'REINDEX',
  'CLUSTER',
  'REFRESH',
  'LOCK',
  'UNLOCK',
  'OPTIMIZE',
  'REPAIR',
]);
const QUERIES = new Set(['SELECT', 'VALUES', 'TABLE', 'WITH']);
const READS = new Set(['VALUES', 'TABLE', 'SHOW', 'DESCRIBE', 'DESC']);
/** Words that start the statement an EXPLAIN describes. */
const EXPLAINABLE = new Set([
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'MERGE',
  'REPLACE',
  'WITH',
  'VALUES',
  'TABLE',
  'CREATE',
  'EXECUTE',
  'DECLARE',
]);
/** Where an UPDATE's or DELETE's WHERE condition ends. */
const AFTER_WHERE = new Set(['RETURNING', 'ORDER', 'LIMIT']);

/** Built-in functions with side effects: a SELECT that calls one is `unknown` (spec: "unknown is safer than wrong"). */
const SIDE_EFFECTS: Partial<Record<SqlDialect, Set<string>>> = {
  postgres: new Set([
    'NEXTVAL',
    'SETVAL',
    'PG_TERMINATE_BACKEND',
    'PG_CANCEL_BACKEND',
    'PG_RELOAD_CONF',
    'PG_ROTATE_LOGFILE',
    'PG_PROMOTE',
    'PG_SWITCH_WAL',
    'LO_IMPORT',
    'LO_EXPORT',
    'LO_UNLINK',
    'LO_CREATE',
    'LO_FROM_BYTEA',
    'LO_PUT',
    'DBLINK_EXEC',
    'DBLINK',
  ]),
  sqlite: new Set(['LOAD_EXTENSION', 'WRITEFILE', 'EDIT']),
};

/** SQLite pragmas that only report something (an argument names the object to report on). */
const PRAGMA_QUERIES = new Set([
  'TABLE_INFO',
  'TABLE_XINFO',
  'TABLE_LIST',
  'INDEX_LIST',
  'INDEX_INFO',
  'INDEX_XINFO',
  'FOREIGN_KEY_LIST',
  'FOREIGN_KEY_CHECK',
  'INTEGRITY_CHECK',
  'QUICK_CHECK',
  'DATABASE_LIST',
  'COLLATION_LIST',
  'FUNCTION_LIST',
  'MODULE_LIST',
  'PRAGMA_LIST',
  'COMPILE_OPTIONS',
  'PAGE_COUNT',
  'FREELIST_COUNT',
  'DATA_VERSION',
  'STATS',
]);
/** SQLite pragmas that run work on the database. */
const PRAGMA_WRITES = new Set(['OPTIMIZE', 'INCREMENTAL_VACUUM', 'WAL_CHECKPOINT']);
/** SQLite pragmas whose value is stored in the database file: setting one is a write. */
const PRAGMA_PERSISTENT = new Set([
  'USER_VERSION',
  'APPLICATION_ID',
  'SCHEMA_VERSION',
  'JOURNAL_MODE',
  'AUTO_VACUUM',
  'PAGE_SIZE',
  'WRITABLE_SCHEMA',
]);
/** SQLite pragmas that are connection settings: reading one is a read, setting one is session state. */
const PRAGMA_SETTINGS = new Set([
  'FOREIGN_KEYS',
  'QUERY_ONLY',
  'CACHE_SIZE',
  'BUSY_TIMEOUT',
  'SYNCHRONOUS',
  'TEMP_STORE',
  'LOCKING_MODE',
  'RECURSIVE_TRIGGERS',
  'CASE_SENSITIVE_LIKE',
  'CELL_SIZE_CHECK',
  'DEFER_FOREIGN_KEYS',
  'IGNORE_CHECK_CONSTRAINTS',
  'LEGACY_ALTER_TABLE',
  'REVERSE_UNORDERED_SELECTS',
  'SECURE_DELETE',
  'TRUSTED_SCHEMA',
  'WAL_AUTOCHECKPOINT',
  'AUTOMATIC_INDEX',
  'THREADS',
  'MMAP_SIZE',
  'ANALYSIS_LIMIT',
  'HARD_HEAP_LIMIT',
  'SOFT_HEAP_LIMIT',
  'ENCODING',
  'MAX_PAGE_COUNT',
  'SHRINK_MEMORY',
]);

/** Contract order of the reasons, so results are stable. */
const REASON_ORDER: SafetyReason[] = [
  'missingWhere',
  'drop',
  'truncate',
  'alterDrop',
  'deleteAll',
  'disablesReadOnly',
  'unknownStatement',
];

/** A significant token: its upper-cased text for words, its text otherwise, and its paren depth in the statement. */
interface Tok {
  word: string;
  type: Token['type'];
  depth: number;
}

interface Analysis {
  kind: StatementKind;
  reasons: SafetyReason[];
  rows: boolean;
}

const result = (kind: StatementKind, reasons: SafetyReason[] = [], rows = false): Analysis => ({
  kind,
  reasons,
  rows,
});
const unknown = (rows = false): Analysis => result('unknown', ['unknownStatement'], rows);

const isWord = (tok: Tok | undefined): boolean => tok?.type === 'keyword' || tok?.type === 'identifier';
/** The word (or symbol) at `i`, or '' past the end. */
const at = (list: Tok[], i: number): string => list[i]?.word ?? '';

/** The upper-case value of a token, without quotes for strings (`'off'` → `OFF`). */
const valueOf = (tok: Tok | undefined): string =>
  tok?.type === 'string' ? tok.word.slice(1, -1).toUpperCase() : (tok?.word ?? '');

function toks(statement: string, dialect: SqlDialect): Tok[] {
  const out: Tok[] = [];
  let depth = 0;
  for (const token of significant(tokenize(statement, dialect))) {
    // The markers of a MySQL executable comment (`/*!50003`, `*/`); their content is code and stays.
    if (token.type === 'other' && (token.text.startsWith('/*') || token.text === '*/')) continue;
    if (token.text === ')') depth = Math.max(0, depth - 1);
    const word =
      token.type === 'keyword' || token.type === 'identifier' ? token.text.toUpperCase() : token.text;
    out.push({ word, type: token.type, depth });
    if (token.text === '(') depth++;
  }
  return out;
}

/** Re-bases the depths of a slice of tokens so its own top level is depth 0. */
const rebase = (slice: Tok[]): Tok[] => {
  const base = slice[0]?.depth;
  return base ? slice.map((tok) => ({ ...tok, depth: tok.depth - base })) : slice;
};

/** Index of the `)` that closes the `(` at `open`, or -1. */
function closing(list: Tok[], open: number): number {
  const depth = list[open]?.depth;
  return list.findIndex((tok, i) => i > open && tok.word === ')' && tok.depth === depth);
}

/** Index of the first top-level word `word`, or -1. */
const top = (list: Tok[], word: string, from = 0): number =>
  list.findIndex((tok, i) => i >= from && tok.depth === 0 && tok.word === word && isWord(tok));

/** True when the statement turns off read-only mode (spec 02 §2.8). */
function disablesReadOnly(list: Tok[]): boolean {
  return list.some(({ word }, i) => {
    const next = at(list, i + 1);
    if (word === 'READ' && next === 'WRITE') return true;
    if (word === 'RESET' && (next === 'ALL' || READ_ONLY_SETTINGS.has(next))) return true;
    const setting = word.replace(/^@@/, '').replace(/^(SESSION|GLOBAL|LOCAL|PERSIST)\./, '');
    return (
      READ_ONLY_SETTINGS.has(setting) &&
      (next === '=' || next === 'TO') &&
      OFF_VALUES.has(valueOf(list[i + 2]))
    );
  });
}

/** True when a WHERE condition is trivially true: `TRUE`, `1`, `1 = 1`, `'x' = 'x'`, or an OR with such a branch. */
function triviallyTrue(condition: Tok[]): boolean {
  const split = (list: Tok[], word: string): Tok[][] => {
    const parts: Tok[][] = [[]];
    for (const tok of list) {
      if (tok.depth === 0 && tok.word === word) parts.push([]);
      else parts[parts.length - 1]?.push(tok);
    }
    return parts;
  };
  const atom = (list: Tok[]): boolean => {
    const [first, second, third] = list;
    if (first?.word === '(' && closing(list, 0) === list.length - 1)
      return triviallyTrue(rebase(list.slice(1, -1)));
    if (list.length === 1)
      return TRUE_VALUES.has(valueOf(first)) || (first?.type === 'number' && Number(first.word) !== 0);
    return (
      list.length === 3 &&
      second?.word === '=' &&
      (first?.type === 'number' || first?.type === 'string') &&
      first.type === third?.type &&
      first.word === third.word
    );
  };
  return split(condition, 'OR').some((branch) => split(branch, 'AND').every(atom));
}

/** The reasons an UPDATE or DELETE has for being destructive: no WHERE of its own, or a trivially true one. */
function whereReasons(list: Tok[], deleting: boolean): SafetyReason[] {
  const where = top(list, 'WHERE');
  let missing = where === -1;
  if (!missing) {
    const end = list.findIndex((tok, i) => i > where && tok.depth === 0 && AFTER_WHERE.has(tok.word));
    missing = triviallyTrue(list.slice(where + 1, end === -1 ? list.length : end));
  }
  if (!missing) return [];
  return deleting ? ['missingWhere', 'deleteAll'] : ['missingWhere'];
}

/** Combines the parts of a statement (a WITH's CTEs and its main statement): the riskiest kind, every reason. */
function combine(parts: Analysis[], rows: boolean): Analysis {
  const kinds = parts.map((part) => part.kind);
  const kind: StatementKind = kinds.includes('unknown')
    ? 'unknown'
    : kinds.includes('ddl')
      ? 'ddl'
      : kinds.includes('write')
        ? 'write'
        : kinds.includes('session')
          ? 'session'
          : 'read';
  const reasons = new Set(parts.flatMap((part) => part.reasons));
  return result(
    kind,
    REASON_ORDER.filter((reason) => reasons.has(reason)),
    rows,
  );
}

function select(list: Tok[], dialect: SqlDialect): Analysis {
  const into = top(list, 'INTO');
  if (into !== -1) {
    const target = at(list, into + 1);
    if (dialect === 'mysql' || dialect === 'mariadb') {
      if (target === 'OUTFILE' || target === 'DUMPFILE') return result('write');
      return target.startsWith('@') ? result('session') : unknown();
    }
    // Postgres (and standard SQL): SELECT … INTO creates a table.
    return dialect === 'sqlite' ? unknown() : result('ddl');
  }
  const sideEffects = SIDE_EFFECTS[dialect];
  for (const [i, tok] of list.entries()) {
    if (!isWord(tok) || at(list, i + 1) !== '(') continue;
    if (sideEffects?.has(tok.word)) return unknown();
    if (dialect === 'postgres' && tok.word === 'SET_CONFIG') {
      const setting = valueOf(list[i + 2]);
      const off = READ_ONLY_SETTINGS.has(setting) && OFF_VALUES.has(valueOf(list[i + 4]));
      return result('session', off ? ['disablesReadOnly'] : [], true);
    }
  }
  return result('read', [], true);
}

function explain(list: Tok[], dialect: SqlDialect): Analysis {
  let analyze = false;
  let i = 1;
  if (list[1]?.word === '(') {
    const close = closing(list, 1);
    const options = list.slice(2, close === -1 ? list.length : close);
    const at = options.findIndex((tok) => tok.word === 'ANALYZE' || tok.word === 'ANALYSE');
    analyze = at !== -1 && !OFF_VALUES.has(valueOf(options[at + 1]));
    i = close === -1 ? list.length : close + 1;
  }
  while (i < list.length && !EXPLAINABLE.has(at(list, i))) {
    if (at(list, i) === 'ANALYZE' || at(list, i) === 'ANALYSE') analyze = true;
    i++;
  }
  if (i >= list.length) {
    // MySQL's `EXPLAIN t` describes a table.
    return (dialect === 'mysql' || dialect === 'mariadb') && list.length > 1
      ? result('read', [], true)
      : unknown();
  }
  const inner = analyzeList(rebase(list.slice(i)), dialect);
  // SQLite's EXPLAIN never runs the statement; ANALYZE runs it in Postgres and MySQL.
  if (!analyze || dialect === 'sqlite' || inner.kind === 'read') return result('read', [], true);
  return { ...inner, rows: true };
}

function withQuery(list: Tok[], dialect: SqlDialect): Analysis {
  const parts: Analysis[] = [];
  let i = list[1]?.word === 'RECURSIVE' ? 2 : 1;
  for (;;) {
    if (!isWord(list[i])) return unknown();
    i++;
    if (list[i]?.word === '(') i = closing(list, i) + 1; // column list
    if (list[i]?.word !== 'AS') return unknown();
    i++;
    if (list[i]?.word === 'NOT') i++;
    if (list[i]?.word === 'MATERIALIZED') i++;
    if (list[i]?.word !== '(') return unknown();
    const close = closing(list, i);
    if (close === -1) return unknown();
    parts.push(analyzeList(rebase(list.slice(i + 1, close)), dialect));
    i = close + 1;
    if (list[i]?.word !== ',') break;
    i++;
  }
  if (i >= list.length) return unknown();
  const main = analyzeList(rebase(list.slice(i)), dialect);
  return combine([...parts, main], main.rows);
}

function pragma(list: Tok[]): Analysis {
  const index = at(list, 2) === '.' ? 3 : 1; // schema-qualified: PRAGMA main.table_info(t)
  const name = at(list, index);
  const operator = at(list, index + 1);
  const value = operator === '=' || operator === '(' ? list[index + 2] : undefined;
  if (PRAGMA_QUERIES.has(name)) return result('read', [], true);
  if (PRAGMA_WRITES.has(name)) return result('write');
  if (PRAGMA_PERSISTENT.has(name)) return value ? result('write') : result('read', [], true);
  if (!PRAGMA_SETTINGS.has(name)) return unknown();
  if (!value) return result('read', [], true);
  return result(
    'session',
    name === 'QUERY_ONLY' && OFF_VALUES.has(valueOf(value)) ? ['disablesReadOnly'] : [],
  );
}

function analyzeList(list: Tok[], dialect: SqlDialect): Analysis {
  let first = list[0];
  // `(SELECT 1) UNION (SELECT 2)`: a query in parentheses.
  if (first?.word === '(') {
    const inner = list.find((tok) => tok.word !== '(');
    if (!inner || !QUERIES.has(inner.word)) return unknown();
    first = inner;
  }
  if (!first || !isWord(first)) return unknown();
  const word = first.word;
  const returning = top(list, 'RETURNING') !== -1;
  const mysql = dialect === 'mysql' || dialect === 'mariadb';

  if (word === 'SELECT') return select(list, dialect);
  if (READS.has(word)) return result('read', [], true);
  if (word === 'EXPLAIN') return explain(list, dialect);
  if (word === 'WITH') return withQuery(list, dialect);
  if (word === 'PRAGMA') return dialect === 'sqlite' ? pragma(list) : unknown();
  if (word === 'SET') {
    if (mysql && list[1]?.word === 'PASSWORD') return result('ddl');
    return result('session', disablesReadOnly(list) ? ['disablesReadOnly'] : []);
  }
  if (word === 'RESET') return result('session', disablesReadOnly(list) ? ['disablesReadOnly'] : []);
  if (word === 'USE' || (word === 'DETACH' && dialect === 'sqlite')) return result('session');
  if (
    TRANSACTION.has(word) ||
    (word === 'START' && list[1]?.word === 'TRANSACTION') ||
    (word === 'PREPARE' && list[1]?.word === 'TRANSACTION')
  ) {
    return result('transaction', disablesReadOnly(list) ? ['disablesReadOnly'] : []);
  }
  if (DDL.has(word) || (word === 'COMMENT' && list[1]?.word === 'ON')) {
    const reasons: SafetyReason[] = [];
    if (word === 'DROP') reasons.push('drop');
    if (word === 'TRUNCATE' || (word === 'ALTER' && top(list, 'TRUNCATE') !== -1)) reasons.push('truncate');
    if (word === 'ALTER' && top(list, 'DROP') !== -1) reasons.push('alterDrop');
    if (word === 'ALTER' && disablesReadOnly(list)) reasons.push('disablesReadOnly');
    return result('ddl', reasons);
  }
  if (word === 'UPDATE') return result('write', whereReasons(list, false), returning);
  if (word === 'DELETE') return result('write', whereReasons(list, true), returning);
  if (word === 'INSERT' || word === 'MERGE' || word === 'REPLACE') return result('write', [], returning);
  if (word === 'COPY' && dialect === 'postgres') {
    const to = top(list, 'TO');
    // COPY … TO STDOUT only reads; COPY … FROM loads rows; COPY … TO a file or program writes on the server.
    if (top(list, 'FROM') === -1 && to !== -1 && list[to + 1]?.word === 'STDOUT')
      return result('read', [], true);
    return result('write');
  }
  if (word === 'LOAD' && (list[1]?.word === 'DATA' || list[1]?.word === 'XML')) return result('write');
  if (MAINTENANCE.has(word)) return result('write');
  return unknown();
}

export function classify(statement: string, dialect: SqlDialect): Classification {
  const list = toks(statement, dialect);
  const analysis = analyzeList(list, dialect);
  return {
    kind: analysis.kind,
    destructive: analysis.reasons.some((reason) => reason !== 'unknownStatement'),
    reasons: analysis.reasons,
    returnsRows: analysis.rows,
  };
}
