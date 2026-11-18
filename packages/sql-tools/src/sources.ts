import { unquoteIdentifier } from './quote';
import { ANY_RESERVED } from './reserved';
import { tokenize } from './tokenize';
import type { SqlDialect, Token } from './types';

// The tables a statement reads and writes, with their aliases (WP 1.10 item 5, moved here from @suite/sql-editor for
// WP 5.9): the editor completes `o.` with the columns of the table `o` stands for, and a driver finds the table behind
// the alias an engine's plan shows. Built on the tokenizer; derived tables are skipped, but the statement inside one
// is read like the rest.

export interface TableSource {
  schema: string | null;
  table: string;
  alias: string | null;
}

const significant = (tokens: Token[]): Token[] =>
  tokens.filter((token) => token.type !== 'whitespace' && token.type !== 'comment');

const upper = (token: Token | undefined): string => (token ? token.text.toUpperCase() : '');

const isName = (token: Token | undefined): token is Token =>
  !!token &&
  (token.type === 'quotedIdentifier' ||
    ((token.type === 'identifier' || token.type === 'keyword') &&
      !ANY_RESERVED.has(token.text.toLowerCase())));

/** The FROM, JOIN, UPDATE and INTO sources of a statement, in order. */
export function resolveSources(sql: string, dialect: SqlDialect): TableSource[] {
  const tokens = significant(tokenize(sql, dialect));
  const sources: TableSource[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const word = upper(tokens[i]);
    if (word !== 'FROM' && word !== 'JOIN' && word !== 'UPDATE' && word !== 'INTO') continue;
    let j = i + 1;
    for (;;) {
      if (!isName(tokens[j])) break;
      const parts = [unquoteIdentifier((tokens[j] as Token).text)];
      j++;
      while (tokens[j]?.text === '.' && isName(tokens[j + 1])) {
        parts.push(unquoteIdentifier((tokens[j + 1] as Token).text));
        j += 2;
      }
      if (upper(tokens[j]) === 'AS') j++;
      let alias: string | null = null;
      if (word !== 'INTO' && isName(tokens[j])) {
        alias = unquoteIdentifier((tokens[j] as Token).text);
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
