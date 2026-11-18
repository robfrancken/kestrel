import { SUITE_ERROR_CODES, type CellValue, type SuiteErrorCode } from '@suite/contracts';

// What the mock understands in query text (spec 03 §13): magic comments, `SELECT … FROM <table> [LIMIT n]`,
// literal SELECTs and sleeps. Everything else is answered by its classification alone.

export interface Magic {
  rows: number | null;
  delayMs: number | null;
  /** `-- mock:progress=MS` (WP 5.5): the statement runs for MS, with the server's progress as ClickHouse reports it. */
  progressMs: number | null;
  error: SuiteErrorCode | null;
  notices: string[];
  /**
   * `-- mock:inline-params` (WP 5.13): report the statement's parameters as inlined, as the core does for a driver that
   * can't bind.
   */
  inlineParams: boolean;
}

/**
 * Reads `-- mock:rows=N`, `-- mock:delay=MS`, `-- mock:progress=MS`, `-- mock:error=CODE`, `-- mock:notice=TEXT` and
 * `-- mock:inline-params` from `text`.
 */
export function parseMagic(text: string): Magic {
  const magic: Magic = {
    rows: null,
    delayMs: null,
    progressMs: null,
    error: null,
    notices: [],
    inlineParams: /--\s*mock:inline-params\b/.test(text),
  };
  for (const match of text.matchAll(/--\s*mock:(rows|delay|progress|error|notice)=([^\n\r]*)/g)) {
    const [, key, raw = ''] = match;
    const value = raw.trim();
    if (key === 'rows' && /^\d+$/.test(value)) magic.rows = Number(value);
    if (key === 'delay' && /^\d+$/.test(value)) magic.delayMs = Number(value);
    if (key === 'progress' && /^\d+$/.test(value)) magic.progressMs = Number(value);
    if (key === 'error')
      magic.error = (SUITE_ERROR_CODES as readonly string[]).includes(value)
        ? (value as SuiteErrorCode)
        : 'QUERY_ERROR';
    if (key === 'notice' && value !== '') magic.notices.push(value);
  }
  return magic;
}

/** Replaces comments with spaces, keeping offsets. Leaves quoted text alone. */
export function blankComments(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i] ?? '';
    const next = sql[i + 1] ?? '';
    if (ch === "'" || ch === '"' || ch === '`') {
      const end = sql.indexOf(ch, i + 1);
      const stop = end < 0 ? sql.length : end + 1;
      out += sql.slice(i, stop);
      i = stop;
    } else if (ch === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      const stop = end < 0 ? sql.length : end;
      out += ' '.repeat(stop - i);
      i = stop;
    } else if (ch === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      const stop = end < 0 ? sql.length : end + 2;
      out += sql.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

const IDENT = String.raw`(?:"(?:[^"]|"")+"|\x60(?:[^\x60]|\x60\x60)+\x60|[A-Za-z_][\w$]*)`;
const SELECT_FROM = new RegExp(
  String.raw`^\s*SELECT\s+([\s\S]+?)\s+FROM\s+(${IDENT}(?:\s*\.\s*${IDENT}){0,2})([\s\S]*)$`,
  'i',
);

export function unquote(identifier: string): string {
  const first = identifier[0];
  if (first === '"') return identifier.slice(1, -1).replaceAll('""', '"');
  if (first === '`') return identifier.slice(1, -1).replaceAll('``', '`');
  return identifier;
}

/** Splits on commas outside parentheses and quotes. */
export function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts.filter((p) => p !== '');
}

export interface SelectFrom {
  /** Select-list items as written. */
  items: string[];
  /** The table name's parts: [name], [schema or database, name] or [database, schema, name]. */
  table: string[];
  /** Offset of the table name in the statement. */
  tableAt: number;
  limit: number | null;
  offset: number;
}

/** `SELECT <items> FROM <table> …`, or null. WHERE, JOIN and ORDER BY are ignored. */
export function parseSelectFrom(statement: string): SelectFrom | null {
  const match = SELECT_FROM.exec(statement);
  if (!match) return null;
  const [, items = '', table = '', rest = ''] = match;
  const limit = /\bLIMIT\s+(\d+)(?:\s*,\s*(\d+))?(?:\s+OFFSET\s+(\d+))?/i.exec(rest);
  const offsetOnly = /\bOFFSET\s+(\d+)/i.exec(rest);
  // MySQL's LIMIT offset, count.
  const count =
    limit?.[2] !== undefined ? Number(limit[2]) : limit?.[1] !== undefined ? Number(limit[1]) : null;
  const offset = limit?.[2] !== undefined ? Number(limit[1]) : Number(limit?.[3] ?? offsetOnly?.[1] ?? 0);
  return {
    items: splitTopLevel(items),
    table: table.split(/\s*\.\s*/).map(unquote),
    tableAt: statement.length - rest.length - table.length,
    limit: count,
    offset,
  };
}

/** `SELECT 1, 'x' AS name, now()`: each item with its value (literals) or its text. */
export function parseSelectList(statement: string): { name: string; value: CellValue }[] | null {
  const match = /^\s*SELECT\s+([\s\S]+?)\s*$/i.exec(statement);
  if (!match?.[1] || /\bFROM\b/i.test(match[1])) return null;
  return splitTopLevel(match[1]).map((item) => {
    const alias = /^([\s\S]+?)\s+(?:AS\s+)?("(?:[^"]|"")+"|`[^`]+`|[A-Za-z_]\w*)$/i.exec(item);
    const expression = (alias?.[1] ?? item).trim();
    const name = alias?.[2] ? unquote(alias[2]) : '?column?';
    let value: CellValue = expression;
    if (/^-?\d+(\.\d+)?$/.test(expression)) value = Number(expression);
    else if (/^'(?:[^']|'')*'$/.test(expression)) value = expression.slice(1, -1).replaceAll("''", "'");
    else if (/^null$/i.test(expression)) value = null;
    else if (/^(true|false)$/i.test(expression)) value = expression.toLowerCase() === 'true';
    return { name, value };
  });
}

/** Seconds from `pg_sleep(n)` or `SLEEP(n)`, or null. */
export function sleepSeconds(statement: string): number | null {
  const match = /\b(?:pg_sleep|sleep)\s*\(\s*(\d+(?:\.\d+)?)\s*\)/i.exec(statement);
  return match?.[1] === undefined ? null : Number(match[1]);
}

/** The command tag a database would report: 'INSERT', 'CREATE TABLE'… */
export function commandOf(statement: string): string | null {
  const words = statement
    .trim()
    .split(/\s+/, 3)
    .map((w) => w.toUpperCase());
  const [first, second] = words;
  if (first === undefined || first === '') return null;
  if (['CREATE', 'DROP', 'ALTER'].includes(first) && second) return `${first} ${second}`;
  return first;
}

/** 1-based line and column of `offset` in `text`. */
export function lineColumn(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, offset);
  return { line: before.split('\n').length, column: offset - before.lastIndexOf('\n') };
}
