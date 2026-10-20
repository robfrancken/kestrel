import os from 'node:os';

import { suiteError, type BaseChecklists, type RepoRef } from '@suite/contracts';
import { v7 as uuidv7 } from 'uuid';

import { runtimeInternals } from '#core/runtime/internals';
import type { CoreServices } from '#core/services';
import { baseChecklists } from './checklists';
import { requireAccount, type ReviewAccounts, type ReviewDeps } from './deps';
import type { GitHubApi } from './github/api';
import { createPulls, type Pulls } from './pulls';
import { createRepositories, type Repositories } from './repository';
import { createSessions, type Sessions } from './sessions';
import { createSubmit, type Submit } from './submit';

// The review applet's core service (review design §3.1), created on first use per core like the code applet's. It runs
// nothing and opens no connection itself: every GitHub call goes through the GitHubApi over the accounts service,
// whose requests pass the egress gate.

export interface ReviewService {
  repositories: Repositories;
  pulls: Pulls;
  checklists(repository: RepoRef, baseRef: string, signal: AbortSignal): Promise<BaseChecklists>;
  sessions: Omit<Sessions, 'live' | 'refreshHead' | 'view' | 'changed' | 'lastSession'>;
  submit: Submit;
}

export function createReviewService(deps: ReviewDeps): ReviewService {
  const sessions = createSessions(deps);
  return {
    repositories: createRepositories(deps),
    pulls: createPulls(deps, sessions),
    checklists(repository, baseRef, signal) {
      const account = requireAccount(deps.accounts, repository.host);
      return baseChecklists(deps.github, account.id, repository, baseRef, signal);
    },
    sessions,
    submit: createSubmit(deps, sessions),
  };
}

/** The OS and its major version as a tester names it: "macOS 26", "Windows 11", "Linux 6.8". */
export function osLabel(platform: NodeJS.Platform, release: string): string {
  const [major = 0, minor = 0, build = 0] = release.split(/[.-]/).map(Number);
  if (platform === 'darwin') {
    // Darwin 25 is macOS 26 (versions follow the year since), 20–24 are macOS 11–15, older ones macOS 10.x.
    if (major >= 25) return `macOS ${major + 1}`;
    return major >= 20 ? `macOS ${major - 9}` : `macOS 10.${major - 4}`;
  }
  if (platform === 'win32') return build >= 22000 ? 'Windows 11' : `Windows ${major}`;
  if (platform === 'linux') return `Linux ${major}.${minor}`;
  return `${platform} ${release}`.slice(0, 80);
}

/**
 * Until WP 14.2 lands the accounts service and the GitHub client, the core has no GitHub accounts: every repository
 * resolves without one, and everything else answers ACCOUNT_REQUIRED before anything would be sent.
 */
const pending = () =>
  Promise.reject(suiteError('UNSUPPORTED', 'GitHub access is not implemented yet (WP 14.2)'));
const NO_ACCOUNTS: ReviewAccounts = { forHost: () => null, list: () => [], request: pending };
const NO_GITHUB = new Proxy({} as GitHubApi, { get: () => pending });

const services = new WeakMap<CoreServices, ReviewService>();

export function reviewService(core: CoreServices): ReviewService {
  const existing = services.get(core);
  if (existing) return existing;
  const created = createReviewService({
    store: core.store,
    events: core.events,
    logger: core.logger,
    timeline: runtimeInternals(core).timeline,
    accounts: NO_ACCOUNTS,
    github: NO_GITHUB,
    os: osLabel(process.platform, os.release()),
    now: () => new Date(),
    newId: () => uuidv7(),
  });
  services.set(core, created);
  return created;
}
