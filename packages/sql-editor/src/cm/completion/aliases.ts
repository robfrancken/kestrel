import { tokenize, type SqlDialect, type Token } from '@suite/sql-tools';

import { ANY_RESERVED } from './quoting';

// Reading the statement around the cursor (WP 1.10 item 5): its FROM and JOIN sources with their aliases, the clause
// the cursor is in, and the (possibly qualified) name being typed. Built on sql-tools' tokenizer.

export interface Source {
  schema: string | null;
  table: string;
  alias: string | null;
}

export type Clause = 'select' | 'from' | 'on' | 'where' | 'group by' | 'order by' | 'set' | 'values';

const significant = (tokens: Token[]): Token[] =>
  tokens.filter((token) => token.type !== 'whitespace' && token.type !== 'comment');

const upper = (token: Token | undefined): string => (token ? token.text.toUpperCase() : '');

const isName = (token: Token | undefined): token is Token =>
  !!token &&
  (token.type === 'quotedIdentifier' ||
    ((token.type === 'identifier' || token.type === 'keyword') &&
      !ANY_RESERVED.has(token.text.toLowerCase())));

/** A name's text without its quotes (`"a""b"` → `a"b`, `[x]` → `x`). */
export function unquote(text: string): string {
  const first = text.charAt(0);
  if (first === '[') return text.slice(1, text.endsWith(']') ? -1 : undefined);
  if (first !== '"' && first !== '`') return text;
  return text.slice(1, isClosed(text) ? -1 : undefined).replaceAll(first + first, first);
}

/** The FROM, JOIN, UPDATE and INTO sources of a statement, in order. */
export function resolveSources(sql: string, dialect: SqlDialect): Source[] {
  const tokens = significant(tokenize(sql, dialect));
  const sources: Source[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const word = upper(tokens[i]);
    if (word !== 'FROM' && word !== 'JOIN' && word !== 'UPDATE' && word !== 'INTO') continue;
    let j = i + 1;
    for (;;) {
      if (!isName(tokens[j])) break;
      const parts = [unquote((tokens[j] as Token).text)];
      j++;
      while (tokens[j]?.text === '.' && isName(tokens[j + 1])) {
        parts.push(unquote((tokens[j + 1] as Token).text));
        j += 2;
      }
      if (upper(tokens[j]) === 'AS') j++;
      let alias: string | null = null;
      if (word !== 'INTO' && isName(tokens[j])) {
        alias = unquote((tokens[j] as Token).text);
        j++;
      }
      sources.push({
        schema: parts.length > 1 ? (parts.at(-2) ?? null) : null,
        table: parts.at(-1) ?? '',
        alias,
      });
      if (word !== 'FROM' || tokens[j]?.text !== ',') break;
      j++;
    }
  }
  return sources;
}

/** The clause the cursor at `offset` is in, from the last clause keyword before it. */
export function clauseAt(sql: string, offset: number, dialect: SqlDialect): Clause | null {
  const tokens = significant(tokenize(sql.slice(0, offset), dialect));
  for (let i = tokens.length - 1; i >= 0; i--) {
    const word = upper(tokens[i]);
    switch (word) {
      case 'SELECT':
        return 'select';
      case 'FROM':
      case 'JOIN':
      case 'UPDATE':
      case 'INTO':
      case 'TABLE':
        return 'from';
      case 'ON':
        return 'on';
      case 'WHERE':
      case 'HAVING':
        return 'where';
      case 'SET':
        return 'set';
      case 'VALUES':
        return 'values';
      case 'BY': {
        const before = upper(tokens[i - 1]);
        if (before === 'GROUP') return 'group by';
        if (before === 'ORDER') return 'order by';
        break;
      }
    }
  }
  return null;
}

export interface CompletionTarget {
  /** Where the replaced text starts (the opening quote, when one is typed). */
  from: number;
  /** What has been typed of the name, unquoted. */
  typed: string;
  /** The names before it, separated by dots (`schema.table.` → ['schema', 'table']). */
  qualifier: string[];
  /** The quote the user opened, if any. */
  quote: '"' | '`' | null;
}

/** What is being completed at `offset`: null inside strings, comments and numbers. */
export function completionTarget(sql: string, offset: number, dialect: SqlDialect): CompletionTarget | null {
  const tokens = tokenize(sql.slice(0, offset), dialect);
  const last = tokens.at(-1);
  let from = offset;
  let typed = '';
  let quote: CompletionTarget['quote'] = null;
  let index = tokens.length;
  if (last && last.end === offset) {
    if (last.type === 'string' || last.type === 'comment' || last.type === 'number') return null;
    if (last.type === 'identifier' || last.type === 'keyword') {
      from = last.start;
      typed = last.text;
      index--;
    } else if (last.type === 'quotedIdentifier') {
      const opener = last.text.charAt(0);
      if ((opener === '"' || opener === '`') && !isClosed(last.text)) {
        from = last.start;
        typed = unquote(last.text);
        quote = opener;
        index--;
      }
    }
  }
  const qualifier: string[] = [];
  const nameBefore = (i: number): boolean =>
    ['identifier', 'quotedIdentifier', 'keyword'].includes(tokens[i]?.type ?? '');
  while (tokens[index - 1]?.text === '.' && nameBefore(index - 2)) {
    qualifier.unshift(unquote((tokens[index - 2] as Token).text));
    index -= 2;
  }
  return { from, typed, qualifier, quote };
}

/** Whether a quoted identifier token (`"…"` or `` `…` ``) has its closing quote. */
function isClosed(text: string): boolean {
  const quote = text.charAt(0);
  let i = 1;
  while (i < text.length) {
    if (text.charAt(i) === quote) {
      if (text.charAt(i + 1) === quote) {
        i += 2;
        continue;
      }
      return i === text.length - 1;
    }
    i++;
  }
  return false;
}
