import os from 'node:os';
import path from 'node:path';

import type { BaseChecklists, RepoRef } from '@suite/contracts';
import { v7 as uuidv7 } from 'uuid';

import { accountsService } from '#core/accounts';
import { runtimeInternals } from '#core/runtime/internals';
import type { CoreServices } from '#core/services';
import { createApprovals, type Approvals } from './approvals';
import { baseChecklists } from './checklists';
import { requireAccount, type ReviewDeps } from './deps';
import { createEvidence, type Evidence } from './evidence/store';
import { createGitHubApi } from './github/client';
import { createPreflight, type Preflight } from './preflight';
import { createPulls, type Pulls } from './pulls';
import { createRepositories, type Repositories } from './repository';
import { createRetest, type Retest } from './retest';
import { createSessions, type Sessions } from './sessions';
import { createSubmit, type Submit } from './submit';
import { createWithdraw, type Withdraw } from './withdraw';

// The review applet's core service (review design §3.1), created on first use per core like the code applet's. It runs
// nothing and opens no connection itself: every GitHub call goes through the GitHubApi over the accounts service,
// whose requests pass the egress gate.

export interface ReviewService {
  repositories: Repositories;
  pulls: Pulls;
  checklists(repository: RepoRef, baseRef: string, signal: AbortSignal): Promise<BaseChecklists>;
  /** With review Phase 2's compare and Update (retest.ts). */
  sessions: Omit<Sessions, 'live' | 'refreshHead' | 'view' | 'changed' | 'lastSession' | 'checklistAt'> &
    Retest;
  submit: Submit;
  withdraw: Withdraw;
  /** Review Phase 2 plan §3.4: screenshots per step. */
  evidence: Evidence;
  /** Review Phase 2 plan §3.5: warnings before testing, and the recommended branch rules for an admin. */
  preflight: Preflight;
  /** Whether a commit was signed off: review.approvals.forCommit and the release gate (Phase 2 plan §3.7). */
  approvals: Approvals;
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
    sessions: { ...sessions, ...createRetest(deps, sessions) },
    submit: createSubmit(deps, sessions),
    withdraw: createWithdraw(deps, sessions),
    evidence: createEvidence(deps, sessions),
    preflight: createPreflight(deps),
    approvals: createApprovals(deps),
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

const services = new WeakMap<CoreServices, ReviewService>();

export function reviewService(core: CoreServices): ReviewService {
  const existing = services.get(core);
  if (existing) return existing;
  const accounts = accountsService(core);
  const created = createReviewService({
    store: core.store,
    events: core.events,
    logger: core.logger,
    timeline: runtimeInternals(core).timeline,
    accounts,
    github: createGitHubApi(accounts),
    os: osLabel(process.platform, os.release()),
    now: () => new Date(),
    newId: () => uuidv7(),
    evidenceDir: path.join(core.paths.dataDir, 'review', 'evidence'),
  });
  services.set(core, created);
  // Review Phase 2 plan §3.4: retention and the sweep, once per core, before the first screenshot is added.
  void created.evidence.sweep();
  return created;
}
