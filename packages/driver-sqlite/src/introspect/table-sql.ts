import { tokenize, type Token } from '@suite/sql-tools';

// Facts the pragmas don't give, read from the CREATE TABLE text SQLite stores (WP 1.3 item 7): check constraints,
// generated expressions, collations, constraint names, and comments. Comments are this driver's convention: a
// `/* … */` right after the opening parenthesis is the table's, one at the end of a column definition is the
// column's (the dialect writes them that way).

export interface ColumnSqlFacts {
  generated: { expression: string; stored: boolean } | null;
  collation: string | null;
  comment: string | null;
}

export interface TableSqlFacts {
  comment: string | null;
  columns: Map<string, ColumnSqlFacts>;
  /** In definition order; `name` is null for an unnamed constraint. */
  checks: { name: string | null; expression: string }[];
  foreignKeyNames: { name: string | null; columns: string[] }[];
  uniqueNames: { name: string | null; columns: string[] }[];
  /** Whether the rowid alias was declared AUTOINCREMENT. */
  autoincrement: boolean;
}

const QUOTES: Record<string, string> = { '"': '"', '`': '`', '[': ']', "'": "'" };

/** A quoted SQLite identifier as its name: `"a""b"` → `a"b`, `[x]` → `x`. */
export function unquote(text: string): string {
  const close = QUOTES[text[0] ?? ''];
  if (!close || !text.endsWith(close) || text.length < 2) return text;
  const inner = text.slice(1, -1);
  return close === ']' ? inner : inner.split(close + close).join(close);
}

// A comment as this driver writes it: a star-slash in the text is written star-backslash-slash, so it can't end it.
export function encodeComment(text: string): string {
  return `/* ${text.replaceAll('*/', '*\\/')} */`;
}

export function decodeComment(token: string): string {
  const inner = token.replace(/^\/\*/, '').replace(/\*\/$/, '');
  return inner.replace(/^ /, '').replace(/ $/, '').replaceAll('*\\/', '*/');
}

const isCode = (t: Token): boolean => t.type !== 'whitespace' && t.type !== 'comment';
const isBlockComment = (t: Token | undefined): t is Token => t?.type === 'comment' && t.text.startsWith('/*');
const word = (t: Token | undefined): string => (t ? t.text.toUpperCase() : '');

/** The index of the `)` that closes the `(` at `open`, in `tokens`. */
function closing(tokens: Token[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    const text = tokens[i]?.text;
    if (tokens[i]?.type !== 'punctuation') continue;
    if (text === '(') depth++;
    else if (text === ')' && --depth === 0) return i;
  }
  return tokens.length - 1;
}

/** The body's top-level items (each with its comments), and the token right after the opening parenthesis. */
function bodyItems(sql: string): { first: Token | undefined; items: Token[][] } {
  const tokens = tokenize(sql, 'sqlite');
  const open = tokens.findIndex((t) => t.type === 'punctuation' && t.text === '(');
  const beforeOpen = tokens.slice(0, Math.max(open, 0)).filter(isCode);
  if (open === -1 || beforeOpen.some((t) => word(t) === 'AS')) return { first: undefined, items: [] };
  const close = closing(tokens, open);
  const items: Token[][] = [[]];
  let depth = 0;
  for (const token of tokens.slice(open + 1, close)) {
    if (token.type === 'punctuation' && token.text === '(') depth++;
    if (token.type === 'punctuation' && token.text === ')') depth--;
    if (depth === 0 && token.type === 'punctuation' && token.text === ',') items.push([]);
    else items.at(-1)?.push(token);
  }
  return { first: tokens.slice(open + 1).find((t) => t.type !== 'whitespace'), items };
}

/** The source text between the parentheses that start at code token `at`, and the index after them. */
function parenthesised(sql: string, code: Token[], at: number): { text: string; next: number } {
  const close = closing(code, at);
  const open = code[at];
  const end = code[close];
  return { text: open && end ? sql.slice(open.end, end.start).trim() : '', next: close + 1 };
}

const nameList = (sql: string, code: Token[], at: number): { names: string[]; next: number } => {
  const { text, next } = parenthesised(sql, code, at);
  const names = text
    .split(',')
    .map((part) => unquote(part.trim().split(/\s+/)[0] ?? ''))
    .filter(Boolean);
  return { names, next };
};

const TABLE_CONSTRAINTS = new Set(['CONSTRAINT', 'PRIMARY', 'UNIQUE', 'CHECK', 'FOREIGN']);

export function parseTableSql(sql: string): TableSqlFacts {
  const facts: TableSqlFacts = {
    comment: null,
    columns: new Map(),
    checks: [],
    foreignKeyNames: [],
    uniqueNames: [],
    autoincrement: false,
  };
  const { first, items } = bodyItems(sql);
  const tableComment = isBlockComment(first) ? first : null;
  if (tableComment) facts.comment = decodeComment(tableComment.text);
  for (const item of items) {
    const code = item.filter(isCode);
    if (code.length === 0) continue;
    const isTableConstraint = TABLE_CONSTRAINTS.has(word(code[0])) && code[0]?.type !== 'quotedIdentifier';
    const column = isTableConstraint ? null : unquote(code[0]?.text ?? '');
    const columnFacts: ColumnSqlFacts = { generated: null, collation: null, comment: null };
    /** The name of the constraint whose keyword is at `i`: `CONSTRAINT name KEYWORD`. */
    const nameAt = (i: number): string | null =>
      word(code[i - 2]) === 'CONSTRAINT' ? unquote(code[i - 1]?.text ?? '') : null;
    for (let i = column === null ? 0 : 1; i < code.length; i++) {
      const keyword = word(code[i]);
      if (keyword === 'CHECK' && code[i + 1]?.text === '(') {
        const { text, next } = parenthesised(sql, code, i + 1);
        facts.checks.push({ name: nameAt(i), expression: text });
        i = next - 1;
      } else if (keyword === 'REFERENCES' && column !== null) {
        facts.foreignKeyNames.push({ name: nameAt(i), columns: [column] });
      } else if (keyword === 'FOREIGN' && word(code[i + 1]) === 'KEY' && code[i + 2]?.text === '(') {
        const { names, next } = nameList(sql, code, i + 2);
        facts.foreignKeyNames.push({ name: nameAt(i), columns: names });
        i = next - 1;
      } else if (keyword === 'UNIQUE' && column === null && code[i + 1]?.text === '(') {
        const { names, next } = nameList(sql, code, i + 1);
        facts.uniqueNames.push({ name: nameAt(i), columns: names });
        i = next - 1;
      } else if (keyword === 'AS' && code[i + 1]?.text === '(' && column !== null) {
        const { text, next } = parenthesised(sql, code, i + 1);
        columnFacts.generated = { expression: text, stored: word(code[next]) === 'STORED' };
        i = next - 1;
      } else if (keyword === 'AUTOINCREMENT') {
        facts.autoincrement = true;
      } else if (keyword === 'COLLATE' && column !== null) {
        columnFacts.collation = unquote(code[i + 1]?.text ?? '');
        i++;
      }
    }
    if (column === null) continue;
    const lastCode = code.at(-1);
    const trailing = item.filter(
      (t) => isBlockComment(t) && t !== tableComment && t.start > (lastCode?.start ?? 0),
    );
    const comment = trailing.at(-1);
    if (comment) columnFacts.comment = decodeComment(comment.text);
    facts.columns.set(column, columnFacts);
  }
  return facts;
}

/** The key items of a CREATE INDEX (`lower(note)`, `placed DESC` without its order) and its WHERE predicate. */
export function parseIndexSql(sql: string): { items: string[]; where: string | null } {
  const code = tokenize(sql, 'sqlite').filter(isCode);
  const on = code.findIndex((t) => word(t) === 'ON');
  const open = code.findIndex((t, i) => i > on && t.text === '(');
  if (on === -1 || open === -1) return { items: [], where: null };
  const close = closing(code, open);
  const items: Token[][] = [[]];
  let depth = 0;
  for (const token of code.slice(open + 1, close)) {
    if (token.text === '(') depth++;
    if (token.text === ')') depth--;
    if (depth === 0 && token.text === ',') items.push([]);
    else items.at(-1)?.push(token);
  }
  const text = items.map((item) => {
    let end = item.length;
    // Drop the order that follows the key; a COLLATE stays, as part of the key.
    while (end > 1 && ['ASC', 'DESC'].includes(word(item[end - 1]))) end--;
    const first = item[0];
    const last = item[end - 1];
    return first && last ? sql.slice(first.start, last.end) : '';
  });
  const where = code.findIndex((t, i) => i > close && word(t) === 'WHERE');
  const predicate = code[where];
  return { items: text, where: predicate ? sql.slice(predicate.end).trim().replace(/;$/, '').trim() : null };
}

/** The SELECT of a CREATE VIEW: everything after its top-level AS. */
export function viewDefinition(sql: string): string | null {
  const code = tokenize(sql, 'sqlite').filter(isCode);
  let depth = 0;
  for (const token of code) {
    if (token.text === '(') depth++;
    else if (token.text === ')') depth--;
    else if (depth === 0 && word(token) === 'AS') return sql.slice(token.end).trim().replace(/;$/, '').trim();
  }
  return null;
}

/** A trigger's timing and events, from its CREATE TRIGGER text. SQLite's default timing is BEFORE. */
export function triggerShape(sql: string): { timing: string; events: string[] } {
  const code = tokenize(sql, 'sqlite').filter(isCode);
  let timing = 'BEFORE';
  const events: string[] = [];
  for (let i = 0; i < code.length && word(code[i]) !== 'ON'; i++) {
    const keyword = word(code[i]);
    if (keyword === 'BEFORE' || keyword === 'AFTER') timing = keyword;
    else if (keyword === 'INSTEAD') timing = 'INSTEAD OF';
    else if (['INSERT', 'UPDATE', 'DELETE'].includes(keyword)) events.push(keyword);
  }
  return { timing, events };
}
