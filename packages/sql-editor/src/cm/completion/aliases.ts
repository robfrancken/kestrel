import {
  isClosedIdentifier,
  tokenize,
  unquoteIdentifier,
  type SqlDialect,
  type Token,
} from '@suite/sql-tools';

// Reading the statement around the cursor (WP 1.10 item 5): the clause the cursor is in, and the (possibly qualified)
// name being typed. Built on sql-tools' tokenizer; the statement's sources and their aliases are sql-tools'
// resolveSources.

export type Clause = 'select' | 'from' | 'on' | 'where' | 'group by' | 'order by' | 'set' | 'values';

const significant = (tokens: Token[]): Token[] =>
  tokens.filter((token) => token.type !== 'whitespace' && token.type !== 'comment');

const upper = (token: Token | undefined): string => (token ? token.text.toUpperCase() : '');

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
      if ((opener === '"' || opener === '`') && !isClosedIdentifier(last.text)) {
        from = last.start;
        typed = unquoteIdentifier(last.text);
        quote = opener;
        index--;
      }
    }
  }
  const qualifier: string[] = [];
  const nameBefore = (i: number): boolean =>
    ['identifier', 'quotedIdentifier', 'keyword'].includes(tokens[i]?.type ?? '');
  while (tokens[index - 1]?.text === '.' && nameBefore(index - 2)) {
    qualifier.unshift(unquoteIdentifier((tokens[index - 2] as Token).text));
    index -= 2;
  }
  return { from, typed, qualifier, quote };
}
