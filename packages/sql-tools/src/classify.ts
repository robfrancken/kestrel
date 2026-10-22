import type { Classification, SafetyReason, StatementKind } from '@suite/contracts';

import { rulesFor, type DialectRules } from './dialects';
import { significant, tokenizeWith } from './tokenize';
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
const TRUE_VALUES = new Set(['TRUE', 'ON', 'YES']);

const TRANSACTION = new Set(['COMMIT', 'ROLLBACK', 'SAVEPOINT', 'RELEASE', 'END', 'ABORT', 'XA']);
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
const QUERY_STARTS = new Set(['SELECT', 'VALUES', 'TABLE']);
/** Words that may follow `BEGIN` when it starts a transaction. */
const BEGIN_OPTIONS = new Set([
  'WORK',
  'TRANSACTION',
  'ISOLATION',
  'READ',
  'DEFERRABLE',
  'NOT',
  'DEFERRED',
  'IMMEDIATE',
  'EXCLUSIVE',
]);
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
/** Statements MariaDB's `ANALYZE <statement>` runs (unlike `ANALYZE TABLE`). */
const ANALYZABLE = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'WITH']);
/** Where an UPDATE's or DELETE's WHERE condition ends. */
const AFTER_WHERE = new Set(['RETURNING', 'ORDER', 'LIMIT']);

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

/** Kinds from the riskiest down, for combining the parts of a statement. */
const RISK: StatementKind[] = ['unknown', 'ddl', 'write', 'session', 'transaction'];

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

/** The upper-case value of a token, without quotes for strings (`'off'`, `E'off'`, `$$off$$` → `OFF`). */
const valueOf = (tok: Tok | undefined): string => {
  if (tok?.type !== 'string') return tok?.word ?? '';
  const open = /^(?:[eE]?'|\$[^$]*\$)/.exec(tok.word)?.[0] ?? "'";
  return tok.word.slice(open.length, open.endsWith("'") ? -1 : -open.length).toUpperCase();
};

/**
 * True for a value that turns a boolean setting off. Postgres accepts any unambiguous prefix of `false`, `no` and
 * `off` (`f`, `n`, `of`); `DEFAULT` counts because every read-only setting defaults to off.
 */
const isOff = (value: string): boolean =>
  value === '0' ||
  value === 'DEFAULT' ||
  (value !== '' &&
    ('FALSE'.startsWith(value) || 'NO'.startsWith(value) || (value.length > 1 && 'OFF'.startsWith(value))));

/** A function name: a word, or a quoted identifier without its quotes (`"nextval"`), upper-cased. */
const functionName = (tok: Tok): string =>
  tok.type === 'quotedIdentifier' ? tok.word.slice(1, -1).toUpperCase() : isWord(tok) ? tok.word : '';

function toks(statement: string, rules: DialectRules, executableComments: boolean): Tok[] {
  const out: Tok[] = [];
  let depth = 0;
  for (const token of significant(tokenizeWith(statement, rules.dialect, executableComments))) {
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
    // `=`, `TO`, or MySQL's `:=` (lexed as `:` and `=`).
    const value =
      next === '=' || next === 'TO' ? i + 2 : next === ':' && at(list, i + 2) === '=' ? i + 3 : -1;
    return READ_ONLY_SETTINGS.has(setting) && value !== -1 && isOff(valueOf(list[value]));
  });
}

/** True when a WHERE condition is trivially true: `TRUE`, `1`, `1 = 1`, `id = id`, `NOT FALSE`, or an OR with one. */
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
    if (list.length === 2) return first?.word === 'NOT' && (second?.word === 'FALSE' || second?.word === '0');
    return (
      list.length === 3 && second?.word === '=' && first?.type === third?.type && first?.word === third?.word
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

/** Combines the parts of a statement (CTEs, several statements, two readings): the riskiest kind, every reason. */
function combine(parts: Analysis[], rows: boolean): Analysis {
  const kinds = parts.map((part) => part.kind);
  const kind = RISK.find((candidate) => kinds.includes(candidate)) ?? 'read';
  const reasons = new Set(parts.flatMap((part) => part.reasons));
  return result(
    kind,
    REASON_ORDER.filter((reason) => reasons.has(reason)),
    rows,
  );
}

/** SELECT, VALUES and TABLE: reads, unless they write rows somewhere (`INTO`) or call a function with side effects. */
function query(list: Tok[], rules: DialectRules): Analysis {
  // INTO at any depth: `(SELECT … INTO t)` is still a SELECT INTO, and no subquery may contain one.
  const into = rules.selectInto === 'none' ? -1 : list.findIndex((tok) => isWord(tok) && tok.word === 'INTO');
  if (into !== -1) {
    const target = at(list, into + 1);
    if (rules.selectInto === 'mysqlTargets') {
      if (target === 'OUTFILE' || target === 'DUMPFILE') return result('write');
      return target.startsWith('@') ? result('session') : unknown();
    }
    // Postgres (and standard SQL): SELECT … INTO creates a table.
    return rules.selectInto === 'createsTable' ? result('ddl') : unknown();
  }
  let configured: Analysis | null = null;
  for (const [i, tok] of list.entries()) {
    const name = functionName(tok);
    if (!name || at(list, i + 1) !== '(') continue;
    if (rules.sideEffectFunctions.has(name)) return unknown();
    if (rules.setConfig && name === 'SET_CONFIG') {
      const off = READ_ONLY_SETTINGS.has(valueOf(list[i + 2])) && isOff(valueOf(list[i + 4]));
      if (!configured || off) configured = result('session', off ? ['disablesReadOnly'] : [], true);
    }
  }
  return configured ?? result('read', [], true);
}

function explain(list: Tok[], rules: DialectRules): Analysis {
  if (rules.strictExplain) {
    const { analyze, statement } = explained(list);
    if (statement.length === 0) return unknown();
    const inner = analyzeList(statement, rules);
    return analyze && inner.kind !== 'read' ? { ...inner, rows: true } : result('read', [], true);
  }
  let analyze = false;
  let i = 1;
  if (list[1]?.word === '(') {
    const close = closing(list, 1);
    const options = list.slice(2, close === -1 ? list.length : close);
    const at = options.findIndex((tok) => tok.word === 'ANALYZE' || tok.word === 'ANALYSE');
    analyze = at !== -1 && !isOff(valueOf(options[at + 1]));
    i = close === -1 ? list.length : close + 1;
  }
  while (i < list.length && !EXPLAINABLE.has(at(list, i))) {
    if (at(list, i) === 'ANALYZE' || at(list, i) === 'ANALYSE') analyze = true;
    i++;
  }
  if (i >= list.length) {
    // MySQL's `EXPLAIN t` (and `DESC t`) describes a table.
    return rules.mysqlExplain && list.length > 1 ? result('read', [], true) : unknown();
  }
  const inner = analyzeList(rebase(list.slice(i)), rules);
  // SQLite's EXPLAIN never runs the statement; ANALYZE runs it in Postgres and MySQL.
  if (!analyze || !rules.explainAnalyzeRuns || inner.kind === 'read') return result('read', [], true);
  return { ...inner, rows: true };
}

/**
 * A strict `EXPLAIN [ANALYZE] [(options)] <statement>` (DuckDB's): whether it analyzes, which any ANALYZE option does
 * whatever its value, and the statement it explains, rebased; empty when there is none.
 */
function explained(list: Tok[]): { analyze: boolean; statement: Tok[] } {
  let analyze = false;
  let i = 1;
  for (;;) {
    const word = at(list, i);
    if (word === 'ANALYZE' || word === 'ANALYSE') {
      analyze = true;
      i++;
    } else if (word === '(') {
      const close = closing(list, i);
      if (close === -1) return { analyze, statement: [] };
      if (list.slice(i + 1, close).some((tok) => tok.word === 'ANALYZE' || tok.word === 'ANALYSE'))
        analyze = true;
      i = close + 1;
    } else {
      return { analyze, statement: rebase(list.slice(i)) };
    }
  }
}

function withQuery(list: Tok[], rules: DialectRules): Analysis {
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
    parts.push(analyzeList(rebase(list.slice(i + 1, close)), rules));
    i = close + 1;
    if (list[i]?.word !== ',') break;
    i++;
  }
  if (i >= list.length) return unknown();
  const main = analyzeList(rebase(list.slice(i)), rules);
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
  return result('session', name === 'QUERY_ONLY' && isOff(valueOf(value)) ? ['disablesReadOnly'] : []);
}

/** `BEGIN …`: a transaction, unless it is a compound statement (MariaDB's `BEGIN NOT ATOMIC …`) or anything else. */
function begin(list: Tok[], rules: DialectRules): Analysis {
  const next = at(list, 1);
  if (next === 'NOT' && at(list, 2) === 'ATOMIC') {
    return combine([unknown(), analyzeList(rebase(list.slice(3)), rules)], false);
  }
  if (next !== '' && !BEGIN_OPTIONS.has(next)) return unknown();
  return result('transaction', disablesReadOnly(list) ? ['disablesReadOnly'] : []);
}

/** The words that may stand between `CREATE OR REPLACE` and `TABLE`. */
const TABLE_MODIFIERS = new Set(['TEMP', 'TEMPORARY', 'LOCAL', 'GLOBAL', 'UNLOGGED']);

/** `CREATE OR REPLACE [LOCAL] [TEMP | TEMPORARY | UNLOGGED] TABLE`: it replaces an existing table's rows. */
const replacesTable = (list: Tok[]): boolean => {
  if (at(list, 0) !== 'CREATE' || at(list, 1) !== 'OR' || at(list, 2) !== 'REPLACE') return false;
  let i = 3;
  while (TABLE_MODIFIERS.has(at(list, i))) i++;
  return at(list, i) === 'TABLE';
};

function analyzeList(list: Tok[], rules: DialectRules): Analysis {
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

  if (QUERY_STARTS.has(word) || rules.extraQueryStarts.has(word)) return query(list, rules);
  if (word === 'EXPLAIN') return explain(list, rules);
  if (word === 'DESC' || word === 'DESCRIBE') {
    // MySQL's DESCRIBE is a synonym of EXPLAIN when a statement (or ANALYZE) follows.
    const next = at(list, 1);
    return rules.mysqlExplain && (next === 'ANALYZE' || EXPLAINABLE.has(next))
      ? explain(list, rules)
      : result('read', [], true);
  }
  if (word === 'SHOW') return result('read', [], true);
  if (word === 'WITH') return withQuery(list, rules);
  if (word === 'PRAGMA') return rules.pragmas ? pragma(list) : unknown();
  if (word === 'SET') {
    if (rules.setPassword && list[1]?.word === 'PASSWORD') return result('ddl');
    return result('session', disablesReadOnly(list) ? ['disablesReadOnly'] : []);
  }
  if (word === 'RESET') return result('session', disablesReadOnly(list) ? ['disablesReadOnly'] : []);
  if (word === 'USE' || (word === 'DETACH' && rules.attach)) return result('session');
  if (word === 'BEGIN') return begin(list, rules);
  if (
    TRANSACTION.has(word) ||
    (word === 'START' && list[1]?.word === 'TRANSACTION') ||
    (word === 'PREPARE' && list[1]?.word === 'TRANSACTION')
  ) {
    return result('transaction', disablesReadOnly(list) ? ['disablesReadOnly'] : []);
  }
  if (DDL.has(word) || (word === 'COMMENT' && list[1]?.word === 'ON')) {
    const reasons: SafetyReason[] = [];
    if (word === 'DROP' || (rules.replaceTableDrops && replacesTable(list))) reasons.push('drop');
    if (word === 'TRUNCATE' || (word === 'ALTER' && top(list, 'TRUNCATE') !== -1)) reasons.push('truncate');
    if (word === 'ALTER' && top(list, 'DROP') !== -1) reasons.push('alterDrop');
    if (word === 'ALTER' && disablesReadOnly(list)) reasons.push('disablesReadOnly');
    return result('ddl', reasons);
  }
  if (word === 'UPDATE') return result('write', whereReasons(list, false), returning);
  if (word === 'DELETE') return result('write', whereReasons(list, true), returning);
  if (word === 'INSERT' || word === 'MERGE' || word === 'REPLACE') return result('write', [], returning);
  if (word === 'COPY' && rules.copy) {
    const to = top(list, 'TO');
    // COPY … TO STDOUT only reads; COPY … FROM loads rows; COPY … TO a file or program writes on the server.
    if (top(list, 'FROM') === -1 && to !== -1 && list[to + 1]?.word === 'STDOUT')
      return result('read', [], true);
    return result('write');
  }
  if (word === 'LOAD' && (list[1]?.word === 'DATA' || list[1]?.word === 'XML')) return result('write');
  // MariaDB's `ANALYZE <statement>` runs the statement, like EXPLAIN ANALYZE.
  if (word === 'ANALYZE' && rules.mysqlExplain && ANALYZABLE.has(at(list, 1))) {
    const inner = analyzeList(rebase(list.slice(1)), rules);
    return inner.kind === 'read' ? result('read', [], true) : { ...inner, rows: true };
  }
  if (MAINTENANCE.has(word)) return result('write');
  return unknown();
}

/** The statements of a token list, split at its top-level semicolons; empty ones are dropped. */
function statementsOf(list: Tok[]): Tok[][] {
  const statements: Tok[][] = [[]];
  for (const tok of list) {
    if (tok.depth === 0 && tok.word === ';' && tok.type === 'punctuation') statements.push([]);
    else statements[statements.length - 1]?.push(tok);
  }
  return statements.filter((statement) => statement.length > 0);
}

/** Classifies a token list that may hold several statements (a MySQL script under `DELIMITER`): the riskiest wins. */
function analyzeStatements(list: Tok[], rules: DialectRules): Analysis {
  const parts = statementsOf(list).map((part) => analyzeList(part, rules));
  if (parts.length < 2) return parts[0] ?? unknown();
  return combine(
    parts,
    parts.some((part) => part.rows),
  );
}

/**
 * Whether SQL (one statement or several) opens or writes a file it names, or installs or loads an extension. The
 * safety gate refuses these at every level (ROB-124), so user SQL reaches no file but the connection's own.
 * - SQLite: `ATTACH` opens or creates a file, `VACUUM INTO` writes one, whatever expression gives the name. `DETACH`,
 *   plain `VACUUM` and `EXPLAIN ATTACH` (SQLite only compiles it) open none.
 * - A dialect's `fileStatements` (DuckDB's ATTACH, COPY, EXPORT and IMPORT DATABASE, INSTALL and LOAD, and the
 *   pragma forms of IMPORT and COPY FROM DATABASE, WP 5.4), also behind EXPLAIN, since DuckDB's EXPLAIN ANALYZE runs
 *   it, and behind `PREPARE name AS`.
 * Always false for the other dialects.
 */
export function opensFiles(sql: string, dialect: SqlDialect): boolean {
  // Keywords have no escapes, so text without any of their first words holds none of these statements: a SQL file's
  // multi-megabyte INSERTs skip the lexer.
  const rules = rulesFor(dialect);
  const words = firstWords(rules);
  if (!words || !words.test(sql)) return false;
  return statementsOf(toks(sql, rules, false)).some(
    (statement) =>
      (rules.attach && sqliteOpensFile(statement)) ||
      rules.fileStatements.some((leading) => startsWith(statementBody(statement), leading)),
  );
}

/** SQLite's ATTACH and VACUUM INTO. Its EXPLAIN only compiles a statement, so `EXPLAIN ATTACH` opens nothing. */
const sqliteOpensFile = ([first, ...rest]: Tok[]): boolean =>
  isWord(first) && (first?.word === 'ATTACH' || (first?.word === 'VACUUM' && top(rest, 'INTO') !== -1));

/** The statement behind any `EXPLAIN [ANALYZE] [(options)]` and `PREPARE name [(types)] AS` prefixes. */
function statementBody(statement: Tok[]): Tok[] {
  let body = statement;
  for (;;) {
    if (at(body, 0) === 'EXPLAIN') body = explained(body).statement;
    else if (at(body, 0) === 'PREPARE') {
      const as = top(body, 'AS');
      if (as === -1) return [];
      body = rebase(body.slice(as + 1));
    } else return body;
  }
}

/** Whether a statement's first words are `leading`, each a bare word at its top level. */
const startsWith = (statement: Tok[], leading: readonly string[]): boolean =>
  leading.every(
    (word, i) => isWord(statement[i]) && statement[i]?.depth === 0 && statement[i]?.word === word,
  );

/** Per dialect, a case-insensitive test for the first words `opensFiles` looks for; null when there are none. */
const FIRST_WORDS = new WeakMap<DialectRules, RegExp | null>();

function firstWords(rules: DialectRules): RegExp | null {
  if (!FIRST_WORDS.has(rules)) {
    const words = [
      ...(rules.attach ? ['ATTACH', 'VACUUM'] : []),
      ...rules.fileStatements.map(([first]) => first ?? ''),
    ].filter((word) => word !== '');
    FIRST_WORDS.set(rules, words.length === 0 ? null : new RegExp([...new Set(words)].join('|'), 'i'));
  }
  return FIRST_WORDS.get(rules) ?? null;
}

export function classify(statement: string, dialect: SqlDialect): Classification {
  const rules = rulesFor(dialect);
  let analysis = analyzeStatements(toks(statement, rules, true), rules);
  // A MySQL server older than an executable comment's version reads it as a comment: classify that reading too and
  // keep the riskier one.
  if (rules.executableComments && /\/\*M?!/.test(statement)) {
    const asComments = toks(statement, rules, false);
    if (asComments.length > 0) {
      const other = analyzeStatements(asComments, rules);
      analysis = combine([analysis, other], analysis.rows || other.rows);
    }
  }
  return {
    kind: analysis.kind,
    destructive: analysis.reasons.some((reason) => reason !== 'unknownStatement'),
    reasons: analysis.reasons,
    returnsRows: analysis.rows,
  };
}
