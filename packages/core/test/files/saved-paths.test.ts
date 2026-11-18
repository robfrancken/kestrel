import type { ServerDraft, SiteBranch, WorkspaceState } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { savedPaths } from '#core/files/saved-paths';
import type { ProjectRecordData } from '#core/store/types';
import { connection, STORES, useStore } from '../store/fixtures';

// ROB-121: the saved records that hold a path for each grant kind. The sweep keeps a grant while one of them holds its
// path, and the seed grants what connections and servers held before the grants existed.

const server = (extra: Partial<ServerDraft> = {}): ServerDraft => ({
  name: 'web-1',
  host: 'web-1.example.com',
  port: 22,
  user: 'deploy',
  auth: 'key',
  keyPath: null,
  jumpHosts: [],
  environment: 'production',
  color: null,
  secretPolicy: 'store',
  ...extra,
});

const hop = (keyFile: string | null) => ({
  alias: null,
  host: 'bastion.example.com',
  port: null,
  user: null,
  auth: 'key' as const,
  keyFile,
});

const project: ProjectRecordData = {
  name: 'shop',
  color: null,
  environments: [{ key: 'local', name: 'Local', tag: 'local' }],
  detected: {
    laravel: false,
    phpConstraint: null,
    nodeEngines: null,
    gitRemote: null,
    defaultBranch: null,
    envDatabase: null,
  },
  lastGoodFile: null,
};

const layout = {
  sidebarWidth: 240,
  rightPanel: { open: false, width: 320, view: null },
  bottomPanel: { open: false, height: 200, view: null },
};

/** A saved window whose code applet part holds `data` (run-code design §6: `{ tabs: [{ target }], activeId }`). */
const windowWithCode = (windowId: string, data: unknown): WorkspaceState => ({
  windowId,
  activeApplet: 'code',
  database: { activeConnectionId: null, connections: [], layout },
  applets: { code: { layout, data } },
  activeProject: null,
});

/** A code tab whose target chip chose `target`. */
const codeTab = (id: string, target: unknown) => ({
  id,
  ref: { source: 'personal', scratchpadId: id },
  title: id,
  target,
});

describe.each(STORES)('%s store: savedPaths', (_name, make) => {
  const f = useStore(make);

  it('lists the paths connections, servers, Projects, sites and code folder tabs hold, by kind', () => {
    f.store.connections.save(connection('c1', { engine: 'sqlite', file: '~/db.sqlite' }));
    f.store.connections.save(
      connection('c2', {
        ssl: {
          mode: 'verify-full',
          caFile: '/tls/ca.pem',
          certFile: '/tls/client.pem',
          keyFile: '/tls/client.key',
        },
        ssh: { hops: [hop('~/.ssh/id_work'), hop(null), hop('/keys/inner')] },
      }),
    );
    f.store.connections.save(
      connection('c3', {
        tunnel: {
          kind: 'kubernetes',
          kubeconfig: '~/.kube/work',
          context: null,
          namespace: 'data',
          resource: { kind: 'pod', name: 'pg-0' },
          remotePort: 5432,
        },
      }),
    );
    f.store.servers.insert(server({ keyPath: '~/.ssh/id_deploy', jumpHosts: [hop('/keys/jump')] }));
    f.store.projects.insert({ rootPath: '/code/shop', data: project });
    f.store.sites.insert({
      name: 'blog',
      slug: 'blog',
      rootPath: '/code/blog',
      projectId: null,
      environmentKey: null,
      phpSetting: '',
      processes: {},
      branch: null,
    });
    f.store.workspace.save(
      windowWithCode('w1', {
        tabs: [codeTab('t1', { kind: 'folder', path: '/code/scratch' }), codeTab('t2', { kind: 'none' })],
        activeId: 't1',
      }),
    );
    expect(savedPaths(f.store)).toEqual(
      expect.arrayContaining([
        { kind: 'database', path: '~/db.sqlite' },
        { kind: 'key', path: '/tls/ca.pem' },
        { kind: 'key', path: '/tls/client.pem' },
        { kind: 'key', path: '/tls/client.key' },
        { kind: 'key', path: '~/.ssh/id_work' },
        { kind: 'key', path: '/keys/inner' },
        { kind: 'key', path: '~/.ssh/id_deploy' },
        { kind: 'key', path: '/keys/jump' },
        { kind: 'key', path: '~/.kube/work' },
        { kind: 'project', path: '/code/shop' },
        { kind: 'project', path: '/code/blog' },
        { kind: 'project', path: '/code/scratch' },
      ]),
    );
    expect(savedPaths(f.store)).toHaveLength(12);
  });

  it('skips empty paths and code tab data that is not a folder target', () => {
    f.store.connections.save(connection('c1', { engine: 'sqlite', file: '' }));
    f.store.servers.insert(server({ keyPath: '' }));
    const odd: unknown[] = [
      7,
      'tabs',
      { tabs: 'x' },
      {
        tabs: [
          null,
          5,
          'folder',
          { target: 'folder' },
          { target: { kind: 'folder', path: 7 } },
          { target: { kind: 'folder', path: '' } },
          { target: { kind: 'environment', projectId: 'p', environmentKey: 'local', path: '/env' } },
          { target: { kind: 'folder', path: '/kept' } },
        ],
      },
    ];
    odd.forEach((data, index) => f.store.workspace.save(windowWithCode(`w${index}`, data)));
    expect(savedPaths(f.store)).toEqual([{ kind: 'project', path: '/kept' }]);
  });

  // The review of #270: the SQLite file a branch run made is granted for the database applet, and the grant must last
  // while the branch site holds it, or the sweep drops it an hour later and Open database finds it not chosen.
  it("lists a branch site's SQLite file, and nothing for its server database", () => {
    const branch = (slug: string, database: SiteBranch['database']): SiteBranch => ({
      name: slug,
      slug,
      ref: `refs/heads/${slug}`,
      head: { sha: 'a'.repeat(40), subject: 'The feature', fetchedAt: null },
      mainSiteId: 'main',
      worktreePath: `/code/shop.worktrees/${slug}`,
      database,
      run: null,
    });
    const site = (slug: string, database: SiteBranch['database']) =>
      f.store.sites.insert({
        name: slug,
        slug,
        rootPath: `/code/shop.worktrees/${slug}`,
        projectId: null,
        environmentKey: null,
        phpSetting: '',
        processes: {},
        branch: branch(slug, database),
      });
    const file = '/code/shop.worktrees/feature-x/database/database.sqlite';
    site('feature-x', { engine: 'sqlite', name: 'database', connectionId: null, file, createdBy: 'sites' });
    site('feature-y', {
      engine: 'mysql',
      name: 'shop_feature_y',
      connectionId: 'c1',
      file: null,
      createdBy: 'sites',
    });
    site('feature-z', null);
    expect(savedPaths(f.store)).toEqual([
      { kind: 'project', path: '/code/shop.worktrees/feature-x' },
      { kind: 'database', path: file },
      { kind: 'project', path: '/code/shop.worktrees/feature-y' },
      { kind: 'project', path: '/code/shop.worktrees/feature-z' },
    ]);
  });
});
