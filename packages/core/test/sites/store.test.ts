import { describe, expect, it } from 'vitest';

import type { ProjectRecordData, SiteProcessRow, SiteRecordDraft } from '#core/store/types';
import { STORES, useStore } from '../store/fixtures';

// Local sites design §4.4: site records and the processes the core runs, in both stores.

const data: ProjectRecordData = {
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

const draft = (extra: Partial<SiteRecordDraft> = {}): SiteRecordDraft => ({
  name: 'shop',
  slug: 'shop',
  rootPath: '/code/shop',
  projectId: null,
  environmentKey: null,
  phpSetting: '',
  processes: { web: { enabled: true, preferredPort: 8200 }, queue: { enabled: false, preferredPort: null } },
  branch: null,
  ...extra,
});

const row = (siteId: string, extra: Partial<SiteProcessRow> = {}): SiteProcessRow => ({
  siteId,
  processKey: 'web',
  pid: 4242,
  startedAt: '2026-10-02T10:00:00.000Z',
  program: 'php',
  port: 8200,
  logPath: '/data/sites/x/logs/web.log',
  stopRequested: false,
  ...extra,
});

describe.each(STORES)('%s store: sites', (_name, make) => {
  const f = useStore(make);

  it('inserts with a generated id and timestamps, gets and lists by name', () => {
    const shop = f.store.sites.insert(draft());
    expect(shop).toEqual({
      id: 'id-000001',
      ...draft(),
      createdAt: '2026-10-02T10:00:00.000Z',
      updatedAt: '2026-10-02T10:00:00.000Z',
    });
    const blog = f.store.sites.insert(draft({ name: 'blog', slug: 'blog', rootPath: '/code/blog' }));
    expect(f.store.sites.get(shop.id)).toEqual(shop);
    expect(f.store.sites.get('nope')).toBeNull();
    expect(f.store.sites.list().map((site) => site.id)).toEqual([blog.id, shop.id]);
  });

  it('updates the fields it is given and bumps updatedAt; NOT_FOUND for an unknown id', () => {
    const site = f.store.sites.insert(draft());
    f.clock.now = '2026-10-02T11:00:00.000Z';
    const updated = f.store.sites.update(site.id, {
      name: 'Shop',
      processes: { web: { enabled: false, preferredPort: 8300 } },
    });
    expect(updated).toMatchObject({
      name: 'Shop',
      slug: 'shop',
      phpSetting: '',
      processes: { web: { enabled: false, preferredPort: 8300 } },
      updatedAt: '2026-10-02T11:00:00.000Z',
    });
    expect(() => f.store.sites.update('nope', { name: 'x' })).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
  });

  it('saves a branch site’s branch, where its run is (local sites design §9.3)', () => {
    const site = f.store.sites.insert(draft({ rootPath: '/code/shop.worktrees/pr-7' }));
    const branch = {
      name: 'pr-7',
      slug: 'pr-7',
      ref: 'refs/pull/7/head',
      head: { sha: 'a'.repeat(40), subject: 'Fix it', fetchedAt: '2026-10-21T10:00:00.000Z' },
      mainSiteId: 'main',
      worktreePath: '/code/shop.worktrees/pr-7',
      database: null,
      run: { runId: 'run-1', step: 'migrate', state: 'failed' as const },
    };
    expect(f.store.sites.update(site.id, { branch }).branch).toEqual(branch);
    expect(f.store.sites.get(site.id)?.branch).toEqual(branch);
  });

  it("keeps a removed Project's sites, without a Project or environment", () => {
    const project = f.store.projects.insert({ rootPath: '/code/shop', data });
    const site = f.store.sites.insert(draft({ projectId: project.id, environmentKey: 'local' }));
    f.store.projects.remove(project.id);
    expect(f.store.sites.get(site.id)).toMatchObject({ projectId: null, environmentKey: null });
  });

  it('refuses a site whose Project does not exist', () => {
    expect(() => f.store.sites.insert(draft({ projectId: 'nope', environmentKey: 'local' }))).toThrow();
  });

  it('keeps one process row per site and process, marks them all on a quit, and drops them with the site', () => {
    const shop = f.store.sites.insert(draft());
    const blog = f.store.sites.insert(draft({ name: 'blog', slug: 'blog', rootPath: '/code/blog' }));
    f.store.siteProcesses.put(row(shop.id));
    f.store.siteProcesses.put(row(shop.id, { pid: 4243 }));
    f.store.siteProcesses.put(row(shop.id, { processKey: 'vite', port: null, program: '' }));
    f.store.siteProcesses.put(row(blog.id));
    expect(f.store.siteProcesses.list()).toHaveLength(3);
    expect(
      f.store.siteProcesses.list().find((r) => r.siteId === shop.id && r.processKey === 'web')?.pid,
    ).toBe(4243);

    f.store.siteProcesses.requestStopAll();
    expect(f.store.siteProcesses.list().every((r) => r.stopRequested)).toBe(true);

    f.store.siteProcesses.remove(shop.id, 'vite');
    f.store.sites.remove(blog.id);
    expect(f.store.siteProcesses.list()).toEqual([row(shop.id, { pid: 4243, stopRequested: true })]);
  });

  it('refuses a process row for a site that does not exist', () => {
    expect(() => f.store.siteProcesses.put(row('nope'))).toThrow();
  });
});
