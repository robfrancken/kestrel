import type {
  CodeRecordedLevel,
  CodeRunEvent,
  CodeStatusCode,
  CodeValueNode,
  CodeWrite,
} from '@suite/contracts';

import { quoteIdentifier, type MockEngine } from '#mock-core/fixtures/engines';
import { FAKE_PHP } from './fixtures';

// The script a mock run plays, picked from the code's text so tests and dev:web can show every event kind
// deterministically (C3 plan, Task 3 table; C7 plan, Tasks 1–2). The first match wins. Each query carries the facts
// of the run's environment's linked database connection and is quoted in its dialect (query-lens design §3.2).

export type CannedStep = { delayMs: number; event: CodeRunEvent } | { delayMs: number; wait: 'forever' };

/** What the loader reports about the run's Laravel connection. */
export interface QueryFacts {
  /** Laravel's connection name. */
  connection: string;
  /** Laravel's driver name: sqlite, mysql, mariadb or pgsql. */
  driver: string;
  /** The connection's database (a file path for SQLite); null when unknown. */
  database: string | null;
}

export interface CannedContext {
  laravel: boolean;
  level: CodeRecordedLevel;
  /**
   * Whether a Dry run without the app's database layer goes ahead with nothing to roll back instead of failing closed:
   * only for the old rollback flag outside a Project (the core's loaderOptionsFor, §5.1).
   */
  rollbackOptional: boolean;
  /** A pre-run failure from the scenario or the target: the run plays only this status. */
  failure: { code: CodeStatusCode; detail?: string } | null;
  /** The scratchpad's name, for `code://<name>` in exceptions and origins. */
  name: string;
  facts: QueryFacts;
  /** The pause before each step, in ms. */
  delay: () => number;
}

export const PHP_VERSION = FAKE_PHP[0]!.version;

const RETURN_INT = /^\s*(?:<\?php\s*)?return\s+(-?\d+)\s*;\s*$/;
const THROW = /throw\s+new\s+\\?([A-Za-z_][\w\\]*)\s*\(\s*(?:'([^']*)'|"([^"]*)")/;
const SLEEP = /\bsleep\s*\(/;
const ECHO = /\b(?:echo|print)\b/;
const STRING_LITERAL = /'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g;
const EACH = /->each\(/;
const REPORTS = /\bReports::/;
const MISSING_TABLE = /\bmissing_table\b/;
const COMMIT = /\bDB::commit\b/i;
const TRUNCATE = /::truncate\(/;
/** The calls that make a canned run write (C7 plan, Task 2), in the order they appear. */
const WRITE_CALL = /->delete\(\)|->update\(|::create\(|->insert\(|::truncate\(/;
const DB_TABLE = /\bDB::table\(\s*['"]([^'"]+)['"]/;
const MODEL = /\b([A-Z]\w*)::/g;
/** A dry run whose code holds this comment drifts: its Apply makes other changes than it did. */
const DRIFT = '// drift';

const DOUBLE_QUOTED_ESCAPES: Record<string, string> = {
  n: '\n',
  t: '\t',
  r: '\r',
  '"': '"',
  '\\': '\\',
  $: '$',
};

/** The text PHP would echo for the code's string literals (single quotes keep everything but \' and \\). */
function echoedText(code: string): string {
  return [...code.matchAll(STRING_LITERAL)]
    .map(([, single, double]) =>
      single !== undefined
        ? single.replace(/\\(['\\])/g, '$1')
        : (double ?? '').replace(/\\(.)/g, (whole, c: string) => DOUBLE_QUOTED_ESCAPES[c] ?? whole),
    )
    .join('');
}

/** The 1-based line of `index` in `code`. */
const lineAt = (code: string, index: number): number => code.slice(0, index).split('\n').length;

const isMysqlDriver = (driver: string): boolean => driver === 'mysql' || driver === 'mariadb';

/** An identifier quoted as Laravel's grammar for the driver quotes it (the dialect's quoting, quotes doubled). */
const quoter = (driver: string) => {
  const engine: MockEngine = driver === 'pgsql' ? 'postgres' : isMysqlDriver(driver) ? 'mysql' : 'sqlite';
  return (...names: string[]): string => names.map((name) => quoteIdentifier(engine, name)).join('.');
};

const VENDOR_FRAME = {
  file: 'vendor/laravel/framework/src/Illuminate/Container/BoundMethod.php',
  line: 36,
  call: 'Illuminate\\Container\\BoundMethod::Illuminate\\Container\\{closure}',
  vendor: true,
};

function exception(code: string, match: RegExpExecArray, name: string): CodeRunEvent {
  const line = lineAt(code, match.index);
  const file = `code://${name}`;
  const className = match[1]!.replace(/^\\/, '');
  return {
    type: 'exception',
    class: className,
    message: match[2] ?? match[3] ?? '',
    code: '0',
    file,
    line,
    trace: [{ file, line, call: '{main}', vendor: false }, VENDOR_FRAME],
    previous: [],
  };
}

const str = (value: string): CodeValueNode => ({
  type: 'string',
  value,
  length: value.length,
  truncated: false,
});
const int = (value: number): CodeValueNode => ({ type: 'int', value: String(value) });

function post(id: number, title: string): CodeValueNode {
  return {
    type: 'model',
    class: 'App\\Models\\Post',
    id: 200 + id,
    key: id,
    exists: true,
    attributes: [
      { key: 'id', value: int(id) },
      { key: 'user_id', value: int(42) },
      { key: 'title', value: str(title) },
    ],
    relations: [],
    truncated: false,
  };
}

/** App\Models\User #42 with its posts: the showcase's result, its password hidden as Laravel's $hidden says. */
const USER: CodeValueNode = {
  type: 'model',
  class: 'App\\Models\\User',
  id: 101,
  key: 42,
  exists: true,
  hidden: ['password'],
  attributes: [
    { key: 'id', value: int(42) },
    { key: 'name', value: str('Ada Lovelace') },
    { key: 'email', value: str('ada@example.com') },
    // A fake bcrypt hash: getAttributes() returns hidden attributes too.
    { key: 'password', value: str('$2y$12$4Zq0mH1dQe7fM3kq9vLr8uYxN2bC6sT1pW5aJ0gK8hD3eF7iL9oVm') },
    {
      key: 'created_at',
      value: {
        type: 'date',
        class: 'Illuminate\\Support\\Carbon',
        iso: '2026-09-30T08:15:00+00:00',
        timezone: 'UTC',
      },
    },
  ],
  relations: [
    {
      key: 'posts',
      value: {
        type: 'collection',
        class: 'Illuminate\\Database\\Eloquent\\Collection',
        id: 150,
        count: 3,
        items: [
          { key: 0, value: post(7, 'Notes on the Analytical Engine') },
          { key: 1, value: post(9, 'On Bernoulli numbers') },
          { key: 2, value: post(12, 'A sketch of the engine') },
        ],
        truncated: false,
      },
    },
  ],
  truncated: false,
};

type Query = Extract<CodeRunEvent, { type: 'query' }>;

/** A read the scratchpad's line `line` made. */
function query(
  facts: QueryFacts,
  sql: string,
  bindings: Query['bindings'],
  timeMs: number,
  origin: { file: string; line: number },
  scratchpadLine: number,
): Query {
  return { type: 'query', sql, bindings, timeMs, ...facts, origin, scratchpadLine, rows: null };
}

/**
 * C3's showcase, its SQL unchanged (the renderer's tests pin it) and with the facts of the run's connection added.
 */
function showcase(ctx: CannedContext): CodeRunEvent[] {
  const origin = { file: `code://${ctx.name}`, line: 1 };
  return [
    query(ctx.facts, 'select * from `users` order by `created_at` desc limit 1', [], 1.42, origin, 1),
    query(ctx.facts, 'select * from `posts` where `posts`.`user_id` in (?)', [42], 0.87, origin, 1),
    query(
      ctx.facts,
      'select count(*) as aggregate from `orders` where `user_id` = ? and `total` > ?',
      [42, 100],
      0.65,
      origin,
      1,
    ),
    {
      type: 'dump',
      node: {
        type: 'array',
        count: 2,
        list: false,
        items: [
          { key: 'orders', value: int(3) },
          { key: 'active', value: { type: 'bool', value: true } },
        ],
        truncated: false,
      },
    },
    { type: 'output', stream: 'stdout', text: 'Loaded 1 user\n' },
    { type: 'result', node: structuredClone(USER) },
  ];
}

/** Review Focus 1: one users select and a lazy posts load per user, 2 ms in all. */
function nPlusOne(code: string, index: number, ctx: CannedContext): CodeRunEvent[] {
  const q = quoter(ctx.facts.driver);
  const line = lineAt(code, index);
  const origin = { file: `code://${ctx.name}`, line };
  const posts = `select * from ${q('posts')} where ${q('posts', 'user_id')} = ? and ${q('posts', 'user_id')} is not null`;
  return [
    query(ctx.facts, `select * from ${q('users')}`, [], 0.5, origin, line),
    ...[1, 2, 3].map((id) => query(ctx.facts, posts, [id], 0.5, origin, line)),
    { type: 'result', node: { type: 'null' } },
  ];
}

/** A query an app file makes, slow enough for the lens's default threshold. */
function report(code: string, index: number, ctx: CannedContext): CodeRunEvent[] {
  const q = quoter(ctx.facts.driver);
  const sql = `select count(*) as aggregate from ${q('users')} where ${q('status')} = ?`;
  const origin = { file: 'app/Support/Reports.php', line: 14 };
  return [
    query(ctx.facts, sql, ['active'], 250, origin, lineAt(code, index)),
    { type: 'result', node: int(2) },
  ];
}

/** Laravel's QueryException for a statement the database refused, with the statement (hand-off #2). */
function queryException(
  code: string,
  index: number,
  ctx: CannedContext,
  failure: { state: string; reason: string },
  statement: { sql: string; bindings: Query['bindings']; inlined: string },
): CodeRunEvent {
  const line = lineAt(code, index);
  const { connection, driver, database } = ctx.facts;
  return {
    type: 'exception',
    class: 'Illuminate\\Database\\QueryException',
    message: `SQLSTATE[${failure.state}]: ${failure.reason} (Connection: ${connection}, SQL: ${statement.inlined})`,
    code: failure.state,
    file: 'vendor/laravel/framework/src/Illuminate/Database/Connection.php',
    line: 825,
    trace: [
      {
        file: 'vendor/laravel/framework/src/Illuminate/Database/Connection.php',
        line: 779,
        call: 'Illuminate\\Database\\Connection->runQueryCallback',
        vendor: true,
      },
      { file: `code://${ctx.name}`, line, call: '{main}', vendor: false },
    ],
    previous: [],
    query: { sql: statement.sql, bindings: statement.bindings, connection, driver, database },
  };
}

const MISSING_TABLE_ERRORS: Record<string, { state: string; reason: string }> = {
  sqlite: { state: 'HY000', reason: 'General error: 1 no such table: missing_table' },
  mysql: {
    state: '42S02',
    reason: "Base table or view not found: 1146 Table 'shop.missing_table' doesn't exist",
  },
  pgsql: { state: '42P01', reason: 'Undefined table: 7 ERROR:  relation "missing_table" does not exist' },
};

function missingTable(code: string, index: number, ctx: CannedContext): CodeRunEvent[] {
  const failure =
    MISSING_TABLE_ERRORS[isMysqlDriver(ctx.facts.driver) ? 'mysql' : ctx.facts.driver] ??
    MISSING_TABLE_ERRORS['sqlite']!;
  return [
    queryException(code, index, ctx, failure, {
      sql: 'select * from missing_table where id = ?',
      bindings: [5],
      inlined: 'select * from missing_table where id = 5',
    }),
  ];
}

/** `User` → `users`, `OrderItem` → `order_items`, `Category` → `categories`: Laravel's default table names. */
function tableOf(model: string): string {
  const snake = model.replace(/(?<=[a-z0-9])([A-Z])/g, '_$1').toLowerCase();
  if (/[^aeiou]y$/.test(snake)) return `${snake.slice(0, -1)}ies`;
  return /(?:s|x|z|ch|sh)$/.test(snake) ? `${snake}es` : `${snake}s`;
}

interface CannedWrite {
  index: number;
  statement: { sql: string; bindings: Query['bindings']; inlined: string };
  item: CodeWrite;
}

/** The write the code makes, if it makes one: one row of the table its first model names. */
function cannedWrite(code: string, ctx: CannedContext): CannedWrite | null {
  const call = WRITE_CALL.exec(code);
  if (!call) return null;
  const model = [...code.matchAll(MODEL)].find((m) => m[1] !== 'DB')?.[1];
  const table = DB_TABLE.exec(code)?.[1] ?? (model === undefined ? 'records' : tableOf(model));
  const q = quoter(ctx.facts.driver);
  const keyword = call[0];
  const at = (
    operation: CodeWrite['operation'],
    sql: string,
    bindings: Query['bindings'],
    inlined: string,
  ): CannedWrite => ({
    index: call.index,
    statement: { sql, bindings, inlined },
    item: { connection: ctx.facts.connection, operation, table, statements: 1, rows: 1 },
  });
  if (keyword === '->delete()')
    return at(
      'delete',
      `delete from ${q(table)} where ${q('id')} = ?`,
      [1],
      `delete from ${q(table)} where ${q('id')} = 1`,
    );
  if (keyword === '->update(')
    return at(
      'update',
      `update ${q(table)} set ${q('updated_at')} = ? where ${q('id')} = ?`,
      ['2026-10-19 09:00:00', 1],
      `update ${q(table)} set ${q('updated_at')} = '2026-10-19 09:00:00' where ${q('id')} = 1`,
    );
  if (keyword === '::truncate(') {
    // Laravel's SQLite grammar truncates with a delete, which the loader counts as one.
    if (ctx.facts.driver === 'sqlite')
      return at('delete', `delete from ${q(table)}`, [], `delete from ${q(table)}`);
    const sql =
      ctx.facts.driver === 'pgsql'
        ? `truncate ${q(table)} restart identity cascade`
        : `truncate table ${q(table)}`;
    return at('truncate', sql, [], sql);
  }
  return at(
    'insert',
    `insert into ${q(table)} (${q('name')}) values (?)`,
    ['Ada'],
    `insert into ${q(table)} (${q('name')}) values ('Ada')`,
  );
}

/** What the write streams in a level that lets it reach the database: its query, with the rows it changed. */
function writeQuery(code: string, write: CannedWrite, ctx: CannedContext, rows: number): Query {
  const line = lineAt(code, write.index);
  return {
    type: 'query',
    ...write.statement,
    timeMs: 1.2,
    ...ctx.facts,
    origin: { file: `code://${ctx.name}`, line },
    scratchpadLine: line,
    rows,
  };
}

/** The body of a run in a level that guards its transaction, for code the guard refuses (§5.3). */
function blocked(code: string, ctx: CannedContext): CodeRunEvent[] | null {
  const commit = COMMIT.exec(code);
  // MySQL and MariaDB commit implicitly on TRUNCATE, so the guard refuses it before it runs.
  const truncate = isMysqlDriver(ctx.facts.driver) ? TRUNCATE.exec(code) : null;
  const found = commit ?? truncate;
  if (!found) return null;
  const keywords = commit ? 'COMMIT' : 'TRUNCATE TABLE';
  const line = lineAt(code, found.index);
  const file = `code://${ctx.name}`;
  return [
    { type: 'status', code: 'statementBlocked', detail: keywords },
    {
      type: 'exception',
      class: 'SuiteCode\\ProtectionException',
      message: `${keywords} was refused: it would end the run's protection`,
      code: '0',
      file,
      line,
      trace: [{ file, line, call: '{main}', vendor: false }, VENDOR_FRAME],
      previous: [],
    },
  ];
}

type Body = { events: CodeRunEvent[]; writes: CodeWrite[] } | 'forever';

/** What the code's run streams after `status started`, and the writes it made. */
function body(code: string, ctx: CannedContext): Body {
  const plain = (events: CodeRunEvent[]): Body => ({ events, writes: [] });
  const guarded = ctx.laravel && ctx.level !== 'write' ? blocked(code, ctx) : null;
  if (guarded) return plain(guarded);
  const each = EACH.exec(code);
  if (each) return plain(nPlusOne(code, each.index, ctx));
  const reports = REPORTS.exec(code);
  if (reports) return plain(report(code, reports.index, ctx));
  const missing = MISSING_TABLE.exec(code);
  if (missing) return plain(missingTable(code, missing.index, ctx));
  const integer = RETURN_INT.exec(code);
  if (integer)
    return plain([{ type: 'result', node: { type: 'int', value: BigInt(integer[1]!).toString() } }]);
  const thrown = THROW.exec(code);
  if (thrown) return plain([exception(code, thrown, ctx.name)]);
  if (SLEEP.test(code)) return 'forever';
  if (ECHO.test(code)) return plain([{ type: 'output', stream: 'stdout', text: echoedText(code) }]);
  const write = ctx.laravel ? cannedWrite(code, ctx) : null;
  if (!write) return plain(showcase(ctx));
  if (ctx.level === 'readOnly')
    return plain([
      { type: 'status', code: 'readOnlyBlocked', detail: ctx.facts.connection },
      queryException(
        code,
        write.index,
        ctx,
        { state: '25006', reason: 'Read only sql transaction: cannot write in a read-only transaction' },
        write.statement,
      ),
    ]);
  const rows = ctx.level === 'apply' && code.includes(DRIFT) ? 2 : 1;
  return { events: [writeQuery(code, write, ctx, rows)], writes: [{ ...write.item, rows }] };
}

/** The statuses after the body: the level's outcome for the transaction, and the writes summary (§5.4). */
function ending(code: string, ctx: CannedContext, writes: CodeWrite[]): CodeRunEvent[] {
  if (!ctx.laravel) return [];
  const summary: CodeRunEvent = { type: 'writes', items: writes };
  switch (ctx.level) {
    case 'readOnly':
      return [{ type: 'status', code: 'rolledBack' }];
    case 'dryRun':
      return [summary, { type: 'status', code: 'rolledBack' }];
    case 'write':
      return [summary];
    case 'apply':
      return code.includes(DRIFT)
        ? [summary, { type: 'status', code: 'applyMismatch' }]
        : [
            summary,
            {
              type: 'status',
              code: 'applied',
              detail: [...new Set(writes.map((w) => w.connection))].join(','),
            },
          ];
  }
}

export function cannedRun(code: string, ctx: CannedContext): CannedStep[] {
  const step = (event: CodeRunEvent): CannedStep => ({ delayMs: ctx.delay(), event });
  if (ctx.failure) return [step({ type: 'status', ...ctx.failure })];
  const started = step({ type: 'status', code: 'started', detail: PHP_VERSION });
  // Read-only and Dry run need the app's database layer: plain PHP fails closed before the code runs (§5.1), except a
  // Dry run whose rollback is optional, which says so and goes ahead.
  if (ctx.level === 'readOnly' && !ctx.laravel)
    return [started, step({ type: 'status', code: 'readOnlyUnavailable' })];
  const unavailable =
    ctx.level === 'dryRun' && !ctx.laravel ? [step({ type: 'status', code: 'rollbackUnavailable' })] : [];
  if (unavailable.length > 0 && !ctx.rollbackOptional) return [started, ...unavailable];
  const played = body(code, ctx);
  if (played === 'forever') return [started, ...unavailable, { delayMs: ctx.delay(), wait: 'forever' }];
  const events = [
    ...played.events,
    ...ending(code, ctx, played.writes),
    { type: 'status', code: 'complete' } as const,
  ];
  return [started, ...unavailable, ...events.map(step)];
}
