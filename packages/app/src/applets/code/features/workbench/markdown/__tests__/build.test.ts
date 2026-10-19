import { CODE_MARKDOWN_MAX_BYTES, type CodeRunEvent, type CodeRunRecord } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createShellI18n } from '#app/i18n';
import { discoverFeatureLocales } from '#app/shell/registry';
import { markdownFileName, runMarkdown, type MarkdownContext } from '../build';

// Query-lens design §6.3 and the C8b plan's Review Focus 5: the export of a stored run, pinned by golden files, which
// its content can't break (backticks in the code, pipes and newlines in SQL, Unicode), cut with a note past 5 MB. The
// golden files are .txt so the formatter leaves the Markdown in them as the export writes it.

// The catalogs as written, so the golden files never hold a product or applet name.
const i18n = createShellI18n(discoverFeatureLocales(), (text) => text);
const t = i18n.global.t as unknown as MarkdownContext['t'];
const ctx = (patch: Partial<MarkdownContext> = {}): MarkdownContext => ({
  scratchpadName: 'users',
  projectName: 'shop',
  slowMs: 100,
  t,
  ...patch,
});

const sqlite = { connection: 'sqlite', driver: 'sqlite', database: 'local.sqlite' };
const posts = 'select * from "posts" where "posts"."user_id" = ? and "posts"."user_id" is not null';

const EVENTS: CodeRunEvent[] = [
  { type: 'status', code: 'started', detail: '8.3.12' },
  {
    type: 'query',
    sql: 'select * from "users"',
    bindings: [],
    timeMs: 0.5,
    ...sqlite,
    origin: { file: 'code://users', line: 1 },
    scratchpadLine: 1,
  },
  ...[1, 2, 3].map((id): CodeRunEvent => ({
    type: 'query',
    sql: posts,
    bindings: [id],
    timeMs: 0.5,
    ...sqlite,
    origin: { file: 'code://users', line: 1 },
    scratchpadLine: 1,
  })),
  {
    type: 'query',
    sql: "select 'a|b' as pipe,\n  'Zoë 🚀' as name",
    bindings: ['x|y'],
    timeMs: 120,
    ...sqlite,
    origin: { file: 'app/Models/User.php', line: 42 },
  },
  {
    type: 'query',
    sql: 'delete from "users" where "id" = ?',
    bindings: [7],
    timeMs: 1.2,
    ...sqlite,
    origin: null,
    rows: 1,
  },
  { type: 'dump', node: { type: 'string', value: '# not a heading', length: 15, truncated: false } },
  { type: 'output', stream: 'stdout', text: 'Hello ``` world\n' },
  {
    type: 'result',
    node: {
      type: 'model',
      class: 'App\\Models\\User',
      id: 7,
      key: 42,
      exists: true,
      hidden: ['password'],
      attributes: [
        { key: 'name', value: { type: 'string', value: 'Zoë | Ada', length: 10, truncated: false } },
        { key: 'password', value: { type: 'redacted', reason: 'hidden' } },
      ],
      relations: [
        {
          key: 'posts',
          value: {
            type: 'collection',
            class: 'Illuminate\\Database\\Eloquent\\Collection',
            id: 8,
            count: 3,
            items: [{ key: 0, value: { type: 'int', value: '1' } }],
            truncated: true,
          },
        },
      ],
      truncated: false,
    },
  },
  {
    type: 'writes',
    items: [{ connection: 'sqlite', operation: 'delete', table: 'users', statements: 1, rows: 1 }],
  },
  {
    type: 'exception',
    class: 'Illuminate\\Database\\QueryException',
    message: 'boom\n```\n# injected',
    code: 'HY000',
    file: 'code://users',
    line: 3,
    trace: [
      { file: 'vendor/laravel/a.php', line: 1, call: 'A->a', vendor: true },
      { file: 'vendor/laravel/b.php', line: 2, call: 'B->b', vendor: true },
      { file: 'code://users', line: 3, call: '{main}', vendor: false },
    ],
    previous: [{ class: 'PDOException', message: 'no such table', file: null, line: null }],
  },
  { type: 'status', code: 'rolledBack' },
  { type: 'status', code: 'complete' },
];

const RECORD: CodeRunRecord = {
  runId: 'run-1',
  startedAt: '2026-10-19T14:03:05.120Z',
  durationMs: 41,
  outcome: 'exception',
  level: 'dryRun',
  php: '8.3.12',
  projectId: 'shop',
  environment: { key: 'local', name: 'Local', tag: 'local' },
  target: 'docker laravel.test',
  queries: { count: 6, totalMs: 123.2, truncated: false },
  writes: [{ connection: 'sqlite', operation: 'delete', table: 'users', statements: 1, rows: 1 }],
  applyOf: null,
  valuesKept: true,
  codeSha256: '0'.repeat(64),
  code: 'User::all()->each(fn ($u) => $u->posts->count());\n// a fence: ```\nreturn User::find(42);',
  events: EVENTS,
  snapshotTruncated: false,
};

describe('runMarkdown', () => {
  it('builds every section, its content escaped and fenced', async () => {
    const { markdown, truncated } = runMarkdown(RECORD, ctx());
    expect(truncated).toBe(false);
    await expect(markdown).toMatchFileSnapshot('./golden/full.txt');
  });

  it('can’t be broken by its content', () => {
    const { markdown } = runMarkdown(
      RECORD,
      ctx({ scratchpadName: '# <img src=x onerror=1> [x](javascript:1)' }),
    );
    // Backticks inside the code and the output get longer fences.
    expect(markdown).toContain('````php\n');
    expect(markdown).toContain('````text\nHello ``` world\n````');
    // The exception's "```" can't close its fence, so "# injected" stays inside it, never a heading of its own.
    expect(markdown).toContain(
      '````text\nIlluminate\\Database\\QueryException: boom\n```\n# injected\ncode://users:3\n````',
    );
    // The name is text: no tag, no link.
    expect(markdown.split('\n')[0]).toBe(
      '# \\# &lt;img src=x onerror=1&gt; \\[x\\](javascript:1) · 2026-10-19 14:03:05 UTC',
    );
    // Pipes and newlines in a cell keep the table's rows whole.
    expect(markdown).toContain("select 'a\\|b' as pipe,<br>  'Zoë 🚀' as name");
    expect(markdown).toContain('\\["x\\|y"\\]');
  });

  it('exports a run without its values: no result, dumps or output, and says so', async () => {
    const events = EVENTS.flatMap((event): CodeRunEvent[] => {
      if (event.type === 'result' || event.type === 'dump' || event.type === 'output') return [];
      if (event.type === 'query') return [{ ...event, bindings: [] }];
      if (event.type === 'exception') return [{ ...event, message: '' }];
      return [event];
    });
    const { markdown } = runMarkdown({ ...RECORD, valuesKept: false, events }, ctx());
    expect(markdown).toContain('This run’s values weren’t kept');
    expect(markdown).not.toContain('## Result');
    await expect(markdown).toMatchFileSnapshot('./golden/values-not-kept.txt');
  });

  it('cuts a document over 5 MB with a note', () => {
    const big: CodeRunEvent = {
      type: 'output',
      stream: 'stdout',
      text: 'x'.repeat(CODE_MARKDOWN_MAX_BYTES + 10),
    };
    const { markdown, truncated } = runMarkdown({ ...RECORD, events: [...EVENTS, big] }, ctx());
    expect(truncated).toBe(true);
    expect(new TextEncoder().encode(markdown).length).toBeLessThanOrEqual(CODE_MARKDOWN_MAX_BYTES);
    expect(markdown).toContain('## Code');
    expect(markdown.trimEnd().endsWith('The rest was left out: the document reached its 5 MB limit.')).toBe(
      true,
    );
  });

  it('says when the stored run itself was cut', () => {
    expect(runMarkdown({ ...RECORD, snapshotTruncated: true }, ctx()).markdown).toContain(
      'The stored run was cut at its size limit',
    );
  });
});

describe('markdownFileName', () => {
  it('names the file after the scratchpad and the run’s time, without characters file systems refuse', () => {
    expect(markdownFileName('users', '2026-10-19T14:03:05.120Z')).toBe('users-2026-10-19-140305.md');
    expect(markdownFileName('a/b:c*?', '2026-10-19T14:03:05Z')).toBe('a-b-c--2026-10-19-140305.md');
    expect(markdownFileName('', '2026-10-19T14:03:05Z')).toBe('run-2026-10-19-140305.md');
  });
});
