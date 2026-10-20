import {
  DEPLOY_FINAL_STATES,
  DEPLOY_OUTPUT_EVENT_MAX_BYTES,
  DEPLOY_RELEASE_ID_PATTERN,
  DeployRunSummarySchema,
  suiteError,
  type DeployLockedData,
  type DeployRun,
  type DeployRunState,
  type DeployRunSummary,
  type DeployStep,
  type EventPayload,
  type RoutedEvent,
} from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import { branchCommits, CANNED_MIGRATIONS, commandOutput, DEPLOY_USER, FAILED_BUILD_TAIL } from './canned';
import { releaseIdFor } from './plan';
import { notify, recordHistory, recordTimeline } from './records';
import { clampBytes } from './refusals';
import {
  currentRelease,
  deployFolder,
  deployStore,
  environmentKeyOf,
  stopTimers,
  type FakeDeployFolder,
  type RunRecord,
} from './store';

// Playing a run's stage in the mock (deploy applet design §3.4, §3.7): its events, what each step prints and changes
// on the fake Server, and how a run ends. Timers stand in for the script on the server.

export type FinalState = Exclude<DeployRunState, 'preparing' | 'awaitingApproval' | 'running' | 'detached'>;

export const isFinal = (state: DeployRunState): boolean => DEPLOY_FINAL_STATES.includes(state);

/** The run as the API returns it: `serverId` is null once the Server record is gone. */
export const runView = (mock: MockState, run: DeployRun): DeployRun => ({
  ...structuredClone(run),
  serverId: run.serverId !== null && mock.savedServers.has(run.serverId) ? run.serverId : null,
});

export const summaryOf = (mock: MockState, run: DeployRun): DeployRunSummary =>
  DeployRunSummarySchema.parse(runView(mock, run));

export const labelOf = (run: DeployRun): string => `${run.serverName}:${run.path}`;

export const folderOf = (mock: MockState, record: RunRecord): FakeDeployFolder =>
  deployFolder(mock, record.serverId, record.run.path);

// ── Events ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Output and step events go to the starting window and the watching ones (§3.8). */
function toWindows<E extends RoutedEvent>(
  mock: MockState,
  record: RunRecord,
  event: E,
  payload: EventPayload<E>,
): void {
  const sent = new Set<string>();
  for (const origin of [record.origin, ...record.watchers.values()]) {
    if (origin === null || sent.has(origin.id)) continue;
    sent.add(origin.id);
    mock.events.toOrigin(origin, event, payload);
  }
}

export function changed(mock: MockState, record: RunRecord): void {
  mock.events.broadcast('deploy.run.changed', { run: summaryOf(mock, record.run) });
}

/** Appends to the log and sends it on, at most DEPLOY_OUTPUT_EVENT_MAX_BYTES an event. */
export function print(mock: MockState, record: RunRecord, stepId: string | null, text: string): void {
  record.log += text;
  for (let rest = text; rest !== '';) {
    const chunk = clampBytes(rest, DEPLOY_OUTPUT_EVENT_MAX_BYTES);
    rest = rest.slice(chunk.length);
    toWindows(mock, record, 'deploy.run.output', { deployId: record.run.deployId, stepId, text: chunk });
  }
}

function setStep(mock: MockState, record: RunRecord, step: DeployStep, patch: Partial<DeployStep>): void {
  Object.assign(step, patch);
  toWindows(mock, record, 'deploy.run.step', { deployId: record.run.deployId, step: structuredClone(step) });
}

// ── The fake server ─────────────────────────────────────────────────────────────────────────────────────────────

export function refuseLocked(folder: FakeDeployFolder, label: string): void {
  const lock = folder.lock;
  if (lock)
    throw suiteError(
      'DEPLOY_LOCKED',
      `${lock.by} is deploying to ${label} (${lock.state} since ${lock.since})`,
      {
        hint: 'Wait for that deploy to finish, or break the lock if it was abandoned.',
        data: {
          deployId: lock.deployId,
          by: lock.by,
          state: lock.state,
          since: lock.since,
          reason: 'locked',
        } satisfies DeployLockedData,
      },
    );
}

function makeCurrent(folder: FakeDeployFolder, releaseId: string, at: string): void {
  for (const release of folder.releases) {
    release.current = release.releaseId === releaseId;
    if (release.current) release.activatedAt = at;
  }
}

/** Keeps the `keep` newest releases, the live one and the one before it; only release-named folders go. */
function prune(folder: FakeDeployFolder, keep: number, previous: string | null): string[] {
  const live = currentRelease(folder)?.releaseId;
  const kept = new Set(folder.releases.slice(0, keep).map((r) => r.releaseId));
  const removed = folder.releases.filter(
    (r) =>
      !kept.has(r.releaseId) &&
      r.releaseId !== live &&
      r.releaseId !== previous &&
      DEPLOY_RELEASE_ID_PATTERN.test(r.releaseId),
  );
  folder.releases = folder.releases.filter((r) => !removed.includes(r));
  return removed.map((r) => r.releaseId);
}

// ── Playing a stage ─────────────────────────────────────────────────────────────────────────────────────────────

/** One timer's work; `false` stops the stage. */
export type Tick = () => boolean | void;

const tickMs = (mock: MockState): number =>
  10 + Math.floor(mock.rng() * 15) + mock.scenario.latency(mock.rng);

export function play(mock: MockState, record: RunRecord, ticks: readonly Tick[], index = 0): void {
  const tick = ticks[index];
  if (!tick) return;
  const timer = setTimeout(() => {
    record.timers.delete(timer);
    if (tick() !== false) play(mock, record, ticks, index + 1);
  }, tickMs(mock));
  record.timers.add(timer);
}

/** What a step prints when it starts; `prune` prunes here, so it can say what went. */
function stepText(mock: MockState, record: RunRecord, step: DeployStep): string {
  const { run, recipe } = record;
  const sha = (run.sha ?? '').slice(0, 7);
  if (step.command !== null) {
    const ran = step.id === 'migrate' ? record.pending.map((name) => `  ${name} DONE\n`).join('') : '';
    return `$ ${step.command}\n${commandOutput(step.command)}${ran}`;
  }
  switch (step.id) {
    case 'lock':
      return `Locked ${run.path} for ${DEPLOY_USER}\n`;
    case 'fetch':
      return `Fetching ${recipe.repository ?? '(no repository)'}\n`;
    case 'checkout':
      return `Checked out ${sha} into releases/${run.releaseId ?? '?'}\n`;
    case 'shared':
      return recipe.shared.map((path) => `Linked shared/${path}\n`).join('');
    case 'pretend': {
      if (record.previewFails)
        return 'Previewing the migrations failed: the database refused the connection\n';
      const ran = folderOf(mock, record).ranMigrations;
      const pending = CANNED_MIGRATIONS.filter((m) => !ran.has(m.name)).length;
      return `${pending} pending migration${pending === 1 ? '' : 's'}\n`;
    }
    case 'switch':
      return `current → releases/${run.releaseId ?? '?'}\n`;
    case 'health':
      return `GET ${recipe.healthCheck?.url ?? '/'}\n`;
    case 'prune': {
      const removed = prune(folderOf(mock, record), recipe.keepReleases, run.previousReleaseId);
      return removed.length === 0
        ? 'Nothing to prune\n'
        : removed.map((id) => `Removed releases/${id}\n`).join('');
    }
    case 'unlock':
      return `Unlocked ${run.path}\n`;
    default:
      return '';
  }
}

/** What a step changes on the server once it succeeded. */
function stepDone(mock: MockState, record: RunRecord, step: DeployStep): void {
  const { run } = record;
  const folder = folderOf(mock, record);
  switch (step.id) {
    case 'fetch': {
      const head = branchCommits(run.ref ?? '', mock.now().getTime())[0]!;
      run.sha = head.sha;
      run.commitSubject = head.subject;
      run.releaseId = releaseIdFor(folder, mock.now().getTime(), head.sha);
      print(mock, record, step.id, `${run.ref ?? '?'} → ${head.sha.slice(0, 7)}\n`);
      return changed(mock, record);
    }
    case 'checkout':
      folder.releases.unshift({
        releaseId: run.releaseId ?? '',
        sha: run.sha,
        branch: run.branch,
        deployId: run.deployId,
        by: DEPLOY_USER,
        preparedAt: mock.iso(),
        activatedAt: null,
        migrationsRan: 0,
        current: false,
      });
      folder.releases.sort((a, b) => b.releaseId.localeCompare(a.releaseId));
      return;
    case 'shared':
      folder.env = true;
      return;
    case 'migrate': {
      for (const name of record.pending) folder.ranMigrations.add(name);
      const release = folder.releases.find((r) => r.releaseId === run.releaseId);
      if (release) release.migrationsRan = record.pending.length;
      return;
    }
    case 'switch':
      makeCurrent(folder, run.releaseId ?? '', mock.iso());
      run.live = true;
      return changed(mock, record);
    case 'unlock':
      if (folder.lock?.deployId === run.deployId) folder.lock = null;
      return;
    default:
      return;
  }
}

/** A step that failed ends the run: a failed health check switches back to the release before it first (§3.4). */
function failStep(mock: MockState, record: RunRecord, step: DeployStep, durationMs: number): false {
  const { run, recipe } = record;
  const exitCode = step.id === 'health' ? 22 : step.id === 'fetch' ? 128 : 1;
  setStep(mock, record, step, { state: 'failed', durationMs, exitCode });
  let tail = FAILED_BUILD_TAIL;
  if (step.id === 'fetch') tail = 'fatal: no repository to fetch from\n';
  if (step.id === 'health') {
    tail = `GET ${recipe.healthCheck?.url ?? '/'} → 500\nNo ${recipe.healthCheck?.expectStatus ?? 200} within ${recipe.healthCheck?.timeoutSeconds ?? 30}s\n`;
    const previous = run.previousReleaseId;
    if (previous !== null) {
      makeCurrent(folderOf(mock, record), previous, mock.iso());
      run.revertedTo = previous;
      run.live = false;
    }
  }
  print(mock, record, step.id, tail);
  if (run.revertedTo !== null)
    print(mock, record, null, `Switched current back to releases/${run.revertedTo}\n`);
  run.failedStep = step.id;
  run.failedTail = tail;
  run.error = { code: 'TOOL_FAILED', message: `${step.id} exited with code ${exitCode}`, retryable: false };
  finish(mock, record, 'failed');
  return false;
}

export function stepTicks(mock: MockState, record: RunRecord, step: DeployStep): Tick[] {
  let started = 0;
  return [
    () => {
      started = mock.now().getTime();
      setStep(mock, record, step, { state: 'running', startedAt: mock.iso() });
      print(mock, record, step.id, stepText(mock, record, step));
    },
    () => {
      const durationMs = Math.max(0, mock.now().getTime() - started);
      if (record.failAt === step.id) return failStep(mock, record, step, durationMs);
      // A failed preview doesn't stop the deploy: the step ends ok, as the core's runner reports it, and the plan says
      // so and asks at the typed rung at least (§3.5).
      stepDone(mock, record, step);
      setStep(mock, record, step, { state: 'ok', durationMs, exitCode: 0 });
    },
  ];
}

export const recipeText = (record: RunRecord): string => JSON.stringify(record.recipe, null, 2);

/** Ends the run: the lock goes, a release that never went live goes with its folder, and the records follow. */
export function finish(mock: MockState, record: RunRecord, state: FinalState): void {
  stopTimers(record);
  const { run } = record;
  for (const step of run.steps)
    if (step.state === 'running' || step.state === 'pending')
      setStep(mock, record, step, { state: state === 'failed' ? 'skipped' : 'cancelled' });
  run.state = state;
  run.finishedAt = mock.iso();
  const folder = folderOf(mock, record);
  if (folder.lock?.deployId === run.deployId) folder.lock = null;
  if (state !== 'succeeded' && run.kind === 'deploy')
    folder.releases = folder.releases.filter((r) => r.releaseId !== run.releaseId || r.activatedAt !== null);
  recordHistory(folder, run);
  if (state === 'succeeded' && run.kind === 'deploy')
    deployStore(mock).lastRecipes.set(
      environmentKeyOf(run.projectId, run.environmentKey),
      recipeText(record),
    );
  if (record.recorded) recordTimeline(mock, record);
  if (state === 'succeeded') notify(mock, record, 'finished');
  if (state === 'failed') notify(mock, record, 'failed');
  changed(mock, record);
}
