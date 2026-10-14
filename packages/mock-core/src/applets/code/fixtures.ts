import type { CodeScratchpad } from '@suite/contracts';

import { PROJECT_IDS } from '#mock-core/fixtures/projects';
import type { MockState } from '#mock-core/runtime/state';
import { linkScratchpad } from './scratchpads';

// The code applet's fixtures (run-code design §7 "Mock core"): the PHP the fake detector finds, what each fake folder
// holds for code.detect, code.classNames and the shared list, and the `code` scenario's scratchpads.

export interface FakePhp {
  binary: string;
  version: string;
}

export const FAKE_PHP: readonly FakePhp[] = [{ binary: '/opt/homebrew/bin/php', version: '8.3.12' }];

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
