import { tokenize, type SqlDialect } from '@suite/sql-tools';

// Monitor design §4.5, redaction step 6: SQL in a database's log loses its string and numeric literals, so `ALTER ROLE
// … PASSWORD '…'` never reaches the store. The SQL is read by sql-tools' lexer (quotes, escapes, dollar quotes), so a
// literal is found as the database would find it. PostgreSQL: a logged statement (`statement:`, `execute <name>:`),
// a STATEMENT or QUERY line and its tab-indented lines, and the `parameters:` DETAIL. MySQL: the `Query: '…'` part.

export function withoutLiterals(sql: string, dialect: SqlDialect): string {
  return tokenize(sql, dialect)
    .map((token) => (token.type === 'string' || token.type === 'number' ? '?' : token.text))
    .join('');
}

const PG_STATEMENT = /(?:^|\s)(?:statement|(?:execute|bind|parse) [^\s:]{1,64}): /;
const PG_LABELED = /^(?:(?:STATEMENT|QUERY):\s+|DETAIL:\s+parameters: )/;

/** A PostgreSQL entry's message and detail, with the literals of the SQL in them replaced. */
export function postgresWithoutLiterals(
  message: string,
  detail: string | null,
): { message: string; detail: string | null } {
  const lines = detail === null ? [] : detail.split('\n');
  let next = 0;
  /** `head` and the tab-indented lines after it, as one statement without its literals: its first line and the rest. */
  const statement = (head: string): string[] => {
    const from = next;
    while (next < lines.length && lines[next]!.startsWith('\t')) next++;
    return withoutLiterals([head, ...lines.slice(from, next)].join('\n'), 'postgres').split('\n');
  };
  const out: string[] = [];
  let kept = message;
  const mark = PG_STATEMENT.exec(message);
  if (mark) {
    const start = mark.index + mark[0].length;
    const [first, ...rest] = statement(message.slice(start));
    kept = message.slice(0, start) + first;
    out.push(...rest);
  }
  while (next < lines.length) {
    const line = lines[next++]!;
    const label = PG_LABELED.exec(line);
    if (!label) {
      out.push(line);
      continue;
    }
    const [first, ...rest] = statement(line.slice(label[0].length));
    out.push(line.slice(0, label[0].length) + first, ...rest);
  }
  return { message: kept, detail: detail === null ? null : out.join('\n') };
}

const MYSQL_QUERY = 'Query: ';

/** A MySQL message with the literals of its `Query: '…'` replaced; the quotes around the query stay. */
export function mysqlWithoutLiterals(message: string): string {
  const at = message.indexOf(MYSQL_QUERY);
  if (at < 0) return message;
  const start = at + MYSQL_QUERY.length;
  const rest = message.slice(start);
  const end = rest.startsWith("'") ? rest.lastIndexOf("'") : -1;
  return end > 0
    ? `${message.slice(0, start)}'${withoutLiterals(rest.slice(1, end), 'mysql')}${rest.slice(end)}`
    : message.slice(0, start) + withoutLiterals(rest, 'mysql');
}
