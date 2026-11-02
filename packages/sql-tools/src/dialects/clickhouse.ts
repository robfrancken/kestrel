import { clickhouse } from 'sql-formatter';

import type { DialectRules } from './index';
import { rules as generic } from './generic';

// ClickHouse (WP 5.5 PR 1): standard SQL with backtick-quoted names and backslash escapes in strings, formatted with
// sql-formatter's clickhouse language. The quoting and the backslashes are final here, because driver-api's
// LEXER_QUOTING copy of them is part of the contract. WP 5.5 PR 2 adds the rest of its lexer (`#` and `//` comments,
// heredocs, `{name:Type}` parameters, its whitespace) and its classification (mutations, SYSTEM, calls that reach
// outside the server).
export const rules: DialectRules = {
  ...generic,
  dialect: 'clickhouse',
  identifierQuote: '`',
  backtickIdentifiers: true,
  backslashEscapes: true,
  formatter: clickhouse,
};
