import { suiteError, type Site } from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import { FEATURE_X_BRANCH, SITE_IDS } from './fixtures';
import { phase3Of } from './phase3-state';
import { assignPorts } from './sites';
import { broadcastChanged, mainSiteOf, sitesError, sitesOf, siteView, type SiteRecord } from './store';

// Worktrees made elsewhere (local sites Phase 3 plan §3.6): what `git worktree list` shows for the Project's main
// site, and adopting one as a branch site. Only a listed path is accepted; an adopted worktree is the user's, so
// {brand} never deletes it and never drops a database for it.

/** The fake shop folder: its repository has a hotfix worktree made outside {brand}. */
const SHOP_FOLDER = '/Users/dev/Code/shop';

const HOTFIX = {
  path: '/Users/dev/Code/shop-hotfix',
  branch: 'hotfix/login',
  slug: 'hotfix-login',
  head: '9c1d4e7a2b5f8c0d3e6a9b2c5d8e1f4a7b0c3d6e',
  subject: 'Fix the login redirect',
};

export function listWorktrees(mock: MockState, projectId: string) {
  if (!mock.projectRecords.has(projectId)) throw suiteError('NOT_FOUND', `Project ${projectId} not found`);
  const main = mainSiteOf(mock, projectId);
  if (main?.rootPath !== SHOP_FOLDER) return [];
  const featureX = sitesOf(mock).records.get(SITE_IDS.featureX);
  return [
    ...(featureX?.branch?.mainSiteId === main.id
      ? [
          {
            path: FEATURE_X_BRANCH.worktreePath,
            branch: FEATURE_X_BRANCH.name,
            head: FEATURE_X_BRANCH.head.sha,
            siteId: featureX.id,
          },
        ]
      : []),
    {
      path: HOTFIX.path,
      branch: HOTFIX.branch,
      head: HOTFIX.head,
      siteId: phase3Of(mock).adopted.get(HOTFIX.path) ?? null,
    },
  ];
}

export function adoptWorktree(mock: MockState, projectId: string, path: string): Site {
  const listed = listWorktrees(mock, projectId).find((worktree) => worktree.path === path);
  if (!listed || listed.path !== HOTFIX.path)
    throw sitesError('INVALID_INPUT', 'git lists no worktree at that path for this Project', 'notChosen');
  if (listed.siteId !== null) throw suiteError('INVALID_INPUT', 'That worktree has a site already');
  const main = mainSiteOf(mock, projectId) as SiteRecord;
  const record: SiteRecord = {
    id: mock.id(),
    name: HOTFIX.branch,
    slug: HOTFIX.slug,
    rootPath: path,
    projectId: main.projectId,
    environmentKey: main.environmentKey,
    phpSetting: '',
    processes: {},
    branch: {
      name: HOTFIX.branch,
      slug: HOTFIX.slug,
      ref: HOTFIX.branch,
      head: { sha: HOTFIX.head, subject: HOTFIX.subject, fetchedAt: null },
      mainSiteId: main.id,
      worktreePath: path,
      database: null,
      run: null,
      worktreeOwner: 'user',
    },
  };
  sitesOf(mock).records.set(record.id, record);
  phase3Of(mock).adopted.set(path, record.id);
  assignPorts(mock, record);
  broadcastChanged(mock, record.id, 'created');
  return siteView(mock, record);
}
