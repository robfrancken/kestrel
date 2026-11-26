import { brand } from '@suite/brand';
import {
  formatDeepLink,
  type ProjectEnvironment,
  type ProjectFacts,
  type ProjectFile,
  type Server,
  type SuiteNotification,
  type TimelineEvent,
} from '@suite/contracts';

import type { ProjectRecord } from '../runtime/projects';
import type { MockState } from '../runtime/state';
import { CONNECTION_IDS } from './connections';

// The folders the mock's fake detector knows (suite integration design §4.6), and the `projects` scenario's Projects,
// links and Server, a few timeline entries for shop and two notifications. shop's project file carries a team floor.

/** What reading a folder's project file found; mirrors the core's ReadResult. */
export type ReadResultLike =
  | { state: 'absent' }
  | { state: 'ok'; file: ProjectFile }
  | { state: 'invalid'; message: string; line: number | null };

export interface FakeFolder {
  rootPath: string;
  facts: ProjectFacts;
  file: ReadResultLike;
}

export const NO_FACTS: ProjectFacts = {
  laravel: false,
  phpConstraint: null,
  nodeEngines: null,
  gitRemote: null,
  defaultBranch: null,
  envDatabase: null,
  php: false,
};

const SHOP_ENVIRONMENTS: ProjectEnvironment[] = [
  { key: 'local', name: 'Local', tag: 'local' },
  { key: 'staging', name: 'Staging', tag: 'staging' },
  { key: 'production', name: 'Production', tag: 'production' },
];

export const FAKE_FOLDERS: readonly FakeFolder[] = [
  {
    rootPath: '/Users/dev/Code/shop',
    facts: {
      laravel: true,
      phpConstraint: '^8.3',
      nodeEngines: '>=20',
      gitRemote: 'git@github.com:example/shop.git',
      defaultBranch: 'main',
      envDatabase: { driver: 'mysql', host: '127.0.0.1', port: 3306, database: 'shop', username: 'shop' },
      php: true,
    },
    file: {
      state: 'ok',
      file: {
        version: 1,
        name: 'shop',
        environments: SHOP_ENVIRONMENTS,
        // Review design §3.3: names the repository the mock's GitHub serves, ahead of the git remote.
        review: { repository: 'github.com/acme/shop' },
        code: {
          environments: {
            local: { target: 'docker', service: 'laravel.test', path: '/var/www/html' },
            production: { target: 'server', path: '/var/www/shop/current' },
          },
        },
        sites: {},
        // The deploy applet's recipe (deploy applet design §3.2): staging overrides the health check.
        deploy: {
          recipe: {
            strategy: 'releases',
            repository: 'git@github.com:example/shop.git',
            php: '8.3',
            keepReleases: 5,
            shared: ['.env', 'storage'],
            build: [
              'composer install --no-dev --prefer-dist --no-interaction --optimize-autoloader',
              'npm ci && npm run build',
            ],
            migrate: { run: 'php artisan migrate --force', preview: 'laravel' },
            beforeSwitch: ['php artisan optimize'],
            afterSwitch: ['php artisan queue:restart'],
            healthCheck: { url: 'https://shop.example.com/up', expectStatus: 200, timeoutSeconds: 30 },
            timeoutMinutes: 30,
            // Deploy Phase 4 plan §3.1.1: two pass on staging's live release, and nothing came in today.
            smoke: {
              checks: [
                {
                  id: 'users',
                  name: 'Users table answers',
                  kind: 'sql',
                  sql: 'select count(*) from users',
                  expect: { op: 'gt', value: 0 },
                },
                {
                  id: 'queue',
                  name: 'Queue connection is set',
                  kind: 'code',
                  code: "return config('queue.default');",
                  expect: 'truthy',
                },
                {
                  id: 'orders-today',
                  name: 'Orders came in today',
                  kind: 'sql',
                  sql: 'select count(*) from orders where created_at >= current_date',
                  expect: { op: 'gt', value: 0 },
                },
              ],
            },
          },
          environments: {
            staging: {
              path: '/var/www/shop-staging',
              branch: 'develop',
              overrides: {
                healthCheck: {
                  url: 'https://staging.shop.example.com/up',
                  expectStatus: 200,
                  timeoutSeconds: 30,
                },
              },
            },
            production: { path: '/var/www/shop', branch: 'main', smokeAfterDeploy: true },
          },
        },
        // A team floor (suite principles §4.3) on classes no applet uses yet, so it shows in Settings without
        // changing what the database or code applets ask.
        safety: { production: { deploy: 'block' }, staging: { provision: 'typed' } },
      },
    },
  },
  {
    rootPath: '/Users/dev/Code/blog',
    facts: {
      ...NO_FACTS,
      phpConstraint: '>=8.1',
      gitRemote: 'git@github.com:example/blog.git',
      defaultBranch: 'main',
      php: true,
    },
    file: { state: 'absent' },
  },
  {
    rootPath: '/Users/dev/Code/broken',
    facts: { ...NO_FACTS, laravel: true, phpConstraint: '^8.2', defaultBranch: 'develop', php: true },
    file: { state: 'invalid', message: "Expected ',' or '}' after property value in JSON", line: 4 },
  },
  {
    rootPath: '/Users/dev/Code/site',
    facts: {
      ...NO_FACTS,
      nodeEngines: '^22',
      gitRemote: 'git@github.com:example/site.git',
      defaultBranch: 'main',
    },
    file: { state: 'absent' },
  },
];

export const PROJECT_IDS = {
  shop: '0191f0a0-0000-7000-8000-00000000b001',
  broken: '0191f0a0-0000-7000-8000-00000000b002',
  oldShop: '0191f0a0-0000-7000-8000-00000000b003',
};

export const SAVED_SERVER_IDS = {
  shopProd: '0191f0a0-0000-7000-8000-00000000c001',
  /** Only in the `deploy` scenario. */
  shopStaging: '0191f0a0-0000-7000-8000-00000000c002',
  /** Only in the `deploy` scenario: the fleet environment's Servers (deploy Phase 2 plan §5.7). */
  web1: '0191f0a0-0000-7000-8000-00000000c101',
  web2: '0191f0a0-0000-7000-8000-00000000c102',
  /**
   * Only in the `deploy` scenario, for provisioning (deploy Phase 3 plan §5.4): a fresh Ubuntu 24.04, one set up by
   * hand, an Ubuntu 22.04, and one whose `user` guard never sees a fresh session.
   */
  fresh1: '0191f0a0-0000-7000-8000-00000000c201',
  half1: '0191f0a0-0000-7000-8000-00000000c202',
  old1: '0191f0a0-0000-7000-8000-00000000c203',
  lockout1: '0191f0a0-0000-7000-8000-00000000c204',
};

const LOCAL_ONLY: ProjectEnvironment[] = [{ key: 'local', name: 'Local', tag: 'local' }];

const SHOP_PROD: Server = {
  id: SAVED_SERVER_IDS.shopProd,
  name: 'shop-prod',
  host: 'shop-prod.example.com',
  port: 22,
  user: 'deploy',
  auth: 'agent',
  keyPath: null,
  jumpHosts: [{ alias: 'bastion-eu', host: null, port: null, user: null, auth: 'agent', keyFile: null }],
  environment: 'production',
  color: null,
  secretPolicy: 'store',
};

const SHOP_STAGING: Server = {
  ...SHOP_PROD,
  id: SAVED_SERVER_IDS.shopStaging,
  name: 'shop-staging',
  host: 'staging.shop.example.com',
  jumpHosts: [],
  environment: 'staging',
};

/**
 * The `projects` scenario: shop (valid file), broken (invalid file) and old-shop (folder gone), plus shop-prod. The
 * `deploy` scenario adds shop-staging, linked to shop's staging.
 */
export function seedProjects(mock: MockState): void {
  const [shop, , broken] = FAKE_FOLDERS as [FakeFolder, FakeFolder, FakeFolder];
  const records: ProjectRecord[] = [
    {
      id: PROJECT_IDS.shop,
      name: 'shop',
      rootPath: shop.rootPath,
      color: '#2563eb',
      environments: structuredClone(SHOP_ENVIRONMENTS),
      detected: structuredClone(shop.facts),
    },
    {
      id: PROJECT_IDS.broken,
      name: 'broken',
      rootPath: broken.rootPath,
      color: null,
      environments: structuredClone(LOCAL_ONLY),
      detected: structuredClone(broken.facts),
    },
    {
      id: PROJECT_IDS.oldShop,
      name: 'old-shop',
      rootPath: '/Users/dev/Code/old-shop',
      color: null,
      environments: structuredClone(LOCAL_ONLY),
      detected: { ...NO_FACTS, laravel: true },
    },
  ];
  for (const record of records) mock.projectRecords.set(record.id, record);
  mock.savedServers.set(SHOP_PROD.id, structuredClone(SHOP_PROD));
  const link = (environmentKey: string, applet: string, kind: string, targetId: string) => ({
    projectId: PROJECT_IDS.shop,
    environmentKey,
    applet,
    kind,
    targetId,
  });
  mock.projectLinks.push(
    link('local', 'database', 'connection', CONNECTION_IDS.localSqlite),
    link('staging', 'database', 'connection', CONNECTION_IDS.stagingShop),
    link('production', 'database', 'connection', CONNECTION_IDS.prodEu),
    link('production', 'shared', 'server', SHOP_PROD.id),
  );
  if (mock.scenario.deploy) {
    mock.savedServers.set(SHOP_STAGING.id, structuredClone(SHOP_STAGING));
    mock.projectLinks.push(link('staging', 'shared', 'server', SHOP_STAGING.id));
  }
  seedTimeline(mock);
}

/** A link that reopens shop's timeline, filtered (suite principles §5.2). */
const timelineLink = (env: string, filter: Record<string, string>): string =>
  formatDeepLink(
    { commandId: 'shell.openTimeline', project: 'shop', env, payload: { filter } },
    brand.executableName,
  );

/** shop's recent timeline (oldest first) and two notifications, one that reopens an entry. */
function seedTimeline(mock: MockState): void {
  const ago = (minutes: number): string => new Date(mock.now().getTime() - minutes * 60_000).toISOString();
  const event = (minutes: number, fields: Partial<TimelineEvent>): TimelineEvent => ({
    id: `tl_seed_${minutes}`,
    projectId: PROJECT_IDS.shop,
    environmentKey: 'production',
    applet: 'database',
    kind: 'approval',
    outcome: 'approved',
    summary: '',
    targetRef: null,
    actor: { kind: 'user' },
    rung: null,
    rungSource: null,
    at: ago(minutes),
    link: null,
    data: {},
    ...fields,
  });
  const events = [
    event(180, {
      environmentKey: 'staging',
      kind: 'structureChange',
      outcome: 'ok',
      summary: 'Changed orders (2 statements)',
      targetRef: CONNECTION_IDS.stagingShop,
      data: { statements: 2 },
    }),
    event(95, {
      summary: "UPDATE orders SET status = 'shipped' WHERE id = 1042",
      rung: 'preview',
      rungSource: 'default',
      targetRef: 'apr_seed_1',
      data: { riskClass: 'write', target: 'prod-eu' },
    }),
    event(40, {
      outcome: 'cancelled',
      summary: 'DROP TABLE sessions',
      rung: 'typed',
      rungSource: 'default',
      targetRef: 'apr_seed_2',
      link: timelineLink('production', { kind: 'approval' }),
      data: { riskClass: 'destructive', target: 'prod-eu' },
    }),
    event(12, {
      applet: 'deploy',
      outcome: 'blocked',
      summary: 'Deploy main to production',
      rung: 'block',
      rungSource: 'team',
      targetRef: 'apr_seed_3',
      data: { riskClass: 'deploy', target: 'shop-prod', team: 'production' },
    }),
  ];
  mock.timeline = events.map((e, index) => ({ seq: index + 1, event: e }));
  const notification = (minutes: number, fields: Partial<SuiteNotification>): SuiteNotification => ({
    id: `ntf_seed_${minutes}`,
    applet: 'database',
    level: 'success',
    title: '',
    body: '',
    at: ago(minutes),
    read: false,
    link: null,
    projectId: null,
    environmentKey: null,
    ...fields,
  });
  // Newest first.
  mock.notifications = [
    notification(30, {
      level: 'error',
      title: 'Restore shop-staging from shop.sql failed',
      body: 'shop-staging · shop · psql failed (exit code 3)',
      link: timelineLink('staging', {}),
      projectId: PROJECT_IDS.shop,
      environmentKey: 'staging',
    }),
    notification(120, {
      title: 'Back up prod-eu to shop.sql finished',
      body: 'prod-eu · shop · shop backed up with pg_dump',
      read: true,
    }),
  ];
}
