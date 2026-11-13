import { brand } from '@suite/brand';
import { parseDeepLink } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { crashLoopNotice } from '#core/applets/sites/notices';
import { createMemoryStore } from '#core/store/memory';
import type { SiteRecord } from '#core/store/types';

// UI clarity audit 2, item 24: the crash-loop notification links to the crashing site's Logs tab, which has the last
// lines; a branch site's link names the branch site itself (02 §5.bb).

const linked = (link: string | null) => (link === null ? null : parseDeepLink(link, brand.executableName));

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
  it("names the site and process, says where the last lines are, and links to the site's Logs tab", () => {
    const { store, site, projectId } = sites();
    const notice = crashLoopNotice(site({}), 'web', store);
    expect(notice).toMatchObject({
      applet: 'sites',
      level: 'error',
      title: 'shop’s web server stopped',
      projectId,
      environmentKey: 'local',
    });
    expect(notice.body).toContain('Logs tab, which this notification opens');
    expect(notice.body).toContain('restart the process');
    expect(linked(notice.link)).toMatchObject({ project: 'Shop', env: 'local', payload: { tab: 'logs' } });
  });

  // UI-12 item 6: the title names the process as the site page does ("The queue worker"), a key of the user's own as
  // it is.
  it('says the process in words, and a process of the user’s own by its key', () => {
    const { store, site } = sites();
    const record = site({});
    expect(crashLoopNotice(record, 'queue', store).title).toBe('shop’s queue worker stopped');
    expect(crashLoopNotice(record, 'vite', store).title).toBe('shop’s Vite server stopped');
    expect(crashLoopNotice(record, 'tail', store).title).toBe('shop’s “tail” process stopped');
  });

  it("has no link for a site outside a Project environment, and links a branch site's own Logs tab", () => {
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
    expect(linked(branchSite ? crashLoopNotice(branchSite, 'web', store).link : null)).toMatchObject({
      payload: { siteId: feature.id, tab: 'logs' },
    });
  });
});
