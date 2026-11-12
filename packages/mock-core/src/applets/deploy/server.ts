import {
  DEPLOY_CHECK_DETAIL_MAX_BYTES,
  DEPLOY_HISTORY_MAX,
  DEPLOY_RELEASES_MAX,
  type DeployCheck,
  type DeployCheckId,
  type DeployCheckStatus,
  type DeployLock,
  type DeployPending,
  type DeployTarget,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import type { MockState } from '#mock-core/runtime/state';
import { branchCommits, commitMigrations, driverFor } from './canned';
import { commitsSince } from './plan';
import { lastRun } from './queries';
import { clampBytes, refusal } from './refusals';
import { discardRun } from './runs';
import { currentRelease, deployFolder, type FakeDeployFolder, type FakeLock } from './store';
import { approveWrite, rungInfo, serverOf, targetInfos, usableTarget } from './target';

// What {applet.deploy} reads from a Project and its Servers (deploy applet design §3.7, §3.8): the targets, the
// read-only checks, the releases and history, and breaking a stale lock.

/** A prepared deploy older than this, or one whose owner is gone, may lose its lock (§3.7). */
const STALE_MS = 30 * 60 * 1000;

export function listTargets(mock: MockState, projectId: string): DeployTarget[] {
  return targetInfos(mock, projectId).map(({ project, environment, settings, servers, problem }) => ({
    environmentKey: environment.key,
    settings,
    server: servers[0] ? { id: servers[0].id, name: servers[0].name } : null,
    servers,
    problem,
    rung: rungInfo(mock, project.id, environment.key),
    lastRun: lastRun(mock, project.id, environment.key),
  }));
}

function lockView(mock: MockState, lock: FakeLock): DeployLock {
  const stale = lock.state === 'prepared' && mock.now().getTime() - Date.parse(lock.since) > STALE_MS;
  return {
    deployId: lock.deployId,
    by: lock.by,
    state: lock.state,
    since: lock.since,
    breakable: lock.ownerGone || stale,
  };
}

const check = (
  id: DeployCheckId,
  status: DeployCheckStatus,
  detail: string,
  hint: string | null = null,
): DeployCheck => ({
  id,
  status,
  detail: clampBytes(detail, DEPLOY_CHECK_DETAIL_MAX_BYTES),
  hint,
});

/** deploy.inspect: canned answers that follow what the fake Server holds. */
export function inspect(
  mock: MockState,
  params: { projectId: string; environmentKey: string; serverId?: string },
): DeployCheck[] {
  const target = usableTarget(mock, params.projectId, params.environmentKey);
  const { settings, recipe } = target;
  const server = serverOf(target, params.serverId);
  const folder = deployFolder(mock, server.id, settings.path);
  const live = currentRelease(folder);
  const fresh = folder.releases.length === 0;
  const lock = folder.lock && lockView(mock, folder.lock);
  return [
    check('ssh', 'ok', `Connected as ${server.user}@${server.host}:${server.port}`),
    check('bash', 'ok', 'GNU bash 5.2.21'),
    check('git', 'ok', 'git version 2.43.0'),
    recipe.repository === null
      ? check(
          'repository',
          'fail',
          'No repository to fetch from',
          'Set recipe.repository, or give the Project a git remote.',
        )
      : check('repository', 'ok', `git ls-remote ${recipe.repository} answered`),
    fresh
      ? check('path', 'warn', `${settings.path} is empty`, 'The first deploy sets it up.')
      : check('path', 'ok', `${settings.path} is writable`),
    fresh
      ? check(
          'layout',
          'warn',
          'No releases yet',
          'The first deploy creates releases/, shared/ and its metadata folder.',
        )
      : check('layout', 'ok', `releases/, shared/ and current (${folder.releases.length} releases)`),
    folder.env
      ? check('env', 'ok', 'shared/.env exists')
      : check(
          'env',
          'warn',
          'shared/.env is missing',
          'Create shared/.env on the server with the app’s settings.',
        ),
    check('php', 'ok', recipe.php === null ? 'PHP 8.3.12' : `php${recipe.php}: PHP ${recipe.php}.12`),
    check('composer', 'ok', 'Composer 2.8.1'),
    check('curl', 'ok', 'curl 8.5.0'),
    check('disk', 'ok', '18.4 GB free'),
    lock
      ? {
          ...check(
            'lock',
            'warn',
            `Held by ${lock.by}: ${lock.state} since ${lock.since}`,
            lock.breakable
              ? 'That deploy looks abandoned: break the lock if nobody is deploying.'
              : 'Wait for that deploy to finish.',
          ),
          lock,
        }
      : check('lock', 'ok', 'No deploy holds the lock'),
    live
      ? check('current', 'ok', `current → releases/${live.releaseId}`)
      : check('current', 'warn', 'No release is live yet'),
  ];
}

/** The first `max` items, saying whether the server had more. */
const bounded = <T>(items: readonly T[], max: number): { items: T[]; truncated: boolean } => ({
  items: structuredClone(items.slice(0, max)),
  truncated: items.length > max,
});

/** deploy.releases.list; the script strategy keeps no releases (INVALID_INPUT `noReleases`). */
export function listReleases(
  mock: MockState,
  params: { projectId: string; environmentKey: string; serverId?: string },
) {
  const target = usableTarget(mock, params.projectId, params.environmentKey);
  const { settings, recipe } = target;
  const server = serverOf(target, params.serverId);
  if (recipe.strategy === 'script')
    throw refusal('INVALID_INPUT', 'noReleases', 'The script strategy keeps no releases');
  const folder: FakeDeployFolder = deployFolder(mock, server.id, settings.path);
  return {
    current: currentRelease(folder)?.releaseId ?? null,
    releases: bounded(folder.releases, DEPLOY_RELEASES_MAX),
    history: bounded(folder.history, DEPLOY_HISTORY_MAX),
  };
}

/**
 * deploy.pending: the canned commits on the environment's branch since the live release, each with the migrations it
 * adds. The fake repository has every branch, so only a live release whose commit isn't on it reads `liveUnknown`.
 */
export function pendingCommits(
  mock: MockState,
  params: { projectId: string; environmentKey: string; serverId?: string },
): DeployPending {
  const target = usableTarget(mock, params.projectId, params.environmentKey);
  const { settings, recipe, branch } = target;
  if (recipe.strategy === 'script')
    throw refusal('INVALID_INPUT', 'noReleases', 'The script strategy keeps no releases');
  const live = currentRelease(deployFolder(mock, serverOf(target, params.serverId).id, settings.path));
  const commits = branchCommits(branch, mock.now().getTime());
  const unknown = live !== null && !commits.some((commit) => commit.sha === live.sha && live.sha !== null);
  const listed = commitsSince(unknown ? [] : commits, live?.sha ?? null);
  const driver = driverFor(mock, params.projectId, params.environmentKey);
  return {
    branch,
    status: unknown ? 'liveUnknown' : 'listed',
    live: live && { releaseId: live.releaseId, sha: live.sha },
    commits: listed.commits.map((commit) => ({
      ...commit,
      migrations: commitMigrations(commit.subject, driver),
    })),
    moreCommits: listed.moreCommits,
  };
}

/**
 * deploy.lock.break: only the owner's id, and only a breakable lock. Walks the `write` rung with the lock's details
 * as the preview (§3.6); a prepared deploy of this machine's is discarded with its lock.
 */
export async function breakLock(
  mock: MockState,
  params: { projectId: string; environmentKey: string; deployId: string; serverId?: string },
  origin: OriginPort,
  signal: AbortSignal,
): Promise<void> {
  const target = usableTarget(mock, params.projectId, params.environmentKey);
  const server = serverOf(target, params.serverId);
  const { settings } = target;
  const label = `${server.name}:${settings.path}`;
  const folder = deployFolder(mock, server.id, settings.path);
  const held = folder.lock;
  if (held === null) throw refusal('INVALID_INPUT', 'notLocked', `No deploy holds the lock on ${label}`);
  if (held.deployId !== params.deployId)
    throw refusal(
      'INVALID_INPUT',
      'lockOwnerMismatch',
      `The lock on ${label} belongs to deploy ${held.deployId}`,
    );
  const lock = lockView(mock, held);
  if (!lock.breakable)
    throw refusal(
      'INVALID_INPUT',
      'lockNotBreakable',
      `${lock.by}’s deploy is still ${lock.state}`,
      'Only an abandoned deploy’s lock can be broken.',
    );
  const summary = `Break the lock of deploy ${lock.deployId} (${lock.by}, ${lock.state} since ${lock.since})`;
  await approveWrite(mock, target, label, summary, { lock }, origin, signal);
  if (folder.lock?.deployId !== lock.deployId) return;
  folder.lock = null;
  discardRun(mock, lock.deployId);
}
