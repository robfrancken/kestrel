import { describe, expect, it } from 'vitest';

import { crashLoopNotice } from '#core/applets/sites/notices';
import { createMemoryStore } from '#core/store/memory';
import type { SiteRecord } from '#core/store/types';

// UI clarity audit 2, item 24: the crash-loop notification links to the site's view, whose Logs tab has the last lines.
// sites.openSite finds its site through the Project environment, so only a main site in a Project environment links.

function sites() {
  const store = createMemoryStore();
  const project = store.projects.insert({
    rootPath: '/code/shop',
    data: {
      name: 'Shop',
      color: null,
      environments: [],
      detected: {
        laravel: true,
        phpConstraint: null,
        nodeEngines: null,
        gitRemote: null,
        defaultBranch: null,
        envDatabase: null,
      },
      lastGoodFile: null,
    },
  });
  const site = (record: Partial<SiteRecord>) =>
    store.sites.insert({
      name: 'shop',
      slug: 'shop',
      rootPath: '/code/shop',
      projectId: project.id,
      environmentKey: 'local',
      phpSetting: '',
      processes: {},
      branch: null,
      ...record,
    });
  return { store, site, projectId: project.id };
}

describe('the crash-loop notice', () => {
  it('names the site and process, says where the last lines are, and links to the site', () => {
    const { store, site, projectId } = sites();
    const notice = crashLoopNotice(site({}), 'web', store);
    expect(notice).toMatchObject({
      applet: 'sites',
      level: 'error',
      title: 'shop’s web process keeps crashing',
      projectId,
      environmentKey: 'local',
    });
    expect(notice.body).toContain('Logs tab');
    expect(notice.link).toMatch(/\/sites\/openSite\?project=Shop&env=local$/);
  });

  it('has no link for a site outside a Project environment, or a branch site', () => {
    const { store, site } = sites();
    expect(crashLoopNotice(site({ environmentKey: null }), 'web', store).link).toBeNull();
    expect(crashLoopNotice(site({ projectId: null, environmentKey: null }), 'web', store).link).toBeNull();
    const main = site({});
    const feature = site({ name: 'feature-x', slug: 'feature-x-shop', rootPath: '/w/feature-x' });
    store.sites.update(feature.id, {
      branch: {
        name: 'feature-x',
        slug: 'feature-x',
        ref: 'refs/heads/feature-x',
        head: { sha: 'a'.repeat(40), subject: 'x', fetchedAt: null },
        mainSiteId: main.id,
        worktreePath: '/code/shop.worktrees/feature-x',
        database: null,
        run: null,
      },
    });
    const branchSite = store.sites.get(feature.id);
    expect(branchSite?.branch).not.toBeNull();
    if (branchSite) expect(crashLoopNotice(branchSite, 'web', store).link).toBeNull();
  });
});
