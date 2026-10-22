import { classify, splitStatements, tokenize, type SqlDialect } from '@suite/sql-tools';

// Statement text (WP 5.12 §2.4, §3): what DDL read from a server may contribute to a script, and the script's text,
// which splits back into exactly its statements so "Open in query tab, Run all" sends what Apply sends.

const firstWord = (sql: string, dialect: SqlDialect): string =>
  tokenize(sql, dialect)
    .find((t) => t.type !== 'whitespace' && t.type !== 'comment')
    ?.text.toUpperCase() ?? '';

/**
 * The statements of DDL read from a server, or null when one of them isn't CREATE, COMMENT or a non-destructive ALTER:
 * a hostile or odd server can't slip a DROP into a view's definition.
 */
export function sourceStatements(ddl: string, dialect: SqlDialect): string[] | null {
  const pieces = splitStatements(ddl, dialect)
    .map((piece) => piece.text.trim())
    .filter((text) => text.length > 0);
  const allowed = (sql: string): boolean => {
    const word = firstWord(sql, dialect);
    return (
      word === 'CREATE' || word === 'COMMENT' || (word === 'ALTER' && !classify(sql, dialect).destructive)
    );
  };
  return pieces.length > 0 && pieces.every(allowed) ? pieces : null;
}

/** Whether a statement ends inside a line comment, so its `;` needs a line of its own. */
function endsInLineComment(sql: string, dialect: SqlDialect): boolean {
  const last = tokenize(sql, dialect)
    .filter((t) => t.type !== 'whitespace')
    .at(-1);
  return last?.type === 'comment' && !last.text.startsWith('/*');
}

/** The statements, each closed by `;`. */
export const scriptText = (statements: readonly string[], dialect: SqlDialect): string =>
  statements.length === 0
    ? ''
    : statements.map((sql) => (endsInLineComment(sql, dialect) ? `${sql}\n;` : `${sql};`)).join('\n\n') +
      '\n';

/** Whether a statement is exactly one statement to the splitter, as the gate will see it. */
export const isOneStatement = (sql: string, dialect: SqlDialect): boolean =>
  splitStatements(sql, dialect).length === 1;
