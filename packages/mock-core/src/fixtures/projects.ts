import type { ProjectEnvironment, ProjectFacts, ProjectFile, Server } from '@suite/contracts';

import type { ProjectRecord } from '../runtime/projects';
import type { MockState } from '../runtime/state';
import { CONNECTION_IDS } from './connections';

// The folders the mock's fake detector knows (suite integration design §4.6), and the `projects` scenario's Projects,
// links and Server. shop's project file carries a team floor.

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
    },
    file: {
      state: 'ok',
      file: {
        version: 1,
        name: 'shop',
        environments: SHOP_ENVIRONMENTS,
        code: {
          environments: {
            local: { target: 'docker', service: 'laravel.test', path: '/var/www/html' },
            production: { target: 'server', path: '/var/www/shop/current' },
          },
        },
        sites: {},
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
    },
    file: { state: 'absent' },
  },
  {
    rootPath: '/Users/dev/Code/broken',
    facts: { ...NO_FACTS, laravel: true, phpConstraint: '^8.2', defaultBranch: 'develop' },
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

/** The `projects` scenario: shop (valid file), broken (invalid file) and old-shop (folder gone), plus shop-prod. */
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
}
