import type { CodeRunEvent, CodeStatusCode, CodeValueNode } from '@suite/contracts';

import { FAKE_PHP } from './fixtures';

// The script a mock run plays, picked from the code's text so tests and dev:web can show every event kind
// deterministically (C3 plan, Task 3 table). The first match wins.

export type CannedStep = { delayMs: number; event: CodeRunEvent } | { delayMs: number; wait: 'forever' };

export interface CannedContext {
  laravel: boolean;
  rollback: boolean;
  /** A pre-run failure from the scenario or the target: the run plays only this status. */
  failure: { code: CodeStatusCode; detail?: string } | null;
  /** The scratchpad's name, for `code://<name>` in exceptions. */
  name: string;
  /** The pause before each step, in ms. */
  delay: () => number;
}

export const PHP_VERSION = FAKE_PHP[0]!.version;

const RETURN_INT = /^\s*(?:<\?php\s*)?return\s+(-?\d+)\s*;\s*$/;
const THROW = /throw\s+new\s+\\?([A-Za-z_][\w\\]*)\s*\(\s*(?:'([^']*)'|"([^"]*)")/;
const SLEEP = /\bsleep\s*\(/;
const ECHO = /\b(?:echo|print)\b/;
const STRING_LITERAL = /'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g;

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

function exception(code: string, match: RegExpExecArray, name: string): CodeRunEvent {
  const line = code.slice(0, match.index).split('\n').length;
  const file = `code://${name}`;
  const className = match[1]!.replace(/^\\/, '');
  return {
    type: 'exception',
    class: className,
    message: match[2] ?? match[3] ?? '',
    code: '0',
    file,
    line,
    trace: [
      { file, line, call: '{main}', vendor: false },
      {
        file: 'vendor/laravel/framework/src/Illuminate/Container/BoundMethod.php',
        line: 36,
        call: 'Illuminate\\Container\\BoundMethod::Illuminate\\Container\\{closure}',
        vendor: true,
      },
    ],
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

/** App\Models\User #42 with its posts: the showcase's result. */
const USER: CodeValueNode = {
  type: 'model',
  class: 'App\\Models\\User',
  id: 101,
  key: 42,
  exists: true,
  attributes: [
    { key: 'id', value: int(42) },
    { key: 'name', value: str('Ada Lovelace') },
    { key: 'email', value: str('ada@example.com') },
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

const SHOWCASE: CodeRunEvent[] = [
  {
    type: 'query',
    sql: 'select * from `users` order by `created_at` desc limit 1',
    bindings: [],
    timeMs: 1.42,
    connection: 'mysql',
  },
  {
    type: 'query',
    sql: 'select * from `posts` where `posts`.`user_id` in (?)',
    bindings: [42],
    timeMs: 0.87,
    connection: 'mysql',
  },
  {
    type: 'query',
    sql: 'select count(*) as aggregate from `orders` where `user_id` = ? and `total` > ?',
    bindings: [42, 100],
    timeMs: 0.65,
    connection: 'mysql',
  },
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
  { type: 'result', node: USER },
];

/** What the code's run streams after `status started`, or 'forever' for one that only a cancel or timeout ends. */
function body(code: string, name: string): CodeRunEvent[] | 'forever' {
  const integer = RETURN_INT.exec(code);
  if (integer) return [{ type: 'result', node: { type: 'int', value: BigInt(integer[1]!).toString() } }];
  const thrown = THROW.exec(code);
  if (thrown) return [exception(code, thrown, name)];
  if (SLEEP.test(code)) return 'forever';
  if (ECHO.test(code)) return [{ type: 'output', stream: 'stdout', text: echoedText(code) }];
  return structuredClone(SHOWCASE);
}

export function cannedRun(code: string, ctx: CannedContext): CannedStep[] {
  const step = (event: CodeRunEvent): CannedStep => ({ delayMs: ctx.delay(), event });
  if (ctx.failure) return [step({ type: 'status', ...ctx.failure })];
  const started = step({ type: 'status', code: 'started', detail: PHP_VERSION });
  const events = body(code, ctx.name);
  if (events === 'forever') return [started, { delayMs: ctx.delay(), wait: 'forever' }];
  const ending: CodeRunEvent[] = ctx.rollback
    ? [{ type: 'status', code: ctx.laravel ? 'rolledBack' : 'rollbackUnavailable' }]
    : [];
  return [started, ...[...events, ...ending, { type: 'status', code: 'complete' } as const].map(step)];
}
