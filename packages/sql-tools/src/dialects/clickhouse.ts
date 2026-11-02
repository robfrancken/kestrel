import { clickhouse } from 'sql-formatter';

import type { DialectRules } from './index';
import { rules as generic } from './generic';

// ClickHouse (WP 5.5): its lexer as src/Parsers/Lexer.cpp reads SQL, and its classification (plan §2.10). The quoting
// and the backslashes in strings came first (PR 1), because driver-api's LEXER_QUOTING copy of them is part of the
// contract; PR 2 adds the rest: nested, `//` and `# ` comments, escapes in quoted names, heredocs, Unicode quotes and
// spaces, ASCII-only names, `{name:Type}` substitutions, the ternary `?`, `\G`, mutations inside ALTER, and the
// statements and calls that reach outside the server, which are `unknown`.

/**
 * Table functions, table engines and dictionary sources that reach outside the server: a call of one anywhere, or one
 * named after `ENGINE =`, makes the statement `unknown`. `numbers`, `zeros`, `generateRandom`, `values`, `format`,
 * `input`, `merge`, `view`, `null`, `loop` and `dictionary` stay local. A name this misses still reads at `readonly =
 * 2`, and the driver and MCP refuse the server's own list and prefixes on read-only sessions (§2.11).
 */
const OUTSIDE_CALLS = [
  'URL',
  'URLCLUSTER',
  'S3',
  'S3CLUSTER',
  'GCS',
  'OSS',
  'COSN',
  'AZUREBLOBSTORAGE',
  'AZUREBLOBSTORAGECLUSTER',
  'HDFS',
  'HDFSCLUSTER',
  'FILE',
  'FILECLUSTER',
  'REMOTE',
  'REMOTESECURE',
  'CLUSTER',
  'CLUSTERALLREPLICAS',
  'MYSQL',
  'POSTGRESQL',
  'MONGODB',
  'REDIS',
  'SQLITE',
  'JDBC',
  'ODBC',
  'EXECUTABLE',
  'EXECUTABLEPOOL',
  'DELTALAKE',
  'DELTALAKECLUSTER',
  'HUDI',
  'HUDICLUSTER',
  'ICEBERG',
  'ICEBERGS3',
  'ICEBERGAZURE',
  'ICEBERGHDFS',
  'ICEBERGLOCAL',
  'ICEBERGCLUSTER',
  'PAIMON',
  'ARROWFLIGHT',
  'KAFKA',
  'NATS',
  'RABBITMQ',
  'HTTP',
  'YTSAURUS',
];

export const rules: DialectRules = {
  ...generic,
  dialect: 'clickhouse',
  identifierQuote: '`',
  backtickIdentifiers: true,
  backslashEscapes: true,
  identifierEscapes: true,
  nestedComments: true,
  hashComments: true,
  hashCommentNeedsSpace: true,
  slashComments: true,
  heredocs: true,
  dollarNames: true,
  unicodeQuotes: true,
  asciiWords: true,
  // ClickHouse's whitespace outside quotes (skipWhitespacesUTF8): JavaScript's `\s` misses U+0085, U+180E,
  // U+200B–U+200D and U+2060, and takes U+1680, which ClickHouse reads as an error.
  extraSpaces: '\u0085 ᠎           ​‌‍' + '    ⁠　﻿',
  // `:` is a token of its own (`{x:UInt8}`, `a ? b : c`), so the lexer reads no `:name`; findParameters finds one
  // outside substitutions and ternaries.
  namedParameterPrefixes: '',
  questionMarkOperator: true,
  ternaryColon: true,
  substitutions: true,
  splitOnVerticalDelimiter: true,
  // `INTO OUTFILE`; INSERT INTO is not a query.
  selectInto: 'unknown',
  extraQueryStarts: new Set(['EXISTS', 'CHECK']),
  withIsQuery: true,
  // ClickHouse's EXPLAIN never runs the statement; what it holds is still checked for outside calls (schema inference
  // reads a `url()`).
  explainAnalyzeRuns: false,
  extraDdl: new Map([
    ['DETACH', ['drop']],
    ['ATTACH', []],
    ['EXCHANGE', []],
    ['UNDROP', []],
    ['MOVE', []],
  ]),
  unknownStarts: new Set(['SYSTEM', 'KILL', 'OPTIMIZE', 'BACKUP', 'RESTORE', 'WATCH']),
  outsideWords: new Map([
    ['ALTER', new Set(['FREEZE', 'UNFREEZE', 'FETCH', 'DISK', 'VOLUME'])],
    ['ATTACH', new Set(['FROM'])],
  ]),
  // A file named on the client, and INSERT INTO [TABLE] FUNCTION, which writes through a table function.
  outsidePhrases: [
    ['INTO', 'OUTFILE'],
    ['FROM', 'INFILE'],
    ['INTO', 'FUNCTION'],
    ['TABLE', 'FUNCTION'],
  ],
  alterMutations: true,
  alterDrops: [
    ['CLEAR', 'COLUMN'],
    ['CLEAR', 'INDEX'],
    ['DETACH', 'PARTITION'],
    ['DETACH', 'PART'],
    ['REPLACE', 'PARTITION'],
    ['MOVE', 'PARTITION'],
    ['MOVE', 'PART'],
    ['MODIFY', 'TTL'],
    ['MATERIALIZE', 'TTL'],
  ],
  whereEnds: new Set(['SETTINGS']),
  sideEffectFunctions: new Set(OUTSIDE_CALLS),
  setDefaultRole: true,
  readOnlySettings: new Set(['READONLY']),
  // Nothing runs in the core's process: no statement opens a file there.
  fileStatements: [],
  // Backslashes always escape.
  settingsDecideBackslash: false,
  // The connection picks the database.
  startupRefusesUse: true,
  formatter: clickhouse,
};
