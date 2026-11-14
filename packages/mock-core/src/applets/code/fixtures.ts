import type { CodePhpRuntime, CodeRunEvent, CodeScratchpad, CodeWrite } from '@suite/contracts';

import { PROJECT_IDS } from '#mock-core/fixtures/projects';
import type { MockState } from '#mock-core/runtime/state';
import type { RunRecord } from './apply';
import { keepRun, storedRecord } from './history';
import { linkScratchpad } from './scratchpads';
import { timelineEntry } from './timeline';

// The code applet's fixtures (run-code design §7 "Mock core"): the PHP the fake detector finds, what each fake folder
// holds for code.detect, code.classNames and the shared list, and the `code` scenario's scratchpads, run history and
// timeline entries (query-lens C7 plan, Task 4).

export interface FakePhp {
  binary: string;
  version: string;
}

/** The fake home folder: the one Lerd's container shares, at the same path. */
export const FAKE_HOME = '/Users/dev';

/** Lerd's `php` wrapper (2.77.0): it runs code in Lerd's container, which reaches only folders under FAKE_HOME. */
export const FAKE_LERD_PHP = `${FAKE_HOME}/.local/share/lerd/bin/php`;

export const FAKE_PHP: readonly FakePhp[] = [
  { binary: '/opt/homebrew/bin/php', version: '8.3.12' },
  // Read through the wrapper, in its container.
  { binary: FAKE_LERD_PHP, version: '8.4.15' },
];

/** code.runtimes (2.77.0): Homebrew's PHP, which serves and runs code, and Lerd's wrapper, which only runs code. */
export const FAKE_CODE_RUNTIMES: readonly CodePhpRuntime[] = [
  {
    binary: '/opt/homebrew/bin/php',
    version: '8.3.12',
    source: 'homebrew',
    wrapper: null,
    usable: true,
    runsCode: true,
  },
  { binary: FAKE_LERD_PHP, version: '', source: 'path', wrapper: 'lerd', usable: false, runsCode: true },
];

export interface FakeCodeFolder {
  laravel: boolean;
  dockerServices: string[];
  classNames: string[];
  shared: Array<{ fileName: string; code: string }>;
}

/** Per fake folder (by root path): what code.detect, code.classNames and the shared list return. */
export const FAKE_CODE_FOLDERS: Readonly<Record<string, FakeCodeFolder>> = {
  '/Users/dev/Code/shop': {
    laravel: true,
    dockerServices: ['laravel.test', 'mysql', 'redis'],
    classNames: [
      'App\\Models\\User',
      'App\\Models\\Order',
      'App\\Models\\Post',
      'App\\Http\\Controllers\\OrderController',
      'App\\Jobs\\SendInvoice',
      'App\\Providers\\AppServiceProvider',
    ],
    shared: [
      {
        fileName: 'top-customers.php',
        code: "User::withSum('orders', 'total')\n    ->orderByDesc('orders_sum_total')\n    ->take(10)\n    ->get();\n",
      },
    ],
  },
  '/Users/dev/Code/blog': { laravel: false, dockerServices: [], classNames: ['Blog\\Post'], shared: [] },
};

export const CODE_SCRATCHPAD_IDS = {
  users: '0191f0a0-0000-7000-8000-00000000d001',
  orders: '0191f0a0-0000-7000-8000-00000000d002',
  scratch: '0191f0a0-0000-7000-8000-00000000d003',
};

const SEEDED_AT = '2026-10-13T09:00:00.000Z';

const SCRATCHPADS: CodeScratchpad[] = [
  {
    id: CODE_SCRATCHPAD_IDS.users,
    name: 'users',
    code: 'User::latest()->first();',
    projectId: PROJECT_IDS.shop,
    environmentKey: 'local',
    createdAt: SEEDED_AT,
    updatedAt: '2026-10-13T09:30:00.000Z',
  },
  {
    id: CODE_SCRATCHPAD_IDS.orders,
    name: 'orders',
    code: "Order::where('total', '>', 100)->get();",
    projectId: PROJECT_IDS.shop,
    environmentKey: 'production',
    createdAt: SEEDED_AT,
    updatedAt: '2026-10-13T09:20:00.000Z',
  },
  {
    id: CODE_SCRATCHPAD_IDS.scratch,
    name: 'scratch',
    code: 'return 2;',
    projectId: null,
    environmentKey: null,
    createdAt: SEEDED_AT,
    updatedAt: '2026-10-13T09:10:00.000Z',
  },
];

/** The fake folders' shared files, as the mock first sees them. */
export function seedSharedFiles(mock: MockState): void {
  for (const [rootPath, folder] of Object.entries(FAKE_CODE_FOLDERS)) {
    if (folder.shared.length === 0) continue;
    mock.codeSharedFiles.set(
      rootPath,
      new Map(folder.shared.map(({ fileName, code }) => [fileName, { code, updatedAt: SEEDED_AT }])),
    );
  }
}

/** The `code` scenario's scratchpads and their code/scratchpad links (after I3's seedProjects). */
export function seedCode(mock: MockState): void {
  for (const scratchpad of SCRATCHPADS) {
    mock.codeScratchpads.set(scratchpad.id, structuredClone(scratchpad));
    linkScratchpad(mock, scratchpad);
  }
}

/** The SHA-256 of each seeded run's code (the seed is synchronous; Web Crypto isn't). */
const SEED_CODE = {
  count: {
    code: 'return User::count();',
    sha256: '35c619776775d1488df8bf6cc71e9d4df456e4f1ba26ce5d9aac04ca69d32102',
  },
  orders: {
    code: "Order::where('total', '>', 100)->get();",
    sha256: '7630010032176b649afdbe364568959d572886802f56a65cfc8bd4e119df1dcc',
  },
  delete: {
    code: "User::where('email', 'linus@example.test')->delete();",
    sha256: '29ce83c3c31a7bd56bab15935f6bf0c269c802a29e90f3b84ba3f1055f84ca95',
  },
} as const;

type SeededRun = Pick<RunRecord, 'runId' | 'level' | 'scratchpadName' | 'events'> &
  Partial<RunRecord> & { code: keyof typeof SEED_CODE; minutesAgo: number };

/** A finished run as the mock would have recorded it in one of shop's environments. */
function seededRun(now: number, environmentKey: 'local' | 'production', run: SeededRun): RunRecord {
  const { code, minutesAgo, ...fields } = run;
  const startedAt = now - minutesAgo * 60_000;
  const local = environmentKey === 'local';
  return {
    params: { code: SEED_CODE[code].code, projectId: PROJECT_IDS.shop, environmentKey },
    applyOf: null,
    scratchpad: null,
    context: { projectId: PROJECT_IDS.shop, environmentKey },
    environment: local
      ? { key: 'local', name: 'Local', tag: 'local' }
      : { key: 'production', name: 'Production', tag: 'production' },
    protectedEnvironment: !local,
    target: {
      label: local
        ? 'shop · Local (docker laravel.test:/var/www/html)'
        : 'shop · Production (server shop-prod:/var/www/shop/current)',
      identity: null,
    },
    approvalId: null,
    lintRules: [],
    applyRiskClass: 'write',
    codeSha256: SEED_CODE[code].sha256,
    previewHash: null,
    startedAt,
    finishedAt: startedAt + 42,
    durationMs: 42,
    outcome: 'ok',
    php: FAKE_PHP[0]!.version,
    writes: null,
    ...fields,
  };
}

const started: CodeRunEvent = { type: 'status', code: 'started', detail: FAKE_PHP[0]!.version };
const complete: CodeRunEvent = { type: 'status', code: 'complete' };
const sqlite = { connection: 'sqlite', driver: 'sqlite', database: '~/Projects/shop/local.sqlite' };
const pgsql = { connection: 'pgsql', driver: 'pgsql', database: 'shop' };
const DELETED: CodeWrite[] = [
  { connection: 'pgsql', operation: 'delete', table: 'users', statements: 1, rows: 1 },
];

/** `return User::count();` in the users scratchpad, which returned `count`. */
function countRun(now: number, runId: string, count: number, minutesAgo: number): RunRecord {
  return seededRun(now, 'local', {
    runId,
    code: 'count',
    minutesAgo,
    level: 'write',
    params: {
      code: SEED_CODE.count.code,
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
      scratchpadId: CODE_SCRATCHPAD_IDS.users,
      level: 'write',
    },
    scratchpad: { source: 'personal', scratchpadId: CODE_SCRATCHPAD_IDS.users },
    scratchpadName: 'users',
    writes: [],
    events: [
      started,
      {
        type: 'query',
        sql: 'select count(*) as aggregate from "users"',
        bindings: [],
        timeMs: 0.4,
        ...sqlite,
        origin: { file: 'code://users', line: 1 },
        scratchpadLine: 1,
        rows: null,
      },
      { type: 'result', node: { type: 'int', value: String(count) } },
      { type: 'writes', items: [] },
      complete,
    ],
  });
}

/** shop / production: a Read-only run, a Dry run of a delete and its Apply, as their finished timeline entries. */
function productionRuns(now: number): RunRecord[] {
  const deleted = (code: 'rolledBack' | 'applied'): CodeRunEvent[] => [
    started,
    {
      type: 'query',
      sql: 'delete from "users" where "email" = ?',
      bindings: ['linus@example.test'],
      timeMs: 1.2,
      ...pgsql,
      origin: { file: 'code://orders', line: 1 },
      scratchpadLine: 1,
      rows: 1,
    },
    { type: 'writes', items: structuredClone(DELETED) },
    code === 'applied' ? { type: 'status', code, detail: 'pgsql' } : { type: 'status', code },
    complete,
  ];
  return [
    seededRun(now, 'production', {
      runId: 'code-run-seed-read',
      code: 'orders',
      minutesAgo: 9,
      level: 'readOnly',
      scratchpadName: 'orders',
      approvalId: 'apr_seed_code_1',
      events: [
        started,
        {
          type: 'query',
          sql: 'select * from "orders" where "total" > ?',
          bindings: [100],
          timeMs: 3.1,
          ...pgsql,
          origin: { file: 'code://orders', line: 1 },
          scratchpadLine: 1,
          rows: null,
        },
        { type: 'status', code: 'rolledBack' },
        complete,
      ],
    }),
    seededRun(now, 'production', {
      runId: 'code-run-seed-dry',
      code: 'delete',
      minutesAgo: 7,
      level: 'dryRun',
      scratchpadName: 'orders',
      approvalId: 'apr_seed_code_2',
      writes: structuredClone(DELETED),
      events: deleted('rolledBack'),
    }),
    seededRun(now, 'production', {
      runId: 'code-run-seed-apply',
      code: 'delete',
      minutesAgo: 5,
      level: 'apply',
      applyOf: 'code-run-seed-dry',
      scratchpadName: 'orders',
      approvalId: 'apr_seed_code_3',
      writes: structuredClone(DELETED),
      events: deleted('applied'),
    }),
  ];
}

/**
 * The `code` scenario's run history (two runs of users, five minutes apart, whose results differ) and shop's three
 * production runs in the timeline. History lives in memory, so every load seeds it; the timeline entries are added
 * once, as storage may already hold them.
 */
export function seedCodeRuns(mock: MockState): void {
  const now = mock.now().getTime();
  if (mock.codeScratchpads.has(CODE_SCRATCHPAD_IDS.users))
    for (const run of [
      countRun(now, 'code-run-seed-users-1', 3, 15),
      countRun(now, 'code-run-seed-users-2', 2, 10),
    ])
      keepRun(mock, run.scratchpad!, storedRecord(mock, run));
  if (!mock.projectRecords.has(PROJECT_IDS.shop)) return;
  productionRuns(now).forEach((run, index) => {
    const id = `tl_seed_code_${index + 1}`;
    const entry = timelineEntry(run);
    if (!entry || mock.timeline.some((row) => row.event.id === id)) return;
    const at = new Date(run.startedAt).toISOString();
    mock.timeline.push({ seq: ++mock.timelineSeq, event: { ...entry, id, at, actor: { kind: 'user' } } });
  });
}
