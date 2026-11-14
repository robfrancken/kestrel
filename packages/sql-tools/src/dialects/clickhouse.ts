import { clickhouse } from 'sql-formatter';

import type { DialectRules } from './index';
import { rules as generic } from './generic';

// ClickHouse (WP 5.5): its lexer as src/Parsers/Lexer.cpp reads SQL, and its classification (plan §2.10). The quoting
// and the backslashes in strings came first (PR 1), because driver-api's LEXER_QUOTING copy of them is part of the
// contract; PR 2 adds the rest: nested, `//` and `# ` comments, escapes in quoted names, heredocs, Unicode quotes and
// spaces, ASCII-only names, `{name:Type}` substitutions, the ternary `?`, `\G` and `PARALLEL WITH`, mutations inside
// ALTER, and the statements and calls that reach outside the server, which are `unknown`.

/**
 * Families of table functions, table engines and dictionary sources that reach outside the server, by prefix, so a
 * member a release adds (`icebergS3Cluster`, `deltaLakeLocal`, `s3Queue`) is caught too. A local function with one of
 * these prefixes (`URLHash`, `filesystemAvailable`) is caught as well, which fails closed. The core's MCP and `ai`
 * checks read this list and `OUTSIDE_CALLS` through `sideEffectCalls` (review of #497).
 */
const OUTSIDE_FAMILIES = [
  'ICEBERG',
  'DELTALAKE',
  'HUDI',
  'PAIMON',
  'AZURE',
  'S3',
  'GCS',
  'HDFS',
  'URL',
  'FILE',
  'REMOTE',
  'MYSQL',
  'POSTGRESQL',
  'MONGO',
];

/**
 * The rest of them, by name: a call of one anywhere, or one named after `ENGINE =`, makes the statement `unknown`, as a
 * family's does. `numbers`, `zeros`, `generateRandom`, `values`, `format`, `input`, `merge`, `view`, `null`, `loop` and
 * `dictionary` stay local. A name both lists miss still reads at `readonly = 2`, and on read-only sessions the driver
 * refuses the server's own list too (§2.11).
 */
const OUTSIDE_CALLS = [
  'OSS',
  'COSN',
  'CLUSTER',
  'CLUSTERALLREPLICAS',
  'REDIS',
  'SQLITE',
  'JDBC',
  'ODBC',
  'EXECUTABLE',
  'EXECUTABLEPOOL',
  'ARROWFLIGHT',
  'KAFKA',
  'NATS',
  'RABBITMQ',
  'HTTP',
  'YTSAURUS',
  'HIVE',
  // Engines and dictionary sources that reach other servers.
  'DISTRIBUTED',
  'EXTERNALDISTRIBUTED',
  'MATERIALIZEDPOSTGRESQL',
  'MATERIALIZEDMYSQL',
  'DATALAKECATALOG',
  'CLICKHOUSE',
  'CASSANDRA',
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
  parallelWith: true,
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
  sideEffectPrefixes: OUTSIDE_FAMILIES,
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
