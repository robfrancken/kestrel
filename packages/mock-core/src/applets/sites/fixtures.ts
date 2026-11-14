import type {
  BranchRefs,
  NodeRuntime,
  PackageManager,
  PhpRuntime,
  ServiceKind,
  SiteBranch,
  SiteDetection,
  SitesProjectSection,
} from '@suite/contracts';

import { CONNECTION_IDS } from '#mock-core/fixtures/connections';
import { PROJECT_IDS } from '#mock-core/fixtures/projects';

// The sites applet's fixtures (local sites design §12, "Mock core"): what each fake folder holds for sites.detect, the
// runtimes the fake discovery finds, and the `sites` scenario's sites: a running Laravel site streaming log lines, a
// stopped plain PHP site, a crash-looping site and a running branch site, plus a PHP list with Lerd's wrapper.

export interface FakeSiteFolder {
  kind: 'laravel' | 'php' | 'node';
  docroot: string | null;
  phpConstraint: string | null;
  nodeConstraint: string | null;
  packageManager: PackageManager | null;
  devScript: string | null;
  vite: boolean;
  vendor: boolean;
  nodeModules: boolean;
  env: 'present' | 'exampleOnly' | 'missing';
  /** QUEUE_CONNECTION is set and not sync, so the queue process starts with the site. */
  queue: boolean;
  appUrl: string | null;
  database: { driver: string; host: string | null; port: number | null; loopback: boolean } | null;
  /** Processes that exit right after they start (the crash-looping site). */
  crashes: readonly string[];
  /** .env's APP_KEY is set (the health ladder's appKey rung, §10.4). */
  appKey: boolean;
  /** Migrations `artisan migrate:status` reports as pending. */
  pendingMigrations: number;
  /** Other tools serving the folder (local sites design §10.3); none when absent. */
  managers?: SiteDetection['managers'];
}

const LARAVEL: FakeSiteFolder = {
  kind: 'laravel',
  docroot: 'public',
  phpConstraint: '^8.3',
  nodeConstraint: '>=20',
  packageManager: 'npm',
  devScript: 'vite',
  vite: true,
  vendor: true,
  nodeModules: true,
  env: 'present',
  queue: true,
  appUrl: 'https://shop.test',
  database: { driver: 'mysql', host: '127.0.0.1', port: 3306, loopback: true },
  crashes: [],
  appKey: true,
  pendingMigrations: 2,
};

/** Per fake folder (by root path); any other folder is empty, so its kind is `unknown`. */
export const FAKE_SITE_FOLDERS: Readonly<Record<string, FakeSiteFolder>> = {
  '/Users/dev/Code/shop': { ...LARAVEL, managers: [{ tool: 'herd', url: 'http://shop.test' }] },
  '/Users/dev/Code/blog': {
    ...LARAVEL,
    kind: 'php',
    phpConstraint: '>=8.1',
    nodeConstraint: null,
    packageManager: null,
    devScript: null,
    vite: false,
    nodeModules: false,
    env: 'missing',
    queue: false,
    appUrl: null,
    database: null,
  },
  // vendor/ is missing, so artisan serve dies at once: the crash loop.
  '/Users/dev/Code/api': {
    ...LARAVEL,
    phpConstraint: '^8.2',
    vite: false,
    devScript: null,
    packageManager: null,
    nodeModules: false,
    vendor: false,
    queue: false,
    appUrl: 'http://localhost',
    database: { driver: 'pgsql', host: 'db.internal.example.com', port: 5432, loopback: false },
    crashes: ['web'],
    appKey: false,
    pendingMigrations: 0,
  },
  '/Users/dev/Code/site': {
    ...LARAVEL,
    kind: 'node',
    docroot: null,
    phpConstraint: null,
    nodeConstraint: '^22',
    packageManager: 'pnpm',
    devScript: 'astro dev',
    vite: false,
    vendor: false,
    queue: false,
    appUrl: null,
    database: null,
  },
};

/** What fake discovery finds in the `sites` scenario: two usable PHPs and Lerd's container wrapper. */
export const SITES_PHP: readonly PhpRuntime[] = [
  { binary: '/opt/homebrew/bin/php', version: '8.4.3', source: 'homebrew', wrapper: null, usable: true },
  { binary: '/opt/local/bin/php83', version: '8.3.12', source: 'macports', wrapper: null, usable: true },
  {
    binary: '/Users/dev/.local/share/lerd/bin/php',
    version: '8.4.1',
    source: 'path',
    wrapper: 'lerd',
    usable: false,
  },
];

/** Every other scenario: the one PHP the code applet's fake detector finds. */
export const DEFAULT_PHP: readonly PhpRuntime[] = [
  { binary: '/opt/homebrew/bin/php', version: '8.3.12', source: 'homebrew', wrapper: null, usable: true },
];

export const FAKE_NODE: readonly NodeRuntime[] = [
  { binary: '/opt/homebrew/bin/node', version: '22.11.0', source: 'homebrew', wrapper: null, usable: true },
];

export const SITE_IDS = {
  shop: '0191f0a0-0000-7000-8000-00000000e001',
  blog: '0191f0a0-0000-7000-8000-00000000e002',
  api: '0191f0a0-0000-7000-8000-00000000e003',
  featureX: '0191f0a0-0000-7000-8000-00000000e004',
};

/** A seeded site: the record, and whether the scenario starts it. */
export interface SeedSite {
  id: string;
  name: string;
  slug: string;
  rootPath: string;
  projectId: string | null;
  environmentKey: string | null;
  branch: SiteBranch | null;
  running: boolean;
}

export const FEATURE_X_BRANCH: SiteBranch = {
  name: 'feature-x',
  slug: 'feature-x',
  ref: 'refs/heads/feature-x',
  head: {
    sha: '3f2a1c0d9e8b7a6f5e4d3c2b1a0f9e8d7c6b5a49',
    subject: 'Add the refunds page',
    fetchedAt: null,
  },
  mainSiteId: SITE_IDS.shop,
  worktreePath: '/Users/dev/Code/shop.worktrees/feature-x',
  // On dev-maria, which counts as local for snapshots (WP 13.19d): its Snapshots restore into it.
  database: {
    engine: 'mariadb',
    name: 'shop_feature_x',
    connectionId: CONNECTION_IDS.devMaria,
    file: null,
    createdBy: 'sites',
  },
  run: { runId: 'branch-seed', step: 'start', state: 'done' },
};

/** Worktrees with uncommitted changes: removing one asks for its branch name typed (local sites design §4.7). */
export const DIRTY_WORKTREES: ReadonlySet<string> = new Set([FEATURE_X_BRANCH.worktreePath]);

/**
 * The fake repositories' branches for sites.branches.refs (by root path), most recent commit first; any other folder
 * isn't a git repository.
 */
export const FAKE_BRANCH_REFS: Readonly<Record<string, BranchRefs>> = {
  '/Users/dev/Code/shop': {
    local: ['feature-x', 'main', 'fix/checkout-totals'],
    remote: ['feature-y', 'release/2.4', 'dependabot/npm_and_yarn/vite-6.0.1'],
  },
};

/** The branch site's run log, where each step's output goes (the core's `branch-run.log`, WP 13.7). */
export const BRANCH_RUN_LOG = 'branch-run';
/** An image site's run log (the review of #880). */
export const IMAGE_RUN_LOG = 'image-run';

export const SEED_SITES: readonly SeedSite[] = [
  {
    id: SITE_IDS.shop,
    name: 'shop',
    slug: 'shop',
    rootPath: '/Users/dev/Code/shop',
    projectId: PROJECT_IDS.shop,
    environmentKey: 'local',
    branch: null,
    running: true,
  },
  {
    id: SITE_IDS.featureX,
    name: 'feature-x',
    slug: 'feature-x-shop',
    rootPath: FEATURE_X_BRANCH.worktreePath,
    projectId: PROJECT_IDS.shop,
    environmentKey: 'local',
    branch: FEATURE_X_BRANCH,
    running: true,
  },
  {
    id: SITE_IDS.blog,
    name: 'blog',
    slug: 'blog',
    rootPath: '/Users/dev/Code/blog',
    projectId: null,
    environmentKey: null,
    branch: null,
    running: false,
  },
  {
    id: SITE_IDS.api,
    name: 'api',
    slug: 'api',
    rootPath: '/Users/dev/Code/api',
    projectId: null,
    environmentKey: null,
    branch: null,
    running: true,
  },
];

/** A canned request line per web hit, as artisan serve prints it. */
export const REQUEST_PATHS = ['/', '/orders', '/build/assets/app.js', '/login', '/api/orders?page=2'];

/** What a process that can't find vendor/autoload.php prints before it exits. */
export const CRASH_LINES = [
  'PHP Warning:  require(/Users/dev/Code/api/vendor/autoload.php): Failed to open stream: No such file or directory in /Users/dev/Code/api/artisan on line 10',
  "PHP Fatal error:  Uncaught Error: Failed opening required '/Users/dev/Code/api/vendor/autoload.php' in /Users/dev/Code/api/artisan:10",
];

/** The `sites` section the sites scenario puts in shop's project file (local sites design §4.3): a manual horizon, its
 * compose services and a branch setup step. Its command needs main's box once (§10.1). */
export const SHOP_RECIPE: SitesProjectSection = {
  processes: { horizon: { run: ['{php}', 'artisan', 'horizon'], start: 'manual' } },
  services: { compose: 'compose.yaml', start: ['mysql', 'redis', 'mailpit'] },
  branch: { setup: [['{php}', 'artisan', 'storage:link']] },
};

export interface FakeComposeService {
  name: string;
  image: string;
  ports: readonly { published: number; target: number }[];
}

/** The compose files the fake folders hold (by root path): shop's publishes its ports on every interface, as Sail's do. */
export const FAKE_COMPOSE: Readonly<
  Record<string, { file: string; sail: boolean; services: readonly FakeComposeService[] }>
> = {
  '/Users/dev/Code/shop': {
    file: 'compose.yaml',
    sail: false,
    services: [
      { name: 'mysql', image: 'mysql:8.4', ports: [{ published: 3306, target: 3306 }] },
      { name: 'redis', image: 'redis:8', ports: [{ published: 6379, target: 6379 }] },
      {
        name: 'mailpit',
        image: 'axllent/mailpit:v1',
        ports: [
          { published: 1025, target: 1025 },
          { published: 8025, target: 8025 },
        ],
      },
    ],
  },
};

/** What sites.services.add writes per kind (§8): an official image, its container ports and a host port to start from. */
export const GENERATED_SERVICES: Readonly<
  Record<ServiceKind, { image: string; targets: readonly number[]; ui?: number }>
> = {
  mysql: { image: 'mysql:8.4', targets: [3306] },
  postgres: { image: 'postgres:18', targets: [5432] },
  redis: { image: 'redis:8', targets: [6379] },
  // 2.80.0: `ui` is the container's web UI port, which the router fronts unless the user edited the generated file.
  mailpit: { image: 'axllent/mailpit:v1', targets: [1025, 8025], ui: 8025 },
  s3: { image: 'rustfs/rustfs:1.0.5', targets: [9000, 9001], ui: 9001 },
};

/** What `docker compose logs` prints for a service. */
export const SERVICE_LOG_LINES: Readonly<Record<string, readonly string[]>> = {
  mysql: [
    '2026-10-23T09:12:01.402Z [System] [MY-010116] [Server] /usr/sbin/mysqld (mysqld 8.4.3) starting as process 1',
    '2026-10-23T09:12:02.118Z [System] [MY-013576] [InnoDB] InnoDB initialization has started.',
    "2026-10-23T09:12:03.920Z [System] [MY-010931] [Server] /usr/sbin/mysqld: ready for connections. Version: '8.4.3'  port: 3306",
  ],
  redis: [
    '2026-10-23T09:12:01.201Z 1:M 23 Oct 2026 09:12:01.201 * Server initialized',
    '2026-10-23T09:12:01.202Z 1:M 23 Oct 2026 09:12:01.202 * Ready to accept connections tcp',
  ],
  mailpit: [
    '2026-10-23T09:12:01.050Z time="2026/10/23 09:12:01" level=info msg="[smtpd] starting on [::]:1025 (no encryption)"',
    '2026-10-23T09:12:01.051Z time="2026/10/23 09:12:01" level=info msg="[http] starting on [::]:8025"',
  ],
};

/** The Laravel log of a fake Laravel folder: storage/logs/laravel.log (§10.4). */
export const APP_LOG_LINES = [
  '[2026-10-23 09:14:02] local.INFO: Order 1042 paid {"amount":4900}',
  '[2026-10-23 09:14:09] local.WARNING: Slow query (812 ms) on orders',
  '[2026-10-23 09:15:31] local.ERROR: Undefined variable $refund {"exception":"[object] (ErrorException(code: 0): Undefined variable $refund at /Users/dev/Code/shop/app/Http/Controllers/RefundController.php:41)"}',
];

/** What composer install and the package manager print in a fix task (§10.4). */
export const TASK_LINES: Readonly<Record<string, readonly string[]>> = {
  'task-vendor': [
    'Installing dependencies from lock file (including require-dev)',
    'Package operations: 112 installs, 0 updates, 0 removals',
    'Generating optimized autoload files',
  ],
  'task-packages': ['added 214 packages, and audited 215 packages in 4s', 'found 0 vulnerabilities'],
  'task-env': ['Copied .env.example to .env', 'INFO  Application key set successfully.'],
};
