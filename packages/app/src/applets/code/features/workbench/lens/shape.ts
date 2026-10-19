import type { CodeWrite } from '@suite/contracts';
import { tokenize, type SqlDialect, type Token } from '@suite/sql-tools';

// Query-lens design §3.1 "Shape" and §3.5: a query's SQL as the lens compares it, read from the dialect's tokens so
// strings and comments can't fool it, plus the facts the lens needs about the statement: whether it's a SELECT, its
// LIMIT, its table and, for a write, the operation the loader's writes summary would give it (§5.4).

const DIALECTS = new Map<string, SqlDialect>([
  ['pgsql', 'postgres'],
  ['mysql', 'mysql'],
  ['mariadb', 'mariadb'],
  ['sqlite', 'sqlite'],
]);

/** pgsql → postgres, mysql, mariadb, sqlite; anything else or missing → generic (coarser shapes). */
export function dialectForDriver(driver: string | undefined): SqlDialect {
  return DIALECTS.get(driver ?? '') ?? 'generic';
}

/** The shape and the facts of one statement, as `queryShape` reads them. */
export interface QueryShape {
  shape: string;
  select: boolean;
  limit: number | null;
  table: string | null;
}

/** `queryShape` plus the statement's write operation: null for a read. */
export interface StatementFacts extends QueryShape {
  operation: CodeWrite['operation'] | null;
}

/**
 * What a part of the shape is, for collapsing parenthesised lists: a literal or placeholder (now `?`), a collapsed
 * list (`(?)`), a `-` or `+` that may sign a value, a comma, an opening parenthesis, or anything else.
 */
type Part = 'value' | 'list' | 'sign' | 'comma' | 'open' | 'other';

/** Words whose next number is kept in the shape: a row count (LIMIT, SQL Server's TOP and FETCH NEXT) or OFFSET. */
const COUNTS = new Set(['LIMIT', 'TOP']);

/** The leading keywords of reads: no write operation (the loader's `Run::write`). */
const READS = new Set(['SELECT', 'SHOW', 'EXPLAIN', 'DESCRIBE', 'DESC', 'VALUES', 'TABLE']);
const OPERATIONS = new Map<string, CodeWrite['operation']>([
  ['INSERT', 'insert'],
  ['REPLACE', 'insert'],
  ['MERGE', 'insert'],
  ['UPDATE', 'update'],
  ['DELETE', 'delete'],
  ['TRUNCATE', 'truncate'],
  ['CREATE', 'ddl'],
  ['ALTER', 'ddl'],
  ['DROP', 'ddl'],
  ['RENAME', 'ddl'],
  ['COMMENT', 'ddl'],
]);
/** SQLite pragmas that run work on the database even without a value. */
const PRAGMA_WORK = new Set(['OPTIMIZE', 'WAL_CHECKPOINT', 'INCREMENTAL_VACUUM', 'SHRINK_MEMORY']);

const isWord = (token: Token | undefined): boolean =>
  token?.type === 'keyword' || token?.type === 'identifier';
const upper = (token: Token | undefined): string => (token && isWord(token) ? token.text.toUpperCase() : '');
const isName = (token: Token | undefined): boolean =>
  token?.type === 'identifier' || token?.type === 'quotedIdentifier';

/**
 * Spec §3.1 "Shape": comments dropped, whitespace collapsed, keywords lower-cased, string and number literals → ?,
 * a parenthesised list of placeholders and multi-row VALUES → one; LIMIT and OFFSET numbers kept.
 */
export function queryShape(sql: string, dialect: SqlDialect): QueryShape {
  const { shape, select, limit, table } = statementFacts(sql, dialect);
  return { shape, select, limit, table };
}

/** `queryShape` with the write operation, for the lens's own use. */
export function statementFacts(sql: string, dialect: SqlDialect): StatementFacts {
  const words: Token[] = [];
  const spaced: boolean[] = [];
  let gap = false;
  for (const token of tokenize(sql, dialect)) {
    if (token.type === 'whitespace' || token.type === 'comment') {
      gap = words.length > 0;
      continue;
    }
    words.push(token);
    spaced.push(gap);
    gap = false;
  }
  const { shape, limit } = shapeOf(words, spaced);
  const lead = leadingKeyword(words);
  return {
    shape,
    select: lead === 'SELECT',
    limit,
    table: tableOf(words),
    operation: operationOf(lead, words),
  };
}

/** The shape text and the largest literal LIMIT (or TOP, FETCH NEXT) count. */
function shapeOf(words: Token[], spaced: boolean[]): { shape: string; limit: number | null } {
  const out: string[] = [];
  const parts: Part[] = [];
  const opens: Array<{ at: number; row: boolean }> = [];
  /** The last VALUES row: its text and where it ends in `out`, so an identical next row can be dropped. */
  let lastRow: { text: string; end: number } | null = null;
  /** Inside a LIMIT/OFFSET clause: 'count' keeps numbers as row counts, 'offset' only keeps them. */
  let clause: 'count' | 'offset' | null = null;
  let counts: number[] = [];
  let limit: number | null = null;
  const endClause = (): void => {
    // MySQL's `LIMIT offset, count`: the count is the last number. A bound `LIMIT ?` leaves the count unknown, read
    // as no LIMIT (Laravel inlines LIMIT numbers, so it's rare).
    const count = counts.at(-1);
    if (count !== undefined) limit = Math.max(limit ?? 0, count);
    clause = null;
    counts = [];
  };
  const push = (text: string, part: Part, lead: boolean): void => {
    out.push(lead ? ` ${text}` : text);
    parts.push(part);
  };

  words.forEach((token, i) => {
    const lead = spaced[i] ?? false;
    // Only words as short as the clause words (TOP … OFFSET) need upper-casing: this loop is the lens's hot path.
    const word = token.text.length <= 6 ? upper(token) : '';
    if (clause && token.type === 'number') {
      push(token.text, 'other', lead);
      if (clause === 'count') counts.push(Number(token.text));
      return;
    }
    if (clause && !(token.text === ',' && clause === 'count' && counts.length === 1)) endClause();
    if (COUNTS.has(word) || (word === 'NEXT' || word === 'FIRST' ? upper(words[i - 1]) === 'FETCH' : false)) {
      clause = 'count';
    } else if (word === 'OFFSET') {
      clause = 'offset';
    }

    switch (token.type) {
      case 'string':
      case 'number':
      case 'parameter':
        return push('?', 'value', lead);
      case 'keyword':
        return push(token.text.toLowerCase(), 'other', lead);
      case 'operator':
        return push(token.text, token.text === '-' || token.text === '+' ? 'sign' : 'other', lead);
    }
    if (token.text === '(') {
      const before = words[i - 1];
      const row =
        upper(before) === 'VALUES' ||
        (before?.text === ',' && lastRow !== null && lastRow.end === out.length - 1);
      opens.push({ at: out.length, row });
      return push('(', 'open', lead);
    }
    if (token.text === ',') return push(',', 'comma', lead);
    if (token.text !== ')' || opens.length === 0) return push(token.text, 'other', lead);

    const open = opens.pop() as { at: number; row: boolean };
    push(')', 'other', lead);
    if (open.row) {
      const text = out.slice(open.at).join('').trimStart();
      if (lastRow !== null && open.at === lastRow.end + 1 && text === lastRow.text) {
        out.length = parts.length = lastRow.end;
      } else {
        lastRow = { text, end: out.length };
      }
    } else if (isValueList(parts, open.at + 1, parts.length - 1)) {
      const opened = out[open.at]?.startsWith(' ') ?? false;
      out.length = parts.length = open.at;
      push('(?)', 'list', opened);
    }
  });
  if (clause) endClause();
  return { shape: out.join('').trimStart(), limit };
}

/** `parts[from, to)` is a non-empty, comma-separated list whose items are each a (signed) value or a collapsed list. */
function isValueList(parts: Part[], from: number, to: number): boolean {
  if (from >= to) return false;
  let item = true;
  for (let at = from; at < to; at++) {
    const part = parts[at];
    if (item) {
      if (part === 'sign' && parts[at + 1] === 'value') at++;
      else if (part !== 'value' && part !== 'list') return false;
      item = false;
    } else if (part === 'comma') {
      item = true;
    } else {
      return false;
    }
  }
  return !item;
}

/** The statement's first keyword, past opening parentheses and a WITH list (upper-cased; '' when there is none). */
function leadingKeyword(words: Token[]): string {
  let at = 0;
  while (words[at]?.text === '(') at++;
  if (upper(words[at]) === 'WITH') at = afterWith(words, at + 1);
  return upper(words[at]);
}

/** The index after a WITH list: name [(columns)] AS [NOT] [MATERIALIZED] (query), … (the loader's `afterWith`). */
function afterWith(words: Token[], from: number): number {
  let at = upper(words[from]) === 'RECURSIVE' ? from + 1 : from;
  while (at < words.length) {
    at++; // past the name
    if (words[at]?.text === '(') at = afterGroup(words, at);
    while (['AS', 'NOT', 'MATERIALIZED'].includes(upper(words[at]))) at++;
    if (words[at]?.text !== '(') return at;
    at = afterGroup(words, at);
    if (words[at]?.text !== ',') return at;
    at++;
  }
  return at;
}

/** The index after the parenthesis that closes the one at `open`. */
function afterGroup(words: Token[], open: number): number {
  let depth = 0;
  for (let at = open; at < words.length; at++) {
    const text = words[at]?.text;
    if (text === '(') depth++;
    else if (text === ')' && --depth === 0) return at + 1;
  }
  return words.length;
}

/** The first table after an outer FROM, else after a nested one (`exists(select * from users …)`). */
function tableOf(words: Token[]): string | null {
  let depth = 0;
  let nested: string | null = null;
  for (let at = 0; at < words.length; at++) {
    const token = words[at] as Token;
    if (token.text === '(') depth++;
    else if (token.text === ')') depth--;
    else if (token.type === 'keyword' && upper(token) === 'FROM') {
      const name = nameAt(words, at + 1);
      if (name !== null && depth === 0) return name;
      nested ??= name;
    }
  }
  return nested;
}

/** A possibly qualified name at `at`, quotes removed and schema kept: "public"."users" is public.users. */
function nameAt(words: Token[], at: number): string | null {
  const parts: string[] = [];
  for (;;) {
    const token = words[at];
    if (isName(token)) {
      parts.push(unquote((token as Token).text));
      at++;
    } else if (token?.text === '[' && isWord(words[at + 1]) && words[at + 2]?.text === ']') {
      // SQL Server's [name], which the generic dialect reads as punctuation around a word.
      parts.push((words[at + 1] as Token).text);
      at += 3;
    } else {
      return null;
    }
    if (words[at]?.text !== '.') return parts.join('.');
    at++;
  }
}

/** A quoted identifier's name: "a""b" is a"b, `a``b` is a`b, [a] is a. */
function unquote(text: string): string {
  const quote = text[0];
  if (quote === '[') return text.slice(1, -1);
  if (quote !== '"' && quote !== '`') return text;
  return text.slice(1, -1).replaceAll(quote + quote, quote);
}

/** The write operation for the statement's leading keyword (the loader's `Run::write`): null for a read. */
function operationOf(lead: string, words: Token[]): CodeWrite['operation'] | null {
  if (lead === '' || READS.has(lead)) return null;
  if (lead === 'PRAGMA') return pragmaWrites(words) ? 'other' : null;
  return OPERATIONS.get(lead) ?? 'other';
}

/** A pragma that sets a value, or one that runs work on the database. */
function pragmaWrites(words: Token[]): boolean {
  let name = '';
  for (let at = words.findIndex((token) => upper(token) === 'PRAGMA') + 1; at < words.length; at++) {
    const token = words[at] as Token;
    if (token.text === '=') return true;
    if (isWord(token)) name = upper(token);
    else if (token.text !== '.') break;
  }
  return PRAGMA_WORK.has(name);
}
