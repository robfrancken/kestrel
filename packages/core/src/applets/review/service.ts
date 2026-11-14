import os from 'node:os';
import path from 'node:path';

import type { AccountKind, BaseChecklists, RepoRef } from '@suite/contracts';
import { v7 as uuidv7 } from 'uuid';

import { accountsService } from '#core/accounts';
import { aiOf } from '#core/ai/state';
import { runtimeInternals } from '#core/runtime/internals';
import { onLifecycle } from '#core/runtime/lifecycle';
import type { CoreServices } from '#core/services';
import { createApprovals, type Approvals } from './approvals';
import { createCaptures, type Captures } from './capture/store';
import { baseChecklists } from './checklists';
import { requireHost, type ReviewDeps } from './deps';
import { createEvidence, type Evidence } from './evidence/store';
import { createExplore, type Explore } from './explore';
import { createGitHubApi } from './github/client';
import { createGitLabApi } from './gitlab/client';
import type { HostingApi } from './hosting/api';
import { createNotes, type Notes } from './notes';
import { createPreflight, type Preflight } from './preflight';
import { createPulls, type Pulls } from './pulls';
import { createRepositories, type Repositories } from './repository';
import { createRetest, type Retest } from './retest';
import { createSessions, type Sessions } from './sessions';
import { createSubmit, type Submit } from './submit';
import { createSuggest, type Suggest } from './suggest';
import { createImages, type Images } from './image-status';
import { createTestedAs, type TestedAs } from './tested-as';
import { createToTest, type ToTest } from './to-test';
import { createWatcher, scheduleTicks, type Watcher } from './watch';
import { createWithdraw, type Withdraw } from './withdraw';

// The review applet's core service (review design §3.1), created on first use per core like the code applet's. It runs
// nothing and opens no connection itself: every code host call goes through a HostingApi over the accounts service,
// whose requests pass the egress gate: GitHub's, and GitLab's from review Phase 3's PR 4 (WP 14.18).

export interface ReviewService {
  repositories: Repositories;
  /** With Home's list across repositories (Phase 2 plan §3.8). */
  pulls: Omit<Pulls, 'trackClosed'> & ToTest;
  checklists(repository: RepoRef, baseRef: string, signal: AbortSignal): Promise<BaseChecklists>;
  /**
   * With review Phase 2's compare and Update (retest.ts); `live` and `onChanged` for the review window
   * (browser/service.ts).
   */
  sessions: Omit<Sessions, 'refreshHead' | 'view' | 'changed' | 'announce' | 'lastSession' | 'checklistAt'> &
    Retest;
  submit: Submit;
  withdraw: Withdraw;
  /** Review Phase 2 plan §3.4: screenshots per step. */
  evidence: Evidence;
  /** Review Phase 3 plan §3.2.1: an exploratory session's timer and wrap-up, and its notes. */
  explore: Explore;
  notes: Notes;
  /** Review Phase 3 plan §3.1.6: the review window's captures per step. */
  captures: Captures;
  /** Review Phase 2 plan §3.5: warnings before testing, and the recommended branch rules for an admin. */
  preflight: Preflight;
  /** Whether a commit was signed off: review.approvals.forCommit and the release gate (Phase 2 plan §3.7). */
  approvals: Approvals;
  /** The background reader of tested pull requests, and its notifications (Phase 2 plan §3.3). */
  watch: Watcher;
  /** Phase 3 plan §3.2.4: what asking AI for steps would send. */
  steps: Suggest;
  images: Images;
  /** Phase 3 plan §3.6: the personas each session's review windows signed in as, for its sign-off. */
  testedAs: TestedAs;
}

export function createReviewService(deps: ReviewDeps): ReviewService {
  const sessions = createSessions(deps);
  const pulls = createPulls(deps, sessions);
  const retest = createRetest(deps, sessions);
  const evidence = createEvidence(deps, sessions);
  const testedAs = createTestedAs();
  return {
    repositories: createRepositories(deps),
    pulls: { ...pulls, ...createToTest(deps) },
    checklists(repository, baseRef, signal) {
      const { account, api } = requireHost(deps, repository.host);
      return baseChecklists(api, account.id, repository, baseRef, signal);
    },
    sessions: { ...sessions, ...retest },
    submit: createSubmit(deps, sessions, testedAs),
    withdraw: createWithdraw(deps, sessions),
    evidence,
    explore: createExplore(deps, sessions),
    notes: createNotes(deps, sessions),
    captures: createCaptures(deps, sessions),
    preflight: createPreflight(deps),
    approvals: createApprovals(deps),
    watch: createWatcher(deps, { sessions, pulls, retest, evidence }),
    steps: createSuggest(deps, sessions),
    images: createImages(deps, sessions),
    testedAs,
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

/** The client per kind of code host (review Phase 3 plan §3.3.4). */
function hostingClients(clients: Record<AccountKind, HostingApi>): ReviewDeps['hosting'] {
  return (kind) => clients[kind];
}

const services = new WeakMap<CoreServices, { service: ReviewService; deps: ReviewDeps }>();

/** The review service's own dependencies, for a part wired beside it (findings/index.ts): one set per core. */
export function reviewDeps(core: CoreServices): ReviewDeps {
  reviewService(core);
  return services.get(core)!.deps;
}

export function reviewService(core: CoreServices): ReviewService {
  const existing = services.get(core);
  if (existing) return existing.service;
  const accounts = accountsService(core);
  const deps: ReviewDeps = {
    store: core.store,
    events: core.events,
    logger: core.logger,
    timeline: runtimeInternals(core).timeline,
    notifications: runtimeInternals(core).notifications,
    accounts,
    hosting: hostingClients({ github: createGitHubApi(accounts), gitlab: createGitLabApi(accounts) }),
    os: osLabel(process.platform, os.release()),
    now: () => new Date(),
    newId: () => uuidv7(),
    evidenceDir: path.join(core.paths.dataDir, 'review', 'evidence'),
    suggester: { preview: (input, origin) => aiOf(core).stepsContext(input, origin) },
  };
  const created = createReviewService(deps);
  services.set(core, { service: created, deps });
  // Review Phase 2 plan §3.4: retention and the sweep, once per core, before the first screenshot is added.
  void created.evidence.sweep();
  // Review Phase 2 plan §3.3: the watcher ticks from the first review call (Home's list asks when it loads) until the
  // core closes. An applet registers no start-up code of its own (spec 01 §3.1), so it starts here.
  const watch = scheduleTicks(
    (signal) => created.watch.tick(signal),
    () => core.store.settings.get()['review.refreshMinutes'],
  );
  onLifecycle(core, { close: () => watch.close() });
  return created;
}
