import type { Classification, SafetyReason, StatementKind } from '@suite/contracts';

import { rulesFor, type DialectRules, type ImplicitStatements } from './dialects';
import { asciiUpper } from './lexer';
import { splitStatements } from './split';
import { lexWith, significant } from './tokenize';
import type { SqlDialect, Token } from './types';

// The classifier (spec 02 §2.8, WP 1.4 item 4). It reads tokens, never text, so strings and comments can't fool it,
// and it is conservative: whatever it can't place is `unknown`, which the safety gate treats as a write. It never
// returns `read` for a statement that can modify data; the README lists every data-modifying form it knows.
// T-SQL (WP 5.3 §2.12) needs no semicolons: a batch's statements start at the grammar's start words, a reserved word
// that fits no statement starts one of its own, which is unknown, and every statement is classified.
// ClickHouse (WP 5.5 §2.10) writes rows through mutations inside ALTER, reaches outside the server through table
// functions, engines and dictionary sources, and keeps read-only in a `readonly` setting a query's SETTINGS can change.

const READ_ONLY_SETTINGS = new Set([
  'DEFAULT_TRANSACTION_READ_ONLY',
  'TRANSACTION_READ_ONLY',
  'TX_READ_ONLY',
  'READ_ONLY',
  'SUPER_READ_ONLY',
  'QUERY_ONLY',
]);
const TRUE_VALUES = new Set(['TRUE', 'ON', 'YES']);
/** The values of a `readOnlySettings` setting that keep read-only on (ClickHouse's `readonly`: 1 or 2). */
const READ_ONLY_LEVELS = new Set(['1', '2']);
/** The `other` tokens ClickHouse's lexer reads as tokens of its own; with `asciiWords`, any other is a lexer error. */
const OWN_TOKENS = new Set([':', '$', '@']);
/** ALTER actions that write rows (`alterMutations`). */
const MUTATIONS = new Set(['UPDATE', 'DELETE']);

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
/** Where an UPDATE's or DELETE's WHERE condition ends; in T-SQL also at `OPTION (…)`. */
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
  'dataLoss',
  'ambiguousSql',
];

/**
 * A significant token: its upper-cased text for words, its text otherwise, its paren depth in the statement (bracket
 * depth too, with statement sources), and its offsets in the classified text.
 */
interface Tok {
  word: string;
  type: Token['type'];
  depth: number;
  start: number;
  end: number;
}

/** A batch as one lexer reads it: its significant tokens, and where an unclosed last token starts (-1 for none). */
interface Lexed {
  list: Tok[];
  unclosedAt: number;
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

/** The upper-case value of a token, without quotes for strings (`'off'`, `E'off'`, `b'off'`, `$$off$$` → `OFF`). */
const valueOf = (tok: Tok | undefined): string => {
  if (tok?.type !== 'string') return tok?.word ?? '';
  const open = /^(?:[eEbBxX]?'|\$[^$]*\$)/.exec(tok.word)?.[0] ?? "'";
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

/**
 * True for a value that leaves a boolean setting on: `1`, or a prefix of `true` or `yes` Postgres takes (`t`, `ye`), or
 * `on`. A read-only setting set to anything else is turned off, so a value no server reads the same way (`' off'`,
 * `@x`, `of'||'f`) fails closed.
 */
const isOn = (value: string): boolean =>
  value === '1' || value === 'ON' || (value !== '' && ('TRUE'.startsWith(value) || 'YES'.startsWith(value)));

/** A `'…'` literal without a prefix, a backslash or anything but printable ASCII: every server reads it the same way. */
const plainLiteral = (tok: Tok | undefined): boolean =>
  tok?.type === 'string' && /^'(?:[\x20-\x26\x28-\x5b\x5d-\x7e]|'')*'$/.test(tok.word);

/** A search path's value as every server reads it: an ASCII name, a quoted ASCII name, or a plain literal. */
const plainPathValue = (tok: Tok | undefined): boolean =>
  (isWord(tok) && /^[A-Z_][A-Z0-9_$]*$/.test(tok!.word)) ||
  (tok?.type === 'quotedIdentifier' && /^"[\x20-\x7e]*"$/.test(tok.word)) ||
  plainLiteral(tok);

/** A function name: a word, or a quoted identifier without its quotes (`"nextval"`), upper-cased. */
const functionName = (tok: Tok | undefined): string =>
  tok?.type === 'quotedIdentifier' ? asciiUpper(tok.word.slice(1, -1)) : isWord(tok) ? tok!.word : '';

/** The letters CockroachDB lower-cases to ASCII before it looks up key words: `İ`, `ı` and the Kelvin sign. */
const FOLDED = /[\u0130\u0131\u212a]/;

/** An upper-cased word as CockroachDB reads it, with `İ` and `ı` as `I` and the Kelvin sign as `K`. */
const foldAscii = (word: string): string => word.replace(/[\u0130\u0131]/g, 'I').replace(/\u212a/g, 'K');

/** Reads a batch with `lexAs`'s lexer (the dialect's own by default) and `rules`' brackets. */
function read(
  statement: string,
  rules: DialectRules,
  executableComments: boolean,
  lexAs = rules.dialect,
): Lexed {
  const out: Tok[] = [];
  let depth = 0;
  const { tokens, unclosedAt } = lexWith(statement, lexAs, executableComments);
  for (const token of significant(tokens)) {
    // The markers of a MySQL executable comment (`/*!50003`, `*/`); their content is code and stays.
    if (token.type === 'other' && (token.text.startsWith('/*') || token.text === '*/')) continue;
    if (token.text === ')' || (rules.statementSources && token.text === ']')) depth = Math.max(0, depth - 1);
    const word =
      token.type === 'keyword' || token.type === 'identifier' ? asciiUpper(token.text) : token.text;
    out.push({ word, type: token.type, depth, start: token.start, end: token.end });
    if (token.text === '(' || (rules.statementSources && token.text === '[')) depth++;
  }
  return { list: out, unclosedAt };
}

const toks = (statement: string, rules: DialectRules, executableComments: boolean): Tok[] =>
  read(statement, rules, executableComments).list;

/** Re-bases the depths of a slice of tokens so its own top level is depth 0. */
const rebase = (slice: Tok[]): Tok[] => {
  const base = slice[0]?.depth;
  return base ? slice.map((tok) => ({ ...tok, depth: tok.depth - base })) : slice;
};

/**
 * How many statements deep `analyzeList` may go: statement sources, CTE bodies, COPY's statement and EXPLAIN's nest
 * it. A hostile batch nested thousands deep would take quadratic time and memory, so past this the statement is
 * unknown (security review of #438).
 */
const MAX_NESTING = 32;

/** How many `analyzeList` calls are under way: classifying is synchronous, so one counter serves every call. */
let nesting = 0;
/** How many statements `analyzeList` has refused as nested too deep, so a trigger can tell its body was one. */
let tooDeep = 0;

/** Index of the `)` or `]` that closes the `(` or `[` at `open`, or -1. */
function closing(list: Tok[], open: number): number {
  const depth = list[open]?.depth;
  const close = list[open]?.word === '[' ? ']' : ')';
  for (let i = open + 1; i < list.length; i++)
    if (list[i]!.word === close && list[i]!.depth === depth) return i;
  return -1;
}

/**
 * The statement from `first` to `last`, rebased, without the parentheses around all of it: `((DELETE …))` is `DELETE
 * …`. It copies the tokens once, however many layers it peels; past MAX_NESTING layers it gives nothing, which reads as
 * an unknown statement.
 */
function unwrapped(list: Tok[], first: number, last: number): Tok[] {
  for (let layers = 0; list[first]?.word === '(' && closing(list, first) === last; layers++) {
    if (layers === MAX_NESTING) return [];
    first++;
    last--;
  }
  return rebase(list.slice(first, last + 1));
}

/** Tokens that end a value: a `[` after one is a subscript (`a[1]`, `ARRAY[1]`, `"key"[1]`, `(x)[1]`, `$1[1]`). */
const VALUE_ENDS = new Set<Token['type']>([
  'identifier',
  'quotedIdentifier',
  'string',
  'number',
  'parameter',
]);
/** A reserved word (`LATERAL`, `JOIN`) is no value, whatever the lexer calls it; `ARRAY[…]` builds an array. */
const endsValue = (tok: Tok | undefined, rules: DialectRules): boolean =>
  tok !== undefined &&
  (tok.word === ')' ||
    tok.word === ']' ||
    (VALUE_ENDS.has(tok.type) &&
      !(
        tok.type === 'identifier' &&
        tok.word !== 'ARRAY' &&
        rules.reservedWords.has(tok.word.toLowerCase())
      )));

/**
 * Where CockroachDB's statement sources (`FROM [DELETE … RETURNING id]`) open and close: each `[` that doesn't follow a
 * value, nor calls a function by its id (`[FUNCTION n]`). A key word before it counts as no value, so `key[1]` is one:
 * quote the name. `close` is -1 for one left open, which ends the list.
 */
function sourceSpans(list: Tok[], rules: DialectRules): { open: number; close: number }[] {
  const spans: { open: number; close: number }[] = [];
  for (let i = 0; i < list.length; i++) {
    if (list[i]?.word !== '[' || at(list, i + 1) === 'FUNCTION' || endsValue(list[i - 1], rules)) continue;
    const close = closing(list, i);
    spans.push({ open: i, close });
    if (close === -1) break;
    i = close;
  }
  return spans;
}

/**
 * The statements of CockroachDB's statement sources, each classified as the statement it holds, in parentheses or not;
 * whatever else one holds is unknown (`[53 AS t]`), and so is one left open. `[FUNCTION n]` calls a function no name
 * check can see: unknown wherever it is.
 */
function statementSources(list: Tok[], rules: DialectRules): Analysis[] {
  const found = sourceSpans(list, rules).map(({ open, close }) =>
    close === -1 ? unknown() : analyzeList(unwrapped(list, open + 1, close - 1), rules),
  );
  if (list.some((tok, i) => tok.word === '[' && at(list, i + 1) === 'FUNCTION')) found.push(unknown());
  return found;
}

/** The tokens outside CockroachDB's statement sources, whose statements `statementSources` classifies on their own. */
function outsideSources(list: Tok[], rules: DialectRules): Tok[] {
  const spans = rules.statementSources ? sourceSpans(list, rules) : [];
  if (spans.length === 0) return list;
  // One pass, however many sources there are.
  const inside = new Uint8Array(list.length);
  for (const { open, close } of spans) inside.fill(1, open, close === -1 ? list.length : close + 1);
  return list.filter((_, i) => inside[i] === 0);
}

/** Whether a token names a schema whose functions have side effects (`crdb_internal`, `'public, crdb_internal'`). */
const namesSideEffectSchema = (tok: Tok | undefined, rules: DialectRules): boolean => {
  const value = tok?.type === 'string' ? valueOf(tok) : functionName(tok);
  return [...rules.sideEffectSchemas].some((schema) => value.includes(schema));
};

/** A `U&"…"` name (its three tokens adjacent), or `UESCAPE`: their escapes can spell any function's name. */
const unicodeEscaped = (list: Tok[]): boolean =>
  list.some((tok, i) => {
    if (!isWord(tok)) return false;
    if (tok.word === 'UESCAPE') return true;
    const amp = list[i + 1];
    const quoted = list[i + 2];
    return (
      tok.word === 'U' &&
      amp?.word === '&' &&
      amp.start === tok.end &&
      quoted?.start === amp.end &&
      quoted.type === 'quotedIdentifier'
    );
  });

/** Index of the first top-level word `word`, or -1. */
const top = (list: Tok[], word: string, from = 0): number =>
  list.findIndex((tok, i) => i >= from && tok.depth === 0 && tok.word === word && isWord(tok));

/** True when the statement turns off read-only mode (spec 02 §2.8). */
function disablesReadOnly(list: Tok[]): boolean {
  return list.some(({ word }, i) => {
    const next = at(list, i + 1);
    if (word === 'READ' && next === 'WRITE') return true;
    if (word === 'RESET' && (next === 'ALL' || READ_ONLY_SETTINGS.has(next))) return true;
    // A quoted name too (`"default_transaction_read_only"`), and CockroachDB lower-cases a setting's name, İ included.
    const name = list[i]?.type === 'quotedIdentifier' ? functionName(list[i]) : word;
    const setting = foldAscii(name.replace(/^@@/, '').replace(/^(SESSION|GLOBAL|LOCAL|PERSIST)\./, ''));
    // `=`, `TO`, or MySQL's `:=` (lexed as `:` and `=`).
    const value =
      next === '=' || next === 'TO' ? i + 2 : next === ':' && at(list, i + 2) === '=' ? i + 3 : -1;
    return READ_ONLY_SETTINGS.has(setting) && value !== -1 && !isOn(valueOf(list[value]));
  });
}

/**
 * True when a `readOnlySettings` setting is given anything but 1 or 2, in a SET or after a SETTINGS clause at any depth
 * (`SELECT … SETTINGS readonly = 0`). The name alone, or a value an operator continues (`2 - 2`), fails closed.
 */
function readOnlySettingOff(list: Tok[], rules: DialectRules): boolean {
  if (rules.readOnlySettings.size === 0) return false;
  const from =
    at(list, 0) === 'SET' ? 1 : list.findIndex((tok) => isWord(tok) && tok.word === 'SETTINGS') + 1;
  const level = (i: number): boolean => {
    const after = list[i + 3];
    return (
      at(list, i + 1) === '=' &&
      READ_ONLY_LEVELS.has(valueOf(list[i + 2])) &&
      (after === undefined || after.word === ',' || after.word === ')' || isWord(after))
    );
  };
  return (
    from > 0 && list.some((tok, i) => i >= from && rules.readOnlySettings.has(functionName(tok)) && !level(i))
  );
}

/** Words a condition of literals alone may hold beside its literals, operators and parentheses: `NULL IS NULL`. */
const CONSTANT_WORDS = new Set(['TRUE', 'FALSE', 'NULL', 'NOT', 'IS', 'AND', 'OR', 'BETWEEN', 'IN', 'LIKE']);
/** The comparisons `truth` works out between two numbers, as the lexer spells them: `==` and `<=>` are two tokens. */
const COMPARISONS = new Map<string, (a: number, b: number) => boolean>([
  ['=', (a, b) => a === b],
  ['==', (a, b) => a === b],
  ['<=>', (a, b) => a === b],
  ['IS', (a, b) => a === b],
  ['<>', (a, b) => a !== b],
  ['!=', (a, b) => a !== b],
  ['IS NOT', (a, b) => a !== b],
  ['<', (a, b) => a < b],
  ['<=', (a, b) => a <= b],
  ['>', (a, b) => a > b],
  ['>=', (a, b) => a >= b],
]);
/** The comparisons that hold between a value and itself, wherever it isn't null: `id = id`, `id IS id`. */
const REFLEXIVE = new Set(['=', '==', '<=>', 'IS', '<=', '>=']);

/** A token a condition of literals alone may hold: a literal, an operator, a bracket, a comma or a constant word. */
const constant = (tok: Tok): boolean =>
  tok.type === 'number' ||
  tok.type === 'string' ||
  tok.type === 'operator' ||
  tok.word === '(' ||
  tok.word === ')' ||
  tok.word === ',' ||
  (isWord(tok) && CONSTANT_WORDS.has(tok.word));

/** The value at `i`, a number after any signs (`-1`) or one other token: its number (NaN for none) and its end. */
function operand(list: Tok[], i: number): { tok: Tok; value: number; end: number } | null {
  let sign = 1;
  let j = i;
  for (; at(list, j) === '-' || at(list, j) === '+'; j++) if (at(list, j) === '-') sign = -sign;
  const tok = list[j];
  if (tok === undefined || (j > i && tok.type !== 'number')) return null;
  return { tok, value: tok.type === 'number' ? sign * Number(tok.word) : NaN, end: j + 1 };
}

/** The comparison at `i`, by its COMPARISONS name, and where it ends; null for none. */
function comparison(list: Tok[], i: number): { name: string; end: number } | null {
  if (at(list, i) === 'IS')
    return at(list, i + 1) === 'NOT' ? { name: 'IS NOT', end: i + 2 } : { name: 'IS', end: i + 1 };
  if (list[i]?.type !== 'operator') return null;
  const two = list[i + 1]?.type === 'operator' ? at(list, i) + at(list, i + 1) : '';
  if (COMPARISONS.has(two)) return { name: two, end: i + 2 };
  return COMPARISONS.has(at(list, i)) ? { name: at(list, i), end: i + 1 } : null;
}

/** A literal's truth, or that of a comparison between two numbers; null for anything else. */
function compared(list: Tok[]): boolean | null {
  const left = operand(list, 0);
  if (left === null) return null;
  if (left.end === list.length) {
    if (left.tok.type === 'number') return Number.isNaN(left.value) ? null : left.value !== 0;
    return left.tok.word === 'TRUE' ? true : left.tok.word === 'FALSE' ? false : null;
  }
  const op = comparison(list, left.end);
  const right = op === null ? null : operand(list, op.end);
  const compare = op === null ? undefined : COMPARISONS.get(op.name);
  if (right === null || right.end !== list.length || compare === undefined) return null;
  if (Number.isNaN(left.value) || Number.isNaN(right.value)) return null;
  return compare(left.value, right.value);
}

/**
 * What a condition of literals alone is, through its NOTs and parentheses: true, false, or null when the classifier
 * can't tell, as past MAX_NESTING of them.
 */
function truth(condition: Tok[]): boolean | null {
  let list = condition;
  let negated = false;
  for (let layers = 0; ; layers++) {
    if (layers > MAX_NESTING) return null;
    if (at(list, 0) === 'NOT') {
      negated = !negated;
      list = list.slice(1);
    } else if (list[0]?.word === '(' && closing(list, 0) === list.length - 1) list = list.slice(1, -1);
    else break;
  }
  const value = compared(list);
  return value === null ? null : value !== negated;
}

/** `id = id`, `id IS id` and the like: one token compared with itself. */
function reflexive(list: Tok[]): boolean {
  const op = comparison(list, 1);
  const [first, last] = [list[0], list.at(-1)];
  return (
    op !== null &&
    op.end === list.length - 1 &&
    REFLEXIVE.has(op.name) &&
    first?.type === last?.type &&
    first?.word === last?.word
  );
}

/**
 * True when a WHERE condition is trivially true (hunt 8 F7): one of literals alone that isn't plainly false (`TRUE`,
 * `-1`, `2 > 1`, `1 IS 1`, `'a' = 'a'`, `NOT 0`, `NULL IS NULL`), one token compared with itself (`id = id`, `id IS
 * id`), or an OR with one. A condition of literals alone matches every row or none, so only one the classifier can tell
 * is false (`0`, `1 = 0`, `NOT TRUE`) isn't. A condition in more than MAX_NESTING parentheses counts as one, so a
 * hostile one can't take quadratic time.
 */
function triviallyTrue(condition: Tok[], layers = 0): boolean {
  if (layers > MAX_NESTING) return true;
  const split = (list: Tok[], word: string): Tok[][] => {
    const parts: Tok[][] = [[]];
    for (const tok of list) {
      if (tok.depth === 0 && tok.word === word) parts.push([]);
      else parts[parts.length - 1]?.push(tok);
    }
    return parts;
  };
  const atom = (list: Tok[]): boolean => {
    if (list[0]?.word === '(' && closing(list, 0) === list.length - 1)
      return triviallyTrue(rebase(list.slice(1, -1)), layers + 1);
    if (list.length === 1 && TRUE_VALUES.has(valueOf(list[0]))) return true;
    if (list.length > 0 && list.every(constant)) return truth(list) !== false;
    return reflexive(list);
  };
  return split(condition, 'OR').some((branch) => split(branch, 'AND').every(atom));
}

/** The reasons an UPDATE or DELETE has for being destructive: no WHERE of its own, or a trivially true one. */
function whereReasons(list: Tok[], deleting: boolean, rules: DialectRules): SafetyReason[] {
  const where = top(list, 'WHERE');
  let missing = where === -1;
  if (!missing) {
    const option = rules.implicitStatements ? top(list, 'OPTION', where) : -1;
    const end = list.findIndex(
      (tok, i) =>
        i > where &&
        tok.depth === 0 &&
        (AFTER_WHERE.has(tok.word) || rules.whereEnds.has(tok.word) || i === option),
    );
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

/**
 * SELECT, VALUES and TABLE: reads, unless they write rows somewhere (`INTO`) or call a function with side effects. The
 * statements of CockroachDB's statement sources are classified on their own (`FROM [INSERT INTO t … RETURNING id]`).
 */
function query(statement: Tok[], rules: DialectRules): Analysis {
  const list = outsideSources(statement, rules);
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
  // A side effect makes the whole statement unknown too (`analyzeStatements`); here it also returns no rows.
  if (hasSideEffects(list, rules)) return unknown();
  let configured: Analysis | null = null;
  for (const [i, tok] of list.entries()) {
    if (!rules.setConfig || functionName(tok) !== 'SET_CONFIG' || at(list, i + 1) !== '(') continue;
    // Only plain literals say what it sets: a concatenation, parentheses or an escape string may spell the search path
    // or the read-only setting (security review of #438).
    const [name, value] = [list[i + 2], list[i + 4]];
    const off = READ_ONLY_SETTINGS.has(valueOf(name)) && !isOn(valueOf(value));
    if (!plainLiteral(name) || at(list, i + 3) !== ',' || !plainLiteral(value) || at(list, i + 5) !== ',')
      return result('unknown', off ? ['disablesReadOnly', 'unknownStatement'] : ['unknownStatement']);
    // A search path naming crdb_internal would let an unqualified call reach its functions.
    if (namesSideEffectSchema(value, rules)) return unknown();
    if (!configured || off) configured = result('session', off ? ['disablesReadOnly'] : [], true);
  }
  return configured ?? result('read', [], true);
}

/**
 * Whether a statement calls a function with side effects, at any depth (a listed one, or any of a listed schema:
 * `crdb_internal.f()`, quoted or not; a quoted name is upper-cased in ASCII too, which fails closed), names a listed
 * one after `ENGINE =` (a ClickHouse table engine, parentheses or not; MySQL's engines are never listed), calls a
 * function a substitution names, or advances a sequence (`NEXT VALUE FOR`). The statement's comments are gone, so
 * comments around the `.` change nothing. A name CockroachDB folds to ASCII (`crdb_ınternal`) is caught by `classify`'s
 * folded reading.
 */
const hasSideEffects = (list: Tok[], rules: DialectRules): boolean =>
  list.some(
    (tok, i) =>
      ((listedFunction(tok, rules) ||
        (at(list, i - 1) === '.' && rules.sideEffectSchemas.has(functionName(list[i - 2])))) &&
        at(list, i + 1) === '(') ||
      (tok.word === 'ENGINE' && at(list, i + 1) === '=' && listedFunction(list[i + 2], rules)) ||
      // `{f:Identifier}(…)`: a substitution names the function, which the server fills in.
      (rules.substitutions && tok.word === '}' && at(list, i + 1) === '(') ||
      (tok.word === 'NEXT' && at(list, i + 1) === 'VALUE' && at(list, i + 2) === 'FOR'),
  );

/**
 * A listed function's name or one of a listed family (`sideEffectPrefixes`), or, with `identifierEscapes`, a quoted name with a backslash, whose escapes could spell
 * any function (ClickHouse reads `` `ur\l` `` as `url`).
 */
const listedFunction = (tok: Tok | undefined, rules: DialectRules): boolean => {
  const name = functionName(tok);
  return (
    rules.sideEffectFunctions.has(name) ||
    (name !== '' && rules.sideEffectPrefixes.some((prefix) => name.startsWith(prefix))) ||
    (rules.identifierEscapes && tok?.type === 'quotedIdentifier' && tok.word.includes('\\'))
  );
};

/** Whether `words` follow one another as bare words from `i`. */
const wordsAt = (list: Tok[], i: number, words: readonly string[]): boolean =>
  words.every((word, j) => isWord(list[i + j]) && list[i + j]!.word === word);

/**
 * Whether a statement holds what no reading of it can place: one of `outsidePhrases` at any depth (`INTO OUTFILE`), or,
 * with `asciiWords`, a token ClickHouse's lexer reads as an error, a minus or a space where this one doesn't.
 */
const unplaceable = (list: Tok[], rules: DialectRules): boolean =>
  list.some(
    (tok, i) =>
      rules.outsidePhrases.some((words) => wordsAt(list, i, words)) ||
      (rules.asciiWords && tok.type === 'other' && !OWN_TOKENS.has(tok.word)),
  );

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
  // T-SQL's EXPLAIN (the core's plan-only form) takes the rest of its batch.
  const inner = (rules.implicitStatements ? analyzeStatements : analyzeList)(rebase(list.slice(i)), rules);
  // SQLite's EXPLAIN never runs the statement; ANALYZE runs it in Postgres and MySQL.
  if (!analyze || !rules.explainAnalyzeRuns || inner.kind === 'read') return result('read', [], true);
  return { ...inner, rows: true };
}

/**
 * A strict `EXPLAIN [ANALYZE] [VERBOSE] [(options)] <statement>` (DuckDB's, Postgres's and CockroachDB's): whether it
 * analyzes, which any ANALYZE option does whatever its value, and the statement it explains, rebased; empty when there
 * is none. Any other word starts the statement.
 */
function explained(list: Tok[]): { analyze: boolean; statement: Tok[] } {
  let analyze = false;
  let i = 1;
  for (;;) {
    const word = at(list, i);
    if (word === 'ANALYZE' || word === 'ANALYSE') {
      analyze = true;
      i++;
    } else if (word === 'VERBOSE') {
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

/** Words that start a statement other than a query, which no WITH may lead (`withIsQuery`). */
const NOT_QUERIES = new Set([...DDL, 'INSERT', 'UPDATE', 'DELETE', 'MERGE', 'REPLACE']);

/**
 * ClickHouse's `WITH <expression> AS <name>, … SELECT …`: a query. A statement word at its top level (`WITH 1 AS x
 * DELETE …`, a syntax error on the server) fails closed: unknown, with what the statement from that word has (review
 * of #497). `REPLACE (…)` is a column transformer.
 */
function withExpressions(list: Tok[], rules: DialectRules): Analysis {
  const main = list.findIndex(
    ({ word, depth }, i) =>
      depth === 0 &&
      isWord(list[i]) &&
      at(list, i + 1) !== '(' &&
      (NOT_QUERIES.has(word) || rules.unknownStarts.has(word) || rules.extraDdl.has(word)),
  );
  if (main === -1) return query(list, rules);
  return combine([unknown(), analyzeList(rebase(list.slice(main)), rules)], false);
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
  if (PRAGMA_PERSISTENT.has(name)) {
    if (!value) return result('read', [], true);
    // writable_schema lets UPDATE sqlite_master rewrite the schema, which can corrupt the file (hunt 8 D3).
    return result('write', name === 'WRITABLE_SCHEMA' && !isOff(valueOf(value)) ? ['dataLoss'] : []);
  }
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

/**
 * Where the body of a `CREATE TRIGGER` (or T-SQL's `ALTER TRIGGER`) starts, after the table it is on: after `BEGIN`
 * (SQLite, a MySQL block), after T-SQL's `AS` (not `WITH EXECUTE AS`), or MySQL's one statement after `FOR EACH ROW
 * [FOLLOWS | PRECEDES name]`. -1 for any other statement. Postgres's `EXECUTE FUNCTION f()` is read as a body too, and
 * calls a function whose statements are elsewhere.
 */
function triggerBody(list: Tok[]): number {
  if (at(list, 0) !== 'CREATE' && at(list, 0) !== 'ALTER') return -1;
  const trigger = top(list, 'TRIGGER');
  const on = trigger === -1 ? -1 : top(list, 'ON', trigger);
  if (on === -1) return -1;
  for (let i = at(list, on + 2) === '.' ? on + 4 : on + 2; i < list.length; i++) {
    const word = list[i]!.depth === 0 && isWord(list[i]) ? at(list, i) : '';
    const before = at(list, i - 1);
    if (word === 'BEGIN' || (word === 'AS' && before !== 'EXECUTE' && before !== 'EXEC')) return i + 1;
    if ((word === 'ROW' || word === 'STATEMENT') && before === 'EACH') {
      // SQLite's `WHEN …` and a block's BEGIN come before the body: the loop goes on to them.
      const next = at(list, i + 1) === 'FOLLOWS' || at(list, i + 1) === 'PRECEDES' ? i + 3 : i + 1;
      if (at(list, next) !== 'WHEN' && at(list, next) !== 'BEGIN') return next;
      i = next - 1;
    }
  }
  return -1;
}

/** Values every server reads the same way, separated by commas. */
const plainPath = (values: Tok[]): boolean =>
  values.length % 2 === 1 && values.every((tok, i) => (i % 2 === 0 ? plainPathValue(tok) : tok.word === ','));

/** The values of `SET [SESSION | LOCAL] search_path {= | TO} …` or `SET SCHEMA …`, commas included; null for another SET. */
function searchPath(list: Tok[]): Tok[] | null {
  const i = at(list, 1) === 'SESSION' || at(list, 1) === 'LOCAL' ? 2 : 1;
  const name = functionName(list[i]);
  if (name === 'SCHEMA') return list.slice(i + 1);
  if (name !== 'SEARCH_PATH') return null;
  return at(list, i + 1) === '=' || at(list, i + 1) === 'TO' ? list.slice(i + 2) : [];
}

/**
 * One statement; `alone` when it is all its text holds (T-SQL's bare `BEGIN` then starts a transaction). With what it
 * holds that runs too: CockroachDB's statement sources (a plain EXPLAIN runs none: `explain` looks inside the statement
 * it explains), a name spelled with Unicode escapes, and a trigger's body, which runs whenever the trigger fires: the
 * trigger takes the body's reasons, never its kind (hunt 8 D2).
 */
function analyzeList(list: Tok[], rules: DialectRules, alone = false): Analysis {
  if (nesting > MAX_NESTING) {
    tooDeep++;
    return unknown();
  }
  nesting++;
  try {
    const analysis = analyzeOne(list, rules, alone);
    const parts = [analysis];
    if (rules.statementSources && at(list, 0) !== 'EXPLAIN') parts.push(...statementSources(list, rules));
    if (rules.unicodeEscapes && unicodeEscaped(list)) parts.push(unknown());
    const body = triggerBody(list);
    if (body !== -1) {
      const refused = tooDeep;
      const fired = analyzeStatements(rebase(list.slice(body)), rules).reasons;
      const reasons = fired.filter((reason) => reason !== 'unknownStatement');
      // A body nested too deep to read fails closed, as any statement nested that deep does.
      parts.push(tooDeep > refused ? unknown() : result(analysis.kind, reasons));
    }
    return parts.length === 1 ? analysis : combine(parts, analysis.rows);
  } finally {
    nesting--;
  }
}

function analyzeOne(list: Tok[], rules: DialectRules, alone: boolean): Analysis {
  const tsql = rules.implicitStatements ? tsqlStatement(list, rules.implicitStatements, alone) : null;
  if (tsql) return tsql;
  let first = list[0];
  // `(SELECT 1) UNION (SELECT 2)`: a query in parentheses.
  if (first?.word === '(') {
    const inner = list.find((tok) => tok.word !== '(');
    if (!inner || !QUERIES.has(inner.word)) return unknown();
    first = inner;
  }
  if (!first || !isWord(first)) return unknown();
  const word = first.word;
  if (word === 'ALTER' && rules.alterMutations) {
    const actions = unwrapActions(list);
    if (actions === null) return unknown();
    if (actions !== list) return analyzeOne(actions, rules, alone);
  }
  // ClickHouse's SYSTEM, KILL, OPTIMIZE …, and statements that reach the server's disks or files.
  const outside = rules.outsideWords.get(word);
  if (
    rules.unknownStarts.has(word) ||
    list.some((tok) => tok.depth === 0 && isWord(tok) && outside?.has(tok.word))
  )
    return unknown();
  // T-SQL's `OUTPUT …` returns rows unless it goes `INTO` a table.
  const output = rules.implicitStatements ? top(list, 'OUTPUT') : -1;
  const returning = top(list, 'RETURNING') !== -1 || (output !== -1 && top(list, 'INTO', output) === -1);

  if (QUERY_STARTS.has(word) || rules.extraQueryStarts.has(word)) return query(list, rules);
  if (word === 'EXPLAIN') return explain(list, rules);
  if (word === 'DESC' || word === 'DESCRIBE') {
    // MySQL's DESCRIBE is a synonym of EXPLAIN when a statement (or ANALYZE) follows.
    const next = at(list, 1);
    return rules.mysqlExplain && (next === 'ANALYZE' || EXPLAINABLE.has(next))
      ? explain(list, rules)
      : result('read', [], true);
  }
  // CockroachDB's SHOW BACKUP reads external storage.
  if (word === 'SHOW') return rules.externalShows.has(at(list, 1)) ? unknown() : result('read', [], true);
  if (word === 'WITH') return rules.withIsQuery ? withExpressions(list, rules) : withQuery(list, rules);
  if (word === 'PRAGMA') return rules.pragmas ? pragma(list) : unknown();
  if (word === 'SET' || word === 'RESET') {
    const reasons: SafetyReason[] = disablesReadOnly(list) ? ['disablesReadOnly'] : [];
    if (rules.clusterSettings && at(list, 1) === 'CLUSTER' && at(list, 2) === 'SETTING')
      return result('ddl', reasons);
    if (word === 'SET' && rules.setPassword && list[1]?.word === 'PASSWORD') return result('ddl');
    if (word === 'SET' && rules.setDefaultRole && wordsAt(list, 1, ['DEFAULT', 'ROLE'])) return result('ddl');
    // A search path naming crdb_internal would let an unqualified call reach its functions. Only plain values say what
    // the path is: an escape string or adjacent literals may spell any schema (security review of #438).
    const path = word === 'SET' ? searchPath(list) : null;
    if ((path !== null && !plainPath(path)) || list.some((tok) => namesSideEffectSchema(tok, rules)))
      return combine([result('session', reasons), unknown()], false);
    return result('session', reasons);
  }
  if (word === 'USE' || (word === 'DETACH' && rules.attach)) return result('session');
  if (word === 'BEGIN') return begin(list, rules);
  if (
    TRANSACTION.has(word) ||
    (word === 'START' && list[1]?.word === 'TRANSACTION') ||
    (word === 'PREPARE' && list[1]?.word === 'TRANSACTION')
  ) {
    return result('transaction', disablesReadOnly(list) ? ['disablesReadOnly'] : []);
  }
  const extraDdl = rules.extraDdl.get(word);
  if (DDL.has(word) || (word === 'COMMENT' && list[1]?.word === 'ON') || extraDdl) {
    const reasons: SafetyReason[] = [...(extraDdl ?? [])];
    if (word === 'DROP' || (rules.replaceTableDrops && replacesTable(list))) reasons.push('drop');
    if (word === 'TRUNCATE' || (word === 'ALTER' && top(list, 'TRUNCATE') !== -1)) reasons.push('truncate');
    if (word === 'ALTER' && (top(list, 'DROP') !== -1 || removesRows(list, rules))) reasons.push('alterDrop');
    if (word === 'ALTER' && disablesReadOnly(list)) reasons.push('disablesReadOnly');
    const ddl = result('ddl', reasons);
    return word === 'ALTER' && rules.alterMutations ? withMutations(list, ddl, rules) : ddl;
  }
  const replacing: SafetyReason[] = replacesRows(list, rules) ? ['dataLoss'] : [];
  if (word === 'UPDATE')
    return result('write', [...whereReasons(list, false, rules), ...replacing], returning);
  if (word === 'DELETE') return result('write', whereReasons(list, true, rules), returning);
  if (word === 'INSERT' || word === 'MERGE' || word === 'REPLACE' || rules.extraWrites.has(word))
    return result('write', replacing, returning);
  if (word === 'COPY' && rules.copy) {
    const to = top(list, 'TO');
    // COPY (<statement>) TO runs the statement: Postgres and CockroachDB take a data-modifying one with RETURNING.
    const close = list[1]?.word === '(' ? closing(list, 1) : -1;
    const copied = close === -1 ? [] : [analyzeList(rebase(list.slice(2, close)), rules)];
    // COPY … TO STDOUT only reads; COPY … FROM loads rows; COPY … TO a file or program writes on the server.
    if (top(list, 'FROM') === -1 && to !== -1 && list[to + 1]?.word === 'STDOUT')
      return combine([result('read', [], true), ...copied], true);
    return combine([result('write'), ...copied], false);
  }
  if (word === 'LOAD' && (list[1]?.word === 'DATA' || list[1]?.word === 'XML')) return result('write');
  // MariaDB's `ANALYZE <statement>` runs the statement, like EXPLAIN ANALYZE.
  if (word === 'ANALYZE' && rules.mysqlExplain && ANALYZABLE.has(at(list, 1))) {
    const inner = analyzeList(rebase(list.slice(1)), rules);
    return inner.kind === 'read' ? result('read', [], true) : { ...inner, rows: true };
  }
  if (MAINTENANCE.has(word)) return result('write');
  const deletes = rules.dataLossOptions.get(word);
  if (deletes && list.some((tok) => tok.depth === 0 && isWord(tok) && deletes.has(tok.word)))
    return result('unknown', ['unknownStatement', 'dataLoss']);
  return unknown();
}

/**
 * `REPLACE …`, `INSERT OR REPLACE …` or `UPDATE OR REPLACE …` where it deletes the rows a new one conflicts with, and
 * what cascades from them (`replaceDeletes`, hunt 8 F6).
 */
const replacesRows = (list: Tok[], rules: DialectRules): boolean =>
  rules.replaceDeletes && (at(list, 0) === 'REPLACE' || (at(list, 1) === 'OR' && at(list, 2) === 'REPLACE'));

/** Whether an ALTER has an action of `alterDrops` at its top level (`MODIFY TTL`, `REPLACE PARTITION`). */
const removesRows = (list: Tok[], rules: DialectRules): boolean =>
  list.some((tok, i) => tok.depth === 0 && rules.alterDrops.some((words) => wordsAt(list, i, words)));

/**
 * An ALTER with its mutations (`alterMutations`): each top-level `UPDATE` or `DELETE` writes rows, with the reasons its
 * own WHERE gives, which ends at the next action. With any other action, or a statement it can't read, the ALTER's
 * `ddl` stays part of it.
 */
function withMutations(list: Tok[], ddl: Analysis, rules: DialectRules): Analysis {
  const writes = list.flatMap((tok, i) => {
    if (tok.depth !== 0 || !isWord(tok) || !MUTATIONS.has(tok.word) || at(list, i + 1) === '(') return [];
    const action = list.slice(i);
    const where = top(action, 'WHERE');
    const end = action.findIndex((one, j) => j > where && one.depth === 0 && one.word === ',');
    return [
      result('write', whereReasons(end === -1 ? action : action.slice(0, end), tok.word === 'DELETE', rules)),
    ];
  });
  if (writes.length === 0) return ddl;
  return combine(onlyMutations(list) ? writes : [ddl, ...writes], false);
}

/** Where the actions of `ALTER [TEMPORARY] TABLE <name> [ON CLUSTER <name>] <actions>` start, or -1 for another ALTER. */
function firstAction(list: Tok[]): number {
  const table = at(list, 1) === 'TEMPORARY' ? 2 : 1;
  if (at(list, table) !== 'TABLE') return -1;
  const after = (i: number): number => (at(list, i + 1) === '.' ? i + 3 : i + 1);
  const first = after(table + 1);
  return wordsAt(list, first, ['ON', 'CLUSTER']) ? after(first + 2) : first;
}

/**
 * The ALTER without the parentheses around its actions (`ALTER TABLE t (DELETE WHERE 1), (DROP COLUMN c)`), the
 * actions inside them rebased to its top level: one pair at a time, at the first action or after a top-level comma.
 * Null past MAX_NESTING pairs, which reads as unknown, so hostile nesting can't take quadratic time (review of #497).
 */
function unwrapActions(list: Tok[]): Tok[] | null {
  let actions = list;
  for (let pairs = 0; ; pairs++) {
    const first = firstAction(actions);
    const open = actions.findIndex(
      (tok, i) =>
        tok.word === '(' && tok.depth === 0 && (i === first || (i > first && at(actions, i - 1) === ',')),
    );
    const close = open === -1 ? -1 : closing(actions, open);
    if (first === -1 || close === -1) return actions;
    if (pairs === MAX_NESTING) return null;
    const inside = actions.slice(open + 1, close).map((tok) => ({ ...tok, depth: tok.depth - 1 }));
    actions = [...actions.slice(0, open), ...inside, ...actions.slice(close + 1)];
  }
}

/**
 * Whether every action of `ALTER TABLE <name> [ON CLUSTER <name>] <actions>` is a mutation: the first is one, and each
 * top-level comma leads another, or the next `column = value` of an UPDATE.
 */
function onlyMutations(list: Tok[]): boolean {
  const first = firstAction(list);
  return (
    MUTATIONS.has(at(list, first)) &&
    list.every(
      (tok, i) =>
        i < first ||
        tok.depth > 0 ||
        tok.word !== ',' ||
        MUTATIONS.has(at(list, i + 1)) ||
        at(list, i + 2) === '=',
    )
  );
}

/** T-SQL statements that only read or steer control flow: the statements they hold are classified on their own. */
const TSQL_READS = new Set([
  'DECLARE',
  'PRINT',
  'THROW',
  'IF',
  'ELSE',
  'WHILE',
  'RETURN',
  'BREAK',
  'CONTINUE',
  'GOTO',
  'OPEN',
  'CLOSE',
  'DEALLOCATE',
]);
/** T-SQL statements that write: text and image columns, bulk loads and Service Broker. */
const TSQL_WRITES = new Set(['WRITETEXT', 'UPDATETEXT', 'BULK', 'RECEIVE', 'SEND', 'MOVE', 'GET']);
/** T-SQL statements nobody can undo or bound: backups to the server's disks, ending sessions, server settings. */
const TSQL_UNKNOWN = new Set(['BACKUP', 'KILL', 'SHUTDOWN', 'RECONFIGURE', 'CHECKPOINT']);
/** DBCC commands that only report. */
const DBCC_READS = new Set(['SHOW_STATISTICS', 'USEROPTIONS', 'INPUTBUFFER', 'OPENTRAN']);
/** Where a system procedure may be named: unqualified, `sys.`, `master.sys.` or `master..` (joined with dots). */
const SYSTEM_QUALIFIERS = new Set(['', 'SYS', 'MASTER.SYS', 'MASTER.']);
/** What CREATE and ALTER define with a body, which is the rest of the batch and doesn't run. */
const MODULES = new Set(['PROC', 'PROCEDURE', 'FUNCTION', 'TRIGGER', 'VIEW']);
/** The statements a common table expression may lead. */
const CTE_MAINS = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'MERGE']);
/** Start words that continue an ALTER: `ALTER TABLE … ADD`, `DROP`, `ALTER COLUMN`, `ENABLE` and `DISABLE` (SET too). */
const ALTER_CONTINUES = new Set(['ADD', 'DROP', 'ALTER', 'ENABLE', 'DISABLE']);
/** Start words that are an option after a WITH that continues: `WITH EXECUTE AS`, `WITH ROLLBACK IMMEDIATE`, … */
const WITH_OPTION_STARTS = new Set(['EXEC', 'EXECUTE', 'ROLLBACK', 'GRANT']);

/**
 * T-SQL's plan-only EXPLAIN, the core's (WP 5.3 §2.5): the batch's first token, then a statement. Anywhere else EXPLAIN
 * is a name (`EXPLAIN:` is a label), and the statement it starts is unknown (review of WP 5.3 PR 2).
 */
const planOnly = (list: Tok[]): boolean =>
  isWord(list[0]) && at(list, 0) === 'EXPLAIN' && EXPLAINABLE.has(at(list, 1));

/** Whether the statement at `i` takes the rest of its batch: a module's body, or the core's plan-only EXPLAIN. */
function takesRest(list: Tok[], i: number): boolean {
  const word = at(list, i);
  if (word === 'EXPLAIN') return i === 0 && planOnly(list);
  if (word !== 'CREATE' && word !== 'ALTER') return false;
  return MODULES.has(at(list, at(list, i + 1) === 'OR' && at(list, i + 2) === 'ALTER' ? i + 3 : i + 1));
}

/** A T-SQL statement being read: the word whose rules it follows, and what its continuation rules track. */
interface Open {
  /** Its first word; a common table expression's main statement once it starts; EXEC for a procedure by name. */
  kind: string;
  /** `CASE`s at its top level without their `END` yet. */
  cases: number;
  /** An UPDATE, or a MERGE's `THEN UPDATE`, without its SET yet. */
  needsSet: boolean;
  /** An INSERT without its rows yet (SELECT, EXEC, VALUES or DEFAULT VALUES). */
  needsSource: boolean;
  /** A GRANT, DENY or REVOKE still in its list of permissions, before ON, TO or FROM. */
  permissions: boolean;
  /** It has taken an OFFSET, so `ROWS FETCH` continues it. */
  offset: boolean;
}

function opened(first: Tok, next: string, grammar: ImplicitStatements): Open {
  const word = first.word === '(' ? 'SELECT' : isWord(first) ? first.word : '';
  const named = !grammar.starts.has(word) && !grammar.reserved.has(word);
  return {
    kind: named && (word !== '' || first.type === 'quotedIdentifier') ? 'EXEC' : word,
    cases: 0,
    needsSet: word === 'UPDATE' && next !== 'STATISTICS',
    needsSource: word === 'INSERT',
    permissions: word === 'GRANT' || word === 'DENY' || word === 'REVOKE',
    offset: false,
  };
}

/**
 * Whether the WITH at `i`, inside a statement, starts one: a common table expression (`WITH name [(…)] AS (`),
 * XMLNAMESPACES, or a start word that isn't an option. Otherwise it leads table hints or options.
 */
function withStarts(list: Tok[], i: number, grammar: ImplicitStatements): boolean {
  const next = at(list, i + 1);
  if (next === 'XMLNAMESPACES') return true;
  if (grammar.starts.has(next)) return !WITH_OPTION_STARTS.has(next);
  const columns = at(list, i + 2) === '(' ? closing(list, i + 2) : i + 1;
  return columns !== -1 && at(list, columns + 1) === 'AS' && at(list, columns + 2) === '(';
}

/** Whether the start word at `i` continues the statement `current` holds (§2.12); the rules are the plan's list. */
function continues(list: Tok[], i: number, current: Tok[], open: Open, grammar: ImplicitStatements): boolean {
  const word = at(list, i);
  const before = at(list, i - 1);
  if (open.permissions) return true;
  if (before === 'WITH' && current.length > 1 && WITH_OPTION_STARTS.has(word)) return true;
  if (open.kind === 'WITH' && before === ')' && CTE_MAINS.has(word)) return true;
  const cursor = before === 'FOR' && (open.kind === 'DECLARE' || open.kind === 'SET');
  const merge = before === 'THEN' && open.kind === 'MERGE';
  switch (word) {
    case 'SELECT':
      return (
        open.needsSource ||
        cursor ||
        before === 'UNION' ||
        before === 'EXCEPT' ||
        before === 'INTERSECT' ||
        (before === 'ALL' && at(list, i - 2) === 'UNION')
      );
    case 'EXEC':
    case 'EXECUTE':
      return open.needsSource;
    case 'INSERT':
      return merge || open.kind === 'BULK';
    case 'UPDATE':
      return merge || cursor;
    case 'DELETE':
      return merge;
    case 'SET':
      return open.needsSet || open.kind === 'ALTER';
    case 'ELSE':
    case 'END':
      return open.cases > 0;
    case 'WITH':
      return !withStarts(list, i, grammar);
    case 'FETCH':
      return (before === 'ROWS' || before === 'ROW') && open.offset;
    case 'IF':
      return (open.kind === 'DROP' || open.kind === 'ALTER') && at(list, i + 1) === 'EXISTS';
    default:
      return open.kind === 'ALTER' && ALTER_CONTINUES.has(word);
  }
}

/** Follows a word the statement took, for the continuation rules that come after it. */
function track(open: Open, word: string, before: string): void {
  if (word === 'CASE') open.cases++;
  else if (word === 'END') open.cases--;
  else if (word === 'SET') open.needsSet = false;
  else if (
    word === 'SELECT' ||
    word === 'EXEC' ||
    word === 'EXECUTE' ||
    word === 'VALUES' ||
    word === 'DEFAULT'
  )
    open.needsSource = false;
  else if (word === 'ON' || word === 'TO' || word === 'FROM') open.permissions = false;
  else if (word === 'OFFSET') open.offset = true;
  if (open.kind === 'WITH' && before === ')' && CTE_MAINS.has(word)) {
    open.kind = word;
    open.needsSet = word === 'UPDATE';
    open.needsSource = word === 'INSERT';
  } else if (word === 'UPDATE' && before === 'THEN') open.needsSet = true;
}

/**
 * A T-SQL batch's statements (§2.12): a statement ends at a top-level `;`, and one starts at a start word the
 * continuation rules don't keep in the statement before, or at a reserved word that statement doesn't take.
 */
function implicitStatements(list: Tok[], grammar: ImplicitStatements): Tok[][] {
  const statements: Tok[][] = [];
  let current: Tok[] = [];
  // Set at each statement's first token, before any rule reads it.
  let open: Open = {
    kind: '',
    cases: 0,
    needsSet: false,
    needsSource: false,
    permissions: false,
    offset: false,
  };
  for (const [i, tok] of list.entries()) {
    if (tok.depth === 0 && tok.word === ';' && tok.type === 'punctuation') {
      if (current.length > 0) statements.push(current);
      current = [];
      continue;
    }
    const word = tok.depth === 0 && isWord(tok) ? tok.word : '';
    const starts =
      current.length === 0 ||
      (grammar.starts.has(word)
        ? !continues(list, i, current, open, grammar)
        : grammar.reserved.has(word) && !(grammar.clauses.get(open.kind)?.has(word) ?? true));
    if (!starts) {
      current.push(tok);
      if (word !== '') track(open, word, at(list, i - 1));
      continue;
    }
    if (current.length > 0) statements.push(current);
    if (takesRest(list, i)) {
      statements.push(list.slice(i));
      return statements;
    }
    current = [tok];
    open = opened(tok, at(list, i + 1), grammar);
  }
  if (current.length > 0) statements.push(current);
  return statements;
}

/**
 * A T-SQL statement's analysis (§2.12), or null for the statements every dialect shares (SELECT, INSERT, UPDATE,
 * DELETE, MERGE, WITH, CREATE, ALTER, DROP, TRUNCATE, GRANT, REVOKE, SET options, USE, COMMIT, ROLLBACK, EXPLAIN).
 */
function tsqlStatement(list: Tok[], grammar: ImplicitStatements, alone: boolean): Analysis | null {
  const first = isWord(list[0]) ? at(list, 0) : '';
  const second = at(list, 1);
  if (TSQL_READS.has(first)) return result('read');
  if (TSQL_WRITES.has(first)) return result('write');
  if (TSQL_UNKNOWN.has(first)) return unknown();
  switch (first) {
    case 'FETCH':
      return result('read', [], top(list, 'INTO') === -1);
    case 'READTEXT':
      return result('read', [], true);
    case 'RAISERROR':
      return top(list, 'LOG') === -1 ? result('read') : unknown();
    case 'WAITFOR':
      // `WAITFOR (RECEIVE …)` and `WAITFOR (GET CONVERSATION GROUP …)` take messages off a queue.
      if (second === '(') return result('write');
      return second === 'DELAY' || second === 'TIME' ? result('read') : unknown();
    case 'SET':
      // `SET @x = …` sets a variable; any other SET is a session option.
      return second.startsWith('@') ? result('read') : null;
    case 'BEGIN':
      return tsqlBegin(list, alone);
    case 'END':
      if (second === 'CONVERSATION') return result('write');
      return list.length === 1 || second === 'TRY' || second === 'CATCH' ? result('read') : unknown();
    case 'SAVE':
      return result('transaction');
    case 'SETUSER':
    case 'REVERT':
      return result('session');
    case 'ADD':
      return second === 'SIGNATURE' || second === 'COUNTERSIGNATURE' ? result('ddl') : unknown();
    case 'DENY':
    case 'ENABLE':
    case 'DISABLE':
      return result('ddl');
    case 'RESTORE':
      // It replaces a database.
      return result('ddl', ['drop']);
    case 'DBCC':
      return dbcc(list, grammar);
    case 'EXEC':
    case 'EXECUTE':
      return second === 'AS' ? result('session') : procedure(list, 1, grammar);
    case 'INSERT':
      // `INSERT … EXEC p` runs a procedure.
      return top(list, 'EXEC') === -1 && top(list, 'EXECUTE') === -1 ? null : unknown();
    case 'UPDATE':
      return second === 'STATISTICS' ? result('ddl') : null;
    case 'CREATE':
    case 'ALTER':
      return takesRest(list, 0) ? result('ddl') : null;
    case 'EXPLAIN':
      // The plan-only form takes its whole batch, so it is the batch's only statement.
      return alone && planOnly(list) ? null : unknown();
  }
  if (grammar.starts.has(first) || list[0]?.word === '(') return null;
  // `name:` is a label. Anything else runs a procedure by name, or starts with a reserved word that starts nothing.
  return list.length === 2 && second === ':' && first !== '' ? result('read') : procedure(list, 0, grammar);
}

/** `BEGIN …`: a transaction, a Service Broker dialog or timer, a TRY or CATCH block, or a plain block. */
function tsqlBegin(list: Tok[], alone: boolean): Analysis {
  const second = at(list, 1);
  if (second === 'TRAN' || second === 'TRANSACTION' || second === 'DISTRIBUTED') return result('transaction');
  if (second === 'DIALOG' || second === 'CONVERSATION') return result('write');
  // A bare BEGIN opens a block, unless it is its batch's only statement: the core's start of a transaction.
  if (list.length === 1) return result(alone ? 'transaction' : 'read');
  return list.length === 2 && (second === 'TRY' || second === 'CATCH') ? result('read') : unknown();
}

/** `DBCC <command> [(…)] [WITH <options>]`: a read for the commands that only report, unknown for any other. */
function dbcc(list: Tok[], grammar: ImplicitStatements): Analysis {
  const name = at(list, 1);
  const close = at(list, 2) === '(' ? closing(list, 2) : 1;
  if (close === -1) return unknown();
  const args = list.slice(3, close);
  const rest = list.slice(close + 1);
  // Options change how it reports (`WITH NO_INFOMSGS, TABLERESULTS`), never what it does.
  const options =
    rest.length === 0 ||
    (rest[0]?.word === 'WITH' &&
      rest.slice(1).every((tok) => tok.word === ',' || (isWord(tok) && !grammar.reserved.has(tok.word))));
  const reads =
    DBCC_READS.has(name) || (name === 'SQLPERF' && args.length === 1 && at(args, 0) === 'LOGSPACE');
  return reads && options ? result('read', [], true) : unknown();
}

/**
 * `[EXEC] [@rc =] name …`: a system procedure the grammar knows, by its name; any other procedure, and a name that
 * isn't one (dynamic SQL, a variable), is unknown.
 */
function procedure(list: Tok[], from: number, grammar: ImplicitStatements): Analysis {
  let i = at(list, from).startsWith('@') && at(list, from + 1) === '=' ? from + 2 : from;
  const parts = [''];
  for (let tok = list[i]; tok !== undefined; tok = list[++i]) {
    if (tok.word === '.') parts.push('');
    else if (parts.at(-1) === '' && (isWord(tok) || tok.type === 'quotedIdentifier'))
      parts[parts.length - 1] = functionName(tok);
    else break;
  }
  const path = parts.join('.');
  const dot = path.lastIndexOf('.');
  const known = SYSTEM_QUALIFIERS.has(path.slice(0, Math.max(dot, 0)))
    ? grammar.procedures.get(path.slice(dot + 1))
    : undefined;
  if (!known) return unknown();
  const args = list.slice(i);
  const limit = known.maxArguments ?? Infinity;
  const count = args.length === 0 ? 0 : args.filter((tok) => tok.depth === 0 && tok.word === ',').length + 1;
  // A named argument may be any of the procedure's parameters.
  if (count > limit || (limit !== Infinity && args.some((tok) => tok.word === '='))) return unknown();
  return result(known.kind, [], known.kind === 'read');
}

/** The statements of a token list: split at its top-level semicolons, empty ones dropped; T-SQL's as above. */
function statementsOf(list: Tok[], rules: DialectRules): Tok[][] {
  if (rules.implicitStatements) return implicitStatements(list, rules.implicitStatements);
  const statements: Tok[][] = [[]];
  // ClickHouse's `a PARALLEL WITH b` runs both: the WITH after PARALLEL belongs to neither.
  let joins = false;
  for (const [i, tok] of list.entries()) {
    const ends = tok.word === ';' || (rules.splitOnVerticalDelimiter && tok.word === '\\G');
    const parallel = rules.parallelWith && tok.depth === 0 && wordsAt(list, i, ['PARALLEL', 'WITH']);
    if (joins) joins = false;
    else if (parallel || (tok.depth === 0 && ends && tok.type === 'punctuation')) {
      statements.push([]);
      joins = parallel;
    } else statements[statements.length - 1]?.push(tok);
  }
  return statements.filter((statement) => statement.length > 0);
}

/**
 * Classifies a token list that may hold several statements (a MySQL script under `DELIMITER`, a T-SQL batch): the
 * riskiest wins. A statement that calls a function with side effects anywhere, at any depth, or holds what no reading
 * can place, is unknown as well; one that turns ClickHouse's `readonly` off gets `disablesReadOnly`, whatever it is.
 */
function analyzeStatements(list: Tok[], rules: DialectRules): Analysis {
  const statements = statementsOf(list, rules);
  const parts = statements.map((part) => {
    const analysis = analyzeList(part, rules, statements.length === 1);
    const more = [
      ...(hasSideEffects(part, rules) || unplaceable(part, rules) ? [unknown()] : []),
      ...(readOnlySettingOff(part, rules) ? [result(analysis.kind, ['disablesReadOnly'])] : []),
    ];
    return more.length === 0 ? analysis : combine([analysis, ...more], analysis.rows);
  });
  const analysis =
    parts.length < 2
      ? (parts[0] ?? unknown())
      : combine(
          parts,
          parts.some((part) => part.rows),
        );
  return rules.numbersEndAtDigits && gluedWord(list)
    ? combine([analysis, unknown()], analysis.rows)
    : analysis;
}

/**
 * A word right after a number, with nothing between (`0xUPDATE`, `1eEXEC`, `$KILL`). T-SQL reads the word as the start
 * of what follows, which may be a statement, so the batch fails closed (review of WP 5.3 PR 2).
 */
const gluedWord = (list: Tok[]): boolean =>
  list.some((tok, i) => tok.type === 'number' && isWord(list[i + 1]) && list[i + 1]?.start === tok.end);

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
  return statementsOf(toks(sql, rules, false), rules).some(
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
      ...rules.fileStatements.flatMap((leading) => leading.slice(0, 1)),
    ];
    FIRST_WORDS.set(rules, words.length === 0 ? null : new RegExp([...new Set(words)].join('|'), 'i'));
  }
  return FIRST_WORDS.get(rules) ?? null;
}

/**
 * The statements `classify` finds in one piece of a script: the piece, the statements of a T-SQL batch, or those a
 * ClickHouse `PARALLEL WITH` joins.
 */
export function statementsIn(piece: string, dialect: SqlDialect): string[] {
  const rules = rulesFor(dialect);
  if (!rules.implicitStatements && !rules.parallelWith) return [piece];
  // A statement's tokens are in order: its first starts it and its last ends it. statementsOf drops empty ones.
  return statementsOf(toks(piece, rules, true), rules).map((statement) =>
    piece.slice(statement[0]!.start, statement.at(-1)!.end),
  );
}

/**
 * How many statements `sql` holds (WP 5.3 §2.18): the statements `classify` finds in each piece `splitStatements`
 * returns. For a T-SQL script, whose pieces are batches, that counts the statements inside them, with or without
 * semicolons; for every other dialect it is the number of non-empty pieces. Callers that limit statements use it.
 */
export function countStatements(sql: string, dialect: SqlDialect): number {
  return splitStatements(sql, dialect).reduce(
    (count, piece) => count + statementsIn(piece.text, dialect).length,
    0,
  );
}

/**
 * The batch a T-SQL plan-only `EXPLAIN <batch>` explains (WP 5.3 §2.5): the text from the statement after EXPLAIN to
 * the end, or null when `sql` isn't one, and it then runs as written. EXPLAIN must be the batch's first token and a
 * statement must follow it, as `classify` reads it, so the drivers and the gate decide plan-only alike. Always null for
 * a dialect whose pieces aren't batches (no `implicitStatements`).
 */
export function explainedBatch(sql: string, dialect: SqlDialect): string | null {
  const rules = rulesFor(dialect);
  if (!rules.implicitStatements) return null;
  const list = toks(sql, rules, true);
  // planOnly needs a statement after EXPLAIN.
  return planOnly(list) ? sql.slice(list[1]!.start) : null;
}

/** An `E` right before a string with a backslash: `E'a\'` as a word and a string, in a reading without E strings. */
const escapeStringPrefix = (list: Tok[]): boolean =>
  list.some(
    (tok, i) =>
      tok.word === 'E' &&
      isWord(tok) &&
      list[i + 1]?.type === 'string' &&
      list[i + 1]?.start === tok.end &&
      list[i + 1]!.word.includes('\\'),
  );

/** Where a reading's statements start and end, and where its unclosed last token starts. */
const shape = ({ list, unclosedAt }: Lexed, rules: DialectRules): string =>
  [...statementsOf(list, rules).map((part) => `${part[0]?.start}-${part.at(-1)?.end}`), unclosedAt].join(',');

export function classify(statement: string, dialect: SqlDialect): Classification {
  const rules = rulesFor(dialect);
  const lexed = read(statement, rules, true);
  let analysis = analyzeStatements(lexed.list, rules);
  // A MySQL server older than an executable comment's version reads it as a comment: classify that reading too and
  // keep the riskier one.
  if (rules.executableComments && /\/\*M?!/.test(statement)) {
    const asComments = toks(statement, rules, false);
    if (asComments.length > 0) {
      const other = analyzeStatements(asComments, rules);
      analysis = combine([analysis, other], analysis.rows || other.rows);
    }
  }
  // CockroachDB folds İ, ı and the Kelvin sign to ASCII where Postgres keeps them (`JOıN [DELETE …]`, `set_confıg`):
  // classify CockroachDB's reading too, and call the statement unknown either way.
  if (rules.foldsToAscii && lexed.list.some((tok) => isWord(tok) && FOLDED.test(tok.word))) {
    const folded = lexed.list.map((tok) => (isWord(tok) ? { ...tok, word: foldAscii(tok.word) } : tok));
    const other = analyzeStatements(folded, rules);
    analysis = combine([analysis, other, unknown()], analysis.rows || other.rows);
  }
  // Redshift's strings may be read the other way (Q8): classify that reading too, keeping the riskier. Where the two
  // disagree on where a statement ends or what it is, nobody can say what the server runs: unknown and destructive.
  // So is an `E'…'` string with a backslash, which a third reading, with neither escapes nor E strings, ends early.
  if (rules.alsoLexedAs !== null) {
    const lexedOther = read(statement, rules, true, rules.alsoLexedAs);
    const other = analyzeStatements(lexedOther.list, rules);
    const parts = [analysis, other];
    if (
      shape(lexed, rules) !== shape(lexedOther, rules) ||
      other.kind !== analysis.kind ||
      escapeStringPrefix(lexed.list)
    )
      parts.push(result('unknown', ['unknownStatement', 'ambiguousSql']));
    analysis = combine(parts, analysis.rows || other.rows);
  }
  return {
    kind: analysis.kind,
    destructive: analysis.reasons.some((reason) => reason !== 'unknownStatement'),
    reasons: analysis.reasons,
    returnsRows: analysis.rows,
  };
}
