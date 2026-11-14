import {
  isUntrustedBranchRun,
  suiteError,
  type BranchPlan,
  type BranchPlanRequest,
  type BranchPlanStep,
  type BranchRefs,
  type BranchRunOutcome,
  type BranchRunState,
  type BranchStepState,
  type BranchWarning,
  type PreviewRequiredData,
  type RiskClass,
  type Site,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { folderName, projectRecord } from '#mock-core/runtime/projects';
import { sha256Hex } from '#mock-core/runtime/hash';
import { effective, requireApproval } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { phpRuntimes, pickPhp } from './detect';
import { BRANCH_RUN_LOG, DIRTY_WORKTREES, FAKE_BRANCH_REFS } from './fixtures';
import { appendLog } from './logs';
import { assignPorts, forgetSite } from './sites';
import { startProcesses, stop } from './supervise';
import {
  approvalContextOf,
  broadcastChanged,
  folderOf,
  mainSiteOf,
  siteRecord,
  sitesOf,
  siteView,
  slugOf,
  uniqueSlug,
  type SiteRecord,
} from './store';

// Run branch in the mock (local sites design §9; WP 13.1's seam for `review`): a canned plan per kind, hashed as the
// core hashes it, applied step by step with progress events and a line per step in the site's run log. A branch named
// `fail-<step>` fails at that step, so a window can show both outcomes; feature-x's worktree is dirty, so removing it
// asks for its name typed. Nothing here runs git or touches a database.

interface BranchRun {
  runId: string;
  siteId: string;
  timers: Set<ReturnType<typeof setTimeout>>;
  origin: OriginPort;
  step: string | null;
}

interface MockPlans {
  plans: Map<string, { request: BranchPlanRequest; plan: BranchPlan }>;
  runs: Map<string, BranchRun>;
}

const plansByMock = new WeakMap<MockState, MockPlans>();

function plansOf(mock: MockState): MockPlans {
  let found = plansByMock.get(mock);
  if (!found) {
    const created: MockPlans = { plans: new Map(), runs: new Map() };
    found = created;
    plansByMock.set(mock, created);
    mock.lifecycle.closed.push(() => {
      for (const run of created.runs.values()) for (const timer of run.timers) clearTimeout(timer);
      created.runs.clear();
    });
  }
  return found;
}

const ROUTER = 8180;

/** JSON with sorted keys: the plan's canonical form, which its id hashes. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

const databaseName = (main: string, slug: string): string =>
  `${main}_${slug.replace(/-/g, '_')}`.slice(0, 63);

function linkedConnection(mock: MockState, projectId: string, environmentKey: string): string | null {
  return (
    mock.projectLinks.find(
      (link) =>
        link.projectId === projectId &&
        link.environmentKey === environmentKey &&
        link.applet === 'database' &&
        link.kind === 'connection',
    )?.targetId ?? null
  );
}

const step = (id: string, title: string, argv: string[] | null = null, network = false): BranchPlanStep => ({
  id,
  title,
  argv,
  network,
});

/** The plan's rung; `typedText` only when apply needs `typed` (a dirty worktree's remove): requireApproval's own
 * prompt asks a `typed` rung, as everywhere else. */
function approvalFor(
  mock: MockState,
  site: { projectId: string | null; environmentKey: string | null; name: string },
  riskClass: RiskClass,
  typedText: string | null = null,
): BranchPlan['approval'] {
  const rung = effective(mock, approvalContextOf(site)).policy.rungs[riskClass];
  return { riskClass, rung, typedText };
}

async function withId(plan: Omit<BranchPlan, 'planId'>): Promise<BranchPlan> {
  return { planId: await sha256Hex(canonical(plan)), ...plan };
}

async function createPlan(
  mock: MockState,
  request: Extract<BranchPlanRequest, { kind: 'create' }>,
): Promise<BranchPlan> {
  const project = projectRecord(mock, request.projectId);
  const main = mainSiteOf(mock, request.projectId);
  const environmentKey = request.environmentKey ?? main?.environmentKey ?? 'local';
  const rootPath = main?.rootPath ?? project.rootPath;
  const slug = slugOf(request.branch, 'branch');
  const mainSlug = main?.slug ?? slugOf(project.name);
  const worktreePath = `${rootPath.replace(/[\\/][^\\/]+$/, '')}/${folderName(rootPath)}.worktrees/${slug}`;
  const url = `http://${slug}.${mainSlug}.localhost:${ROUTER}`;
  const folder = main ? folderOf(mock, main) : null;
  const php =
    pickPhp(phpRuntimes(mock), main?.phpSetting ?? '', folder?.phpConstraint ?? null).runtime?.binary ??
    'php';
  const pm = folder?.packageManager ?? 'npm';
  const mode = request.database ?? 'seed';
  // A run of code that may be someone else's (the core's rules since #172 and #177): never a copy of the main
  // database, a warning that says so, and the main .env's secrets withheld, its APP_KEY a new one.
  const untrusted = isUntrustedBranchRun(request);
  if (untrusted && mode === 'copy')
    throw suiteError(
      'INVALID_INPUT',
      'Copying would hand the main database to the pull request’s code: choose seed, migrate or empty',
    );
  const connectionId = linkedConnection(mock, request.projectId, environmentKey);
  const name = databaseName(project.name.replace(/[^a-z0-9_]/gi, '_').toLowerCase(), slug);
  // A copy never replaces a database that exists already, as the core's (review of #392, B2; 2.37.0).
  if (mode === 'copy' && connectionId !== null && mock.server(connectionId).databases.has(name))
    throw suiteError('INVALID_INPUT', `${name} exists already: remove it first, or choose another database`, {
      data: { reason: 'targetExists' },
    });
  const warnings: BranchWarning[] = [];
  if (connectionId === null) warnings.push('noConnection');
  if (untrusted) warnings.push('fork');
  if (request.branch === 'main') warnings.push('branchCheckedOut');
  const ref = request.remoteRef ?? `refs/heads/${request.branch}`;
  const steps = [
    ...(request.remoteRef === undefined
      ? []
      : [step('fetch', 'Fetch the branch', ['git', 'fetch', '--', 'origin', request.remoteRef], true)]),
    // A pull request is checked out detached at what was fetched, so its name never clashes with a local branch.
    step(
      'worktree',
      'Create the worktree',
      request.remoteRef?.startsWith('refs/pull/')
        ? ['git', 'worktree', 'add', '--detach', '--', worktreePath, 'FETCH_HEAD']
        : ['git', 'worktree', 'add', '--', worktreePath, request.branch],
    ),
    step('env', 'Write the branch’s .env'),
    step('vendor', 'Install Composer packages', [php, 'composer', 'install', '--no-interaction'], true),
    ...(folder?.packageManager ? [step('nodeModules', 'Install npm packages', [pm, 'ci'], true)] : []),
    step('database', `Create the database ${name}`),
    ...(mode === 'empty' ? [] : [step('migrate', 'Migrate', [php, 'artisan', 'migrate', '--force'])]),
    ...(mode === 'seed' ? [step('seed', 'Seed', [php, 'artisan', 'db:seed', '--force'])] : []),
    ...(folder?.kind === 'laravel'
      ? [step('setup.1', 'Link the storage folder', [php, 'artisan', 'storage:link'])]
      : []),
    ...(folder?.vite ? [step('build.1', 'Build the assets', [pm, 'run', 'build'])] : []),
    step('start', 'Start the site'),
  ];
  const env: BranchPlan['env'] = [
    { key: 'APP_URL', from: folder?.appUrl ?? null, to: url, masked: false },
    { key: 'DB_DATABASE', from: project.name, to: name, masked: false },
    { key: 'SESSION_DOMAIN', from: '.shop.test', to: null, masked: false },
    // A URL with a password: shown masked, with no values (§4.9).
    ...(folder?.database ? [{ key: 'DATABASE_URL', from: null, to: null, masked: true }] : []),
    // The fake .env always has an APP_KEY: an untrusted run gets a new one, shown with no value.
    ...(untrusted ? [{ key: 'APP_KEY', from: null, to: null, masked: true }] : []),
  ];
  // An untrusted run gets its secret-looking values written empty, and says so.
  if (untrusted && env.some((row) => row.masked)) warnings.push('secretsWithheld');
  return withId({
    kind: 'create',
    site: { name: request.branch, slug, url, worktreePath },
    head: {
      ref,
      sha:
        request.remoteRef === undefined
          ? (await sha256Hex(ref)).slice(0, 40)
          : (request.pullRequest?.headSha ?? null),
    },
    pullRequest: request.pullRequest ?? null,
    steps,
    env,
    database: {
      engine: 'mysql',
      name,
      connectionId,
      statements: [`CREATE DATABASE \`${name}\``],
      confirmation: null,
    },
    approval: approvalFor(
      mock,
      { projectId: request.projectId, environmentKey, name: request.branch },
      'execute',
    ),
    warnings,
  });
}

function branchSite(mock: MockState, siteId: string): SiteRecord {
  const record = siteRecord(mock, siteId);
  if (record.branch === null) throw suiteError('INVALID_INPUT', `${record.name} isn’t a branch site`);
  return record;
}

async function sitePlan(
  mock: MockState,
  kind: 'resetDatabase' | 'remove',
  siteId: string,
): Promise<BranchPlan> {
  const record = branchSite(mock, siteId);
  const branch = record.branch!;
  const site = siteView(mock, record);
  const database = branch.database;
  const dirty = kind === 'remove' && DIRTY_WORKTREES.has(branch.worktreePath);
  const statements = database
    ? kind === 'remove'
      ? [`DROP DATABASE \`${database.name}\``]
      : [`DROP DATABASE \`${database.name}\``, `CREATE DATABASE \`${database.name}\``]
    : [];
  const steps =
    kind === 'remove'
      ? [
          step('stop', 'Stop the site'),
          step('dropDatabase', database ? `Drop the database ${database.name}` : 'No database to drop'),
          step('removeWorktree', 'Remove the worktree', [
            'git',
            'worktree',
            'remove',
            ...(dirty ? ['--force'] : []),
            '--',
            branch.worktreePath,
          ]),
          step('forget', 'Forget the site'),
        ]
      : [
          step('database', database ? `Recreate the database ${database.name}` : 'Recreate the database'),
          step('migrate', 'Migrate', ['php', 'artisan', 'migrate', '--force']),
          step('seed', 'Seed', ['php', 'artisan', 'db:seed', '--force']),
        ];
  return withId({
    kind,
    site: { name: record.name, slug: branch.slug, url: site.url ?? '', worktreePath: branch.worktreePath },
    head: { ref: branch.ref, sha: branch.head.sha },
    pullRequest: null,
    steps,
    env: [],
    database: database
      ? {
          engine: database.engine,
          name: database.name,
          connectionId: database.connectionId,
          statements,
          confirmation: null,
        }
      : null,
    approval: approvalFor(mock, record, 'destructive', dirty ? record.name : null),
    warnings: dirty ? ['dirtyWorktree'] : [],
  });
}

/**
 * Review Phase 2 plan §1.2 item 1: moving a running branch site to the head the user reviewed. It fetches (a pull
 * request's ref), checks the commit out in the worktree, installs, migrates without seeding, builds and restarts, and
 * keeps the branch database. The core plans it from review Phase 2 PR 8.
 */
async function updatePlan(
  mock: MockState,
  request: Extract<BranchPlanRequest, { kind: 'update' }>,
): Promise<BranchPlan> {
  const record = branchSite(mock, request.siteId);
  const branch = record.branch!;
  const site = siteView(mock, record);
  const folder = folderOf(mock, record);
  const pm = folder?.packageManager ?? 'npm';
  const target = request.pullRequest?.headSha ?? 'FETCH_HEAD';
  const steps = [
    ...(branch.ref.startsWith('refs/')
      ? [step('fetch', 'Fetch the branch', ['git', 'fetch', '--', 'origin', branch.ref], true)]
      : []),
    step('checkout', 'Check out the new head', ['git', 'checkout', '--detach', target]),
    step('vendor', 'Install Composer packages', ['php', 'composer', 'install', '--no-interaction'], true),
    ...(folder?.packageManager ? [step('nodeModules', 'Install npm packages', [pm, 'ci'], true)] : []),
    step('migrate', 'Migrate', ['php', 'artisan', 'migrate', '--force']),
    ...(folder?.vite ? [step('build.1', 'Build the assets', [pm, 'run', 'build'])] : []),
    step('restart', 'Restart the site'),
  ];
  return withId({
    kind: 'update',
    site: { name: record.name, slug: branch.slug, url: site.url ?? '', worktreePath: branch.worktreePath },
    head: { ref: branch.ref, sha: request.pullRequest?.headSha ?? null },
    pullRequest: request.pullRequest ?? null,
    steps,
    env: [],
    database: null,
    approval: approvalFor(mock, record, 'execute'),
    warnings: request.pullRequest?.fork ? ['fork'] : [],
  });
}

function build(mock: MockState, request: BranchPlanRequest): Promise<BranchPlan> {
  if (request.kind === 'create') return createPlan(mock, request);
  if (request.kind === 'update') return updatePlan(mock, request);
  return sitePlan(mock, request.kind, request.siteId);
}

/** sites.branches.plan: reads only. The plan is kept so apply can rebuild and compare it. */
export async function planBranch(mock: MockState, request: BranchPlanRequest): Promise<BranchPlan> {
  const plan = await build(mock, request);
  plansOf(mock).plans.set(plan.planId, { request, plan });
  return plan;
}

const previewRequired = (reason: PreviewRequiredData['reason']): Error =>
  suiteError('PREVIEW_REQUIRED', 'The plan changed. Review it again before running it.', {
    data: { riskClass: 'execute', target: 'branch', reason } satisfies PreviewRequiredData,
  });

const SUMMARY: Readonly<Record<BranchPlan['kind'], string>> = {
  create: 'Run branch',
  remove: 'Remove branch site',
  resetDatabase: 'Reset the database of',
  update: 'Update branch site',
};

/** sites.branches.apply: rebuilds the plan, refuses one that changed, asks its rung, then plays its steps. */
export async function applyBranch(
  mock: MockState,
  params: { planId: string; typed?: string },
  origin: OriginPort,
  signal: AbortSignal,
): Promise<{ runId: string; siteId: string }> {
  const kept = plansOf(mock).plans.get(params.planId);
  if (!kept) throw previewRequired('missing');
  const rebuilt = await build(mock, kept.request);
  if (rebuilt.planId !== params.planId) throw previewRequired('mismatch');
  const plan = rebuilt;
  const { request } = kept;
  if (plan.approval.typedText !== null && params.typed !== plan.approval.typedText)
    throw suiteError('INVALID_INPUT', `Type ${plan.approval.typedText} to confirm`);
  // The environment the run's site belongs to: the request's, else the main site's.
  const site =
    request.kind === 'create'
      ? {
          projectId: request.projectId,
          environmentKey:
            request.environmentKey ?? mainSiteOf(mock, request.projectId)?.environmentKey ?? 'local',
          name: plan.site.name,
        }
      : siteRecord(mock, request.siteId);
  await requireApproval(
    mock,
    {
      applet: 'sites',
      riskClass: plan.approval.riskClass,
      target: plan.site.name,
      context: approvalContextOf(site),
      summary: `${SUMMARY[plan.kind]} ${plan.site.name}`,
    },
    origin,
    signal,
  );
  plansOf(mock).plans.delete(params.planId);
  const siteId = request.kind === 'create' ? createBranchSite(mock, plan, request) : request.siteId;
  const run: BranchRun = { runId: mock.runtimeId('branch'), siteId, timers: new Set(), origin, step: null };
  plansOf(mock).runs.set(run.runId, run);
  play(mock, run, plan, request, 0);
  return { runId: run.runId, siteId };
}

/**
 * A create run's branch site, recorded before its first step: a run that fails keeps it, with `branch.run` saying
 * where, so its remove plan can clean up and `review` can show "failed at migrate" after a reload.
 */
function createBranchSite(
  mock: MockState,
  plan: BranchPlan,
  request: Extract<BranchPlanRequest, { kind: 'create' }>,
): string {
  const main = mainSiteOf(mock, request.projectId);
  const id = mock.id();
  const record: SiteRecord = {
    id,
    name: plan.site.name,
    slug: uniqueSlug(mock, `${plan.site.slug}-${main?.slug ?? 'site'}`),
    rootPath: plan.site.worktreePath,
    projectId: request.projectId,
    environmentKey: request.environmentKey ?? main?.environmentKey ?? null,
    phpSetting: main?.phpSetting ?? '',
    processes: {},
    branch: {
      name: request.branch,
      slug: plan.site.slug,
      ref: plan.head.ref,
      head: {
        sha: plan.head.sha ?? 'a'.repeat(40),
        subject: request.pullRequest
          ? `Pull request #${request.pullRequest.number}`
          : `Head of ${request.branch}`,
        fetchedAt: request.remoteRef === undefined ? null : mock.iso(),
      },
      mainSiteId: main?.id ?? id,
      worktreePath: plan.site.worktreePath,
      database: plan.database
        ? {
            engine: plan.database.engine,
            name: plan.database.name,
            connectionId: plan.database.connectionId,
            file: null,
            createdBy: 'sites',
          }
        : null,
      run: null,
    },
  };
  assignPorts(mock, record);
  sitesOf(mock).records.set(id, record);
  broadcastChanged(mock, id, 'created');
  return id;
}

/** Records where the run is on its site; `announce` persists it and tells every window. */
function track(mock: MockState, run: BranchRun, state: BranchRunState, announce: boolean): void {
  const branch = sitesOf(mock).records.get(run.siteId)?.branch;
  if (!branch || run.step === null) return;
  branch.run = { runId: run.runId, step: run.step, state };
  if (announce) broadcastChanged(mock, run.siteId, 'updated');
}

/** The step a `fail-<step>` branch fails at. */
const failingStep = (plan: BranchPlan): string | null =>
  /^fail-([a-zA-Z]+)/.exec(plan.site.name)?.[1] ?? null;

function progress(mock: MockState, run: BranchRun, state: BranchStepState, detail?: string): void {
  if (run.step === null) return;
  mock.events.toOrigin(run.origin, 'sites.branches.progress', {
    runId: run.runId,
    siteId: run.siteId,
    step: run.step,
    state,
    ...(detail === undefined ? {} : { detail }),
  });
}

/** Lines in the run's log, while its site is there (a remove's last step forgets the site and its logs). */
function runLog(mock: MockState, run: BranchRun, lines: string[]): void {
  if (sitesOf(mock).records.has(run.siteId)) appendLog(mock, run.siteId, BRANCH_RUN_LOG, lines);
}

function play(
  mock: MockState,
  run: BranchRun,
  plan: BranchPlan,
  request: BranchPlanRequest,
  index: number,
): void {
  const current = plan.steps[index];
  if (!current) {
    finish(mock, run, request);
    return;
  }
  run.step = current.id;
  track(mock, run, 'running', index === 0);
  progress(mock, run, 'running');
  runLog(mock, run, [`— ${current.title} —`, ...(current.argv ? [`$ ${current.argv.join(' ')}`] : [])]);
  const timer = setTimeout(() => {
    run.timers.delete(timer);
    if (failingStep(plan) === current.id) {
      runLog(mock, run, [`${current.title} failed: exit code 1`]);
      progress(mock, run, 'failed', `${current.title} failed`);
      end(mock, run, 'failed');
      return;
    }
    progress(mock, run, 'done');
    play(mock, run, plan, request, index + 1);
  }, mock.scenario.stepMs);
  run.timers.add(timer);
}

const RUN_STATE: Readonly<Record<BranchRunOutcome, BranchRunState>> = {
  ok: 'done',
  failed: 'failed',
  cancelled: 'cancelled',
};

function end(mock: MockState, run: BranchRun, outcome: BranchRunOutcome): void {
  for (const timer of run.timers) clearTimeout(timer);
  plansOf(mock).runs.delete(run.runId);
  track(mock, run, RUN_STATE[outcome], true);
  mock.events.toOrigin(run.origin, 'sites.branches.finished', {
    runId: run.runId,
    siteId: run.siteId,
    outcome,
    ...(outcome === 'ok' || run.step === null ? {} : { step: run.step }),
  });
}

/** The run's effect on the records: the branch site starts, or it goes. A reset keeps it as it is. */
function finish(mock: MockState, run: BranchRun, request: BranchPlanRequest): void {
  if (request.kind === 'remove') {
    stop(mock, run.siteId);
    forgetSite(mock, run.siteId);
  } else if (request.kind === 'create') {
    const record = sitesOf(mock).records.get(run.siteId);
    if (record) startProcesses(mock, record);
  } else if (request.kind === 'update') {
    // The site now serves the head the plan named, and runs again on it.
    const record = sitesOf(mock).records.get(run.siteId);
    if (record?.branch) {
      record.branch.head = {
        sha: request.pullRequest?.headSha ?? record.branch.head.sha,
        subject: request.pullRequest
          ? `Pull request #${request.pullRequest.number}`
          : record.branch.head.subject,
        fetchedAt: mock.iso(),
      };
      stop(mock, record.id);
      startProcesses(mock, record);
    }
  }
  end(mock, run, 'ok');
}

/** sites.branches.cancel: stops the running step and keeps what was done. Only the window that applied may cancel. */
export function cancelBranch(mock: MockState, runId: string, origin: OriginPort): void {
  const run = plansOf(mock).runs.get(runId);
  if (!run || run.origin.id !== origin.id) throw suiteError('NOT_FOUND', `Branch run ${runId} not found`);
  end(mock, run, 'cancelled');
}

/** sites.branches.get: how `review` finds the site it ran. */
export function branchSiteOf(mock: MockState, projectId: string, branch: string): Site | null {
  projectRecord(mock, projectId);
  const record = [...sitesOf(mock).records.values()].find(
    (r) => r.projectId === projectId && r.branch?.name === branch,
  );
  return record ? siteView(mock, record) : null;
}

/** sites.branches.refs: the fake repository's branches, read where a create plan would read them. */
export function branchRefsOf(mock: MockState, projectId: string): BranchRefs {
  const project = projectRecord(mock, projectId);
  const rootPath = mainSiteOf(mock, projectId)?.rootPath ?? project.rootPath;
  return structuredClone(FAKE_BRANCH_REFS[rootPath] ?? { local: [], remote: [] });
}
