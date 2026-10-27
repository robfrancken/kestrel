import type {
  DeployCommit,
  DeployEnvironmentSettings,
  DeployPlanStep,
  DeployRelease,
  DeployStep,
  ProjectEnvironment,
  Server,
  ServerOperation,
} from '@suite/contracts';

import { PROJECT_IDS, SAVED_SERVER_IDS } from '#mock-core/fixtures/projects';
import { sha256Hex } from '#mock-core/runtime/hash';
import { projectFileAt, projectRecord } from '#mock-core/runtime/projects';
import type { MockState } from '#mock-core/runtime/state';
import {
  branchCommits,
  CANNED_MIGRATIONS,
  commandOutput,
  DEPLOY_USER,
  FAILED_BUILD_TAIL,
  fakeSha,
  TEAMMATE,
} from './canned';
import { freshHost, PROVISION_PATHS } from './areas-provision';
import { seedTimers } from './areas-timers';
import { seedDetachedRun } from './provision-run';
import { seedEnv } from './env';
import { newJob, addJob } from './jobs';
import { fullText, machineOf, seedMachines } from './machine';
import { activateSteps, pendingStep, prepareSteps, releaseIdFor } from './plan';
import { timelineEntry } from './records';
import { addRun } from './queries';
import { newRecord, newRun } from './runs';
import { currentRelease, deployFolder, deployStore, type FakeDeployFolder } from './store';
import { rememberApproval, usableTarget, type UsableTarget } from './target';
import { managedName } from './templates';

// The `deploy` scenario (deploy applet design §2.1): shop's staging Server (shop-staging) holds three releases, the
// team's history and two runs of this machine's, one live and one that failed at its second build line; production
// (shop-prod) holds two releases and a teammate's abandoned lock. Staging's recipe is approved, production's isn't.
// Seeded on every load, like the code applet's runs.
//
// Deploy Phase 2 plan §5.7: shop's project file gains a `fleet` environment (tagged staging, team floor `deploy:
// typed`) linked to web-1 and web-2, with `servers` naming both and web-1 migrating, each holding one release; and
// staging gains a site, a worker and the scheduler, which the Server page shows.

const MINUTE = 60_000;

const FLEET: ProjectEnvironment = { key: 'fleet', name: 'Fleet', tag: 'staging' };

const fleetServer = (id: string, name: string): Server => ({
  id,
  name,
  host: `${name}.shop.example.com`,
  port: 22,
  user: 'deploy',
  auth: 'agent',
  keyPath: null,
  jumpHosts: [],
  environment: 'staging',
  color: null,
  secretPolicy: 'store',
});

/** A Server to provision (deploy Phase 3 plan §5.4), linked to no Project. */
const provisionServer = (id: string, name: string, user: string, tag: Server['environment']): Server => ({
  ...fleetServer(id, name),
  host: `${name}.example.com`,
  user,
  environment: tag,
});

/**
 * fresh-1: a fresh Ubuntu 24.04 with nothing installed and ufw off; half-1: set up by hand (nginx, PHP 8.3, swap, a
 * `deploy` user with sudo, and someone else's unattended-upgrades file at {applet.deploy}'s path); old-1: Ubuntu
 * 22.04; lockout-1: an `ubuntu` sudo login whose `user` guard never sees a fresh session.
 */
function seedProvisionServers(mock: MockState): void {
  const servers = [
    provisionServer(SAVED_SERVER_IDS.fresh1, 'fresh-1', 'root', 'staging'),
    provisionServer(SAVED_SERVER_IDS.half1, 'half-1', 'root', 'production'),
    provisionServer(SAVED_SERVER_IDS.old1, 'old-1', 'root', 'development'),
    provisionServer(SAVED_SERVER_IDS.lockout1, 'lockout-1', 'ubuntu', 'development'),
  ];
  const { hosts } = deployStore(mock);
  for (const server of servers) {
    if (mock.savedServers.has(server.id)) continue;
    mock.savedServers.set(server.id, server);
    const machine = machineOf(mock, server.id);
    const host = freshHost(server);
    hosts.set(server.id, host);
    if (server.name === 'half-1') {
      for (const name of ['nginx', 'unzip', 'acl', 'php8.3-fpm']) host.packages.add(name);
      host.users.set('deploy', { uid: 1000, sudo: true });
      host.swapKb = 2 * 1024 * 1024;
      machine.files.set(PROVISION_PATHS.autoUpgrades, {
        body: 'APT::Periodic::Unattended-Upgrade "0";\n',
        recorded: null,
        area: 'provision',
        owner: null,
      });
      seedDetachedRun(mock, server, {
        version: 1,
        php: ['8.3'],
        cliDefault: '8.3',
        database: 'none',
        redis: false,
        node: null,
        deployUser: 'deploy',
        authorizedKeys: host.loginKeys.slice(0, 1),
        rootLogin: 'keys',
        swapMiB: 2048,
        timezone: 'UTC',
        unattendedUpgrades: false,
        fail2ban: false,
      });
      continue;
    }
    machine.php = [];
    machine.firewall = { active: false, defaultIncoming: 'deny', rules: [] };
    if (server.name === 'old-1') host.os = { id: 'ubuntu', version: '22.04', pretty: 'Ubuntu 22.04.4 LTS' };
    if (server.name === 'lockout-1') host.lockout = true;
  }
}

/** What Phase 2 adds to staging's entry: a site, a queue worker and the scheduler. */
export const STAGING_PHASE2: Partial<DeployEnvironmentSettings> = {
  site: { domains: ['staging.shop.example.com'], php: '8.3', tls: 'letsencrypt', clientMaxBodySize: '64m' },
  workers: [{ name: 'queue', command: 'php artisan queue:work --sleep=3 --tries=3', processes: 2 }],
  schedule: true,
};

/** shop's project file with the fleet environment, its floor and staging's Server page settings. */
function seedProjectFile(mock: MockState): void {
  const { rootPath } = projectRecord(mock, PROJECT_IDS.shop);
  const read = projectFileAt(mock, rootPath);
  if (read.state !== 'ok' || read.file.environments.some((e) => e.key === FLEET.key)) return;
  const file = structuredClone(read.file);
  const deploy = file['deploy'] as { environments: Record<string, DeployEnvironmentSettings> } | undefined;
  if (deploy === undefined) return;
  file.environments = [...file.environments, FLEET];
  const staging = deploy.environments['staging'];
  if (staging) deploy.environments['staging'] = { ...staging, ...STAGING_PHASE2 };
  deploy.environments[FLEET.key] = {
    path: '/var/www/shop-fleet',
    branch: 'main',
    servers: [{ host: 'web-1.shop.example.com', migrate: true }, { host: 'web-2.shop.example.com' }],
  };
  file.safety = { ...file.safety, [FLEET.key]: { deploy: 'typed' } };
  mock.projectFiles.set(rootPath, file);
}

/** web-1 and web-2, linked to shop's fleet. */
function seedFleetServers(mock: MockState): void {
  for (const server of [
    fleetServer(SAVED_SERVER_IDS.web1, 'web-1'),
    fleetServer(SAVED_SERVER_IDS.web2, 'web-2'),
  ]) {
    if (mock.savedServers.has(server.id)) continue;
    mock.savedServers.set(server.id, server);
    mock.projectLinks.push({
      projectId: PROJECT_IDS.shop,
      environmentKey: FLEET.key,
      applet: 'shared',
      kind: 'server',
      targetId: server.id,
    });
  }
}

/** How long each kind of step took, for the seeded runs. */
const DURATIONS: Readonly<Record<string, number>> = {
  lock: 300,
  fetch: 2100,
  checkout: 900,
  shared: 120,
  build: 14_200,
  pretend: 1600,
  migrate: 2300,
  beforeSwitch: 1900,
  switch: 80,
  afterSwitch: 400,
  health: 600,
  prune: 350,
  unlock: 90,
};

/** Steps that ran one after another from `startMs`, up to the one that failed; their log. */
function ranSteps(planned: DeployPlanStep[], startMs: number, failAt: string | null) {
  let at = startMs;
  let failed = false;
  let log = '';
  const steps = planned.map((step): DeployStep => {
    if (failed) return { ...pendingStep(step), state: 'skipped' };
    const durationMs = DURATIONS[step.id.split(':')[0] ?? ''] ?? 1000;
    const startedAt = new Date(at).toISOString();
    at += durationMs;
    failed = step.id === failAt;
    log += step.command === null ? `${step.id}\n` : `$ ${step.command}\n${commandOutput(step.command)}`;
    if (failed) log += FAILED_BUILD_TAIL;
    return { ...step, state: failed ? 'failed' : 'ok', startedAt, durationMs, exitCode: failed ? 1 : 0 };
  });
  return { steps, log, finishedAt: new Date(at).toISOString() };
}

function release(
  folder: FakeDeployFolder,
  at: number,
  commit: DeployCommit,
  fields: Pick<DeployRelease, 'by' | 'deployId' | 'branch' | 'migrationsRan'>,
): DeployRelease {
  const created: DeployRelease = {
    releaseId: releaseIdFor(folder, at, commit.sha),
    sha: commit.sha,
    preparedAt: new Date(at).toISOString(),
    activatedAt: new Date(at + 2 * MINUTE).toISOString(),
    current: false,
    ...fields,
  };
  folder.releases.push(created);
  folder.history.push({
    deployId: fields.deployId ?? '',
    kind: 'deploy',
    releaseId: created.releaseId,
    sha: commit.sha,
    branch: fields.branch,
    by: fields.by ?? TEAMMATE,
    startedAt: created.preparedAt ?? '',
    finishedAt: created.activatedAt ?? '',
    outcome: 'succeeded',
  });
  return created;
}

/** Releases newest first, the newest live; history newest first. */
function settle(folder: FakeDeployFolder): void {
  folder.releases.sort((a, b) => b.releaseId.localeCompare(a.releaseId));
  folder.history.sort((a, b) => b.finishedAt.localeCompare(a.finishedAt));
  folder.releases[0]!.current = true;
  folder.env = true;
  folder.ranMigrations.add(CANNED_MIGRATIONS[0]!.name);
}

/** This machine's two staging runs, the live one with its timeline entry. */
function seedRuns(mock: MockState, target: UsableTarget, folder: FakeDeployFolder, now: number): void {
  const develop = branchCommits('develop', now);
  const [live, before] = folder.releases;
  const planned = [...prepareSteps(target.recipe), ...activateSteps(target.recipe)];
  const shipped = ranSteps(planned, Date.parse(live!.preparedAt!), null);
  const ok = newRun(
    target,
    {
      kind: 'deploy',
      ref: 'develop',
      branch: 'develop',
      sha: live!.sha,
      commitSubject: develop[2]!.subject,
      releaseId: live!.releaseId,
      previousReleaseId: before!.releaseId,
      steps: planned,
    },
    live!.deployId!,
    live!.preparedAt!,
  );
  Object.assign(ok, {
    state: 'succeeded',
    steps: shipped.steps,
    finishedAt: shipped.finishedAt,
    live: true,
    approvalId: 'apr_seed_deploy_1',
  });
  const failedAt = now - 60 * MINUTE;
  const head = develop[0]!;
  const broken = ranSteps(planned, failedAt, 'build:2');
  const failed = newRun(
    target,
    {
      kind: 'deploy',
      ref: 'develop',
      branch: 'develop',
      sha: head.sha,
      commitSubject: head.subject,
      releaseId: releaseIdFor(folder, failedAt, head.sha),
      previousReleaseId: live!.releaseId,
      steps: planned,
    },
    'dep_seed_staging_2',
    new Date(failedAt).toISOString(),
  );
  Object.assign(failed, {
    state: 'failed',
    steps: broken.steps,
    finishedAt: broken.finishedAt,
    failedStep: 'build:2',
    failedTail: FAILED_BUILD_TAIL,
    error: { code: 'TOOL_FAILED', message: 'build:2 exited with code 1', retryable: false },
  });
  folder.history.unshift({
    deployId: failed.deployId,
    kind: 'deploy',
    releaseId: failed.releaseId,
    sha: failed.sha,
    branch: 'develop',
    by: DEPLOY_USER,
    startedAt: failed.startedAt,
    finishedAt: broken.finishedAt,
    outcome: 'failed',
  });
  const [okRecord] = (
    [
      [ok, shipped.log],
      [failed, broken.log],
    ] as const
  ).map(([run, log]) => {
    const record = newRecord(mock, target, run, null);
    record.log = log;
    addRun(mock, record);
    return record;
  });
  const id = 'tl_seed_deploy_1';
  if (okRecord === undefined || mock.timeline.some((row) => row.event.id === id)) return;
  const entry = timelineEntry(okRecord);
  mock.timeline.push({
    seq: ++mock.timelineSeq,
    event: {
      ...entry,
      id,
      at: shipped.finishedAt,
      actor: { kind: 'user' },
      rung: 'confirm',
      rungSource: 'default',
    },
  });
}

/** shop-staging's Activity: yesterday's site change, and a worker change whose validation failed and was reverted. */
/**
 * The site job's nginx file as it wrote it: the text before the hand edit, which Keep live shows the edit from. Its
 * header's hash comes from WebCrypto, so the text is filled in once that resolves, long before anyone opens the page.
 */
function recordedNginx(mock: MockState, target: UsableTarget): Extract<ServerOperation, { kind: 'file' }>[] {
  const found = [...machineOf(mock, target.server.id).files].find(([path]) =>
    path.startsWith('/etc/nginx/sites-available/'),
  );
  if (!found) return [];
  const [path, file] = found;
  const recorded = file.recorded ?? file.body;
  const op: Extract<ServerOperation, { kind: 'file' }> = {
    kind: 'file',
    path,
    owner: 'root',
    group: 'root',
    mode: '0644',
    before: null,
    beforeHash: null,
    after: recorded,
    diff: '',
    drift: 'missing',
  };
  void fullText(path, { ...file, body: recorded, recorded }, sha256Hex).then((text) => {
    op.after = text;
  });
  return [op];
}

function seedJobs(mock: MockState, target: UsableTarget, now: number): void {
  const name = managedName(target.settings.path);
  const environment = { projectId: target.project.id, environmentKey: target.environment.key };
  const jobs = [
    { id: 'job_seed_site_1', area: 'site', minutes: 26 * 60, state: 'succeeded', failed: null },
    { id: 'job_seed_workers_1', area: 'workers', minutes: 3 * 60, state: 'reverted', failed: 'validate' },
  ] as const;
  for (const seed of jobs) {
    const createdAt = new Date(now - seed.minutes * MINUTE).toISOString();
    const job = newJob(
      mock,
      {
        changeSetId: `cs_seed_${seed.id}`,
        serverId: target.server.id,
        serverName: target.server.name,
        request: { area: seed.area, ...environment, action: 'apply' },
        operations: [
          ...(seed.area === 'site' ? recordedNginx(mock, target) : []),
          {
            kind: 'command',
            argv: seed.area === 'site' ? ['nginx', '-t'] : ['supervisorctl', 'avail'],
            sudo: true,
            why: 'validate',
          },
        ],
        riskClass: 'write',
        rung: { rung: 'confirm', source: 'default', team: null },
        context: environment,
        hash: fakeSha(seed.id).padEnd(64, '0'),
        serverReaches: [],
        warnings: [],
        createdAt,
        expiresAt: new Date(now - seed.minutes * MINUTE + 15 * MINUTE).toISOString(),
      },
      seed.id,
      createdAt,
    );
    let failed = false;
    for (const step of job.steps) {
      failed ||= step.id === seed.failed;
      Object.assign(
        step,
        failed && step.id !== seed.failed
          ? { state: 'skipped' }
          : {
              state: step.id === seed.failed ? 'failed' : 'ok',
              startedAt: createdAt,
              durationMs: 40,
              exitCode: step.id === seed.failed ? 1 : 0,
            },
      );
    }
    Object.assign(job, {
      state: seed.state,
      finishedAt: new Date(now - seed.minutes * MINUTE + 9000).toISOString(),
      failedStep: seed.failed,
      reverted: seed.state === 'reverted',
      error:
        seed.failed === null
          ? null
          : { code: 'TOOL_FAILED', message: 'supervisorctl avail exited with code 2', retryable: false },
      failedTail:
        seed.failed === null
          ? null
          : `Error: Format string '%(ENV_X)s' for 'program:${name}-queue.command' contains names which cannot be expanded`,
    });
    addJob(mock, {
      job,
      seq: 0,
      origin: null,
      watchers: new Map(),
      timers: new Set(),
      log: '',
      effect: () => undefined,
    });
  }
}

export function seedDeploy(mock: MockState): void {
  seedProvisionServers(mock);
  if (!mock.projectRecords.has(PROJECT_IDS.shop)) return;
  seedProjectFile(mock);
  seedFleetServers(mock);
  let staging: UsableTarget;
  let production: UsableTarget;
  let fleet: UsableTarget;
  try {
    staging = usableTarget(mock, PROJECT_IDS.shop, 'staging');
    production = usableTarget(mock, PROJECT_IDS.shop, 'production');
    fleet = usableTarget(mock, PROJECT_IDS.shop, FLEET.key);
  } catch {
    return; // the links or the recipe changed since: nothing to seed onto
  }
  // This machine approved staging's and the fleet's recipes already, so the demo deploys straight away; production
  // still asks.
  rememberApproval(mock, staging);
  rememberApproval(mock, fleet);
  const now = mock.now().getTime();
  const ago = (minutes: number): number => now - minutes * MINUTE;

  const stagingFolder = deployFolder(mock, staging.server.id, staging.settings.path);
  const develop = branchCommits('develop', now);
  const branch = 'develop';
  release(stagingFolder, ago(3 * 24 * 60), develop[6]!, {
    by: TEAMMATE,
    deployId: 'dep_seed_sam_1',
    branch,
    migrationsRan: 0,
  });
  release(stagingFolder, ago(24 * 60), develop[4]!, {
    by: TEAMMATE,
    deployId: 'dep_seed_sam_2',
    branch,
    migrationsRan: 0,
  });
  release(stagingFolder, ago(120), develop[2]!, {
    by: DEPLOY_USER,
    deployId: 'dep_seed_staging_1',
    branch,
    migrationsRan: 1,
  });
  settle(stagingFolder);
  seedRuns(mock, staging, stagingFolder, now);
  seedEnv(stagingFolder, currentRelease(stagingFolder)?.releaseId ?? null);
  seedMachines(mock);
  seedTimers(mock, staging.server.id, machineOf(mock, staging.server.id));
  seedJobs(mock, staging, now);

  const productionFolder = deployFolder(mock, production.server.id, production.settings.path);
  const main = branchCommits('main', now);
  release(productionFolder, ago(6 * 24 * 60), main[5]!, {
    by: TEAMMATE,
    deployId: 'dep_seed_sam_3',
    branch: 'main',
    migrationsRan: 0,
  });
  release(productionFolder, ago(2 * 24 * 60), main[3]!, {
    by: TEAMMATE,
    deployId: 'dep_seed_sam_4',
    branch: 'main',
    migrationsRan: 1,
  });
  settle(productionFolder);
  productionFolder.lock = {
    deployId: 'dep_seed_sam_5',
    by: TEAMMATE,
    state: 'prepared',
    since: new Date(ago(120)).toISOString(),
    ownerGone: true,
  };

  for (const server of fleet.servers) {
    const folder = deployFolder(mock, server.id, fleet.settings.path);
    release(folder, ago(4 * 24 * 60), main[4]!, {
      by: TEAMMATE,
      deployId: 'dep_seed_sam_6',
      branch: 'main',
      migrationsRan: 0,
    });
    settle(folder);
  }
}
