import type { BranchRefs, NodeRuntime, PackageManager, PhpRuntime, SiteBranch } from '@suite/contracts';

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
};

/** Per fake folder (by root path); any other folder is empty, so its kind is `unknown`. */
export const FAKE_SITE_FOLDERS: Readonly<Record<string, FakeSiteFolder>> = {
  '/Users/dev/Code/shop': LARAVEL,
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
  database: {
    engine: 'mysql',
    name: 'shop_feature_x',
    connectionId: null,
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
