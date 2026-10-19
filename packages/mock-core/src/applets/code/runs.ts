import {
  CODE_FAILURE_STATUSES,
  runLevel,
  suiteError,
  type CodeRunEvent,
  type CodeRunLevel,
  type CodeRunOutcome,
  type CodeRunTarget,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { projectRecord } from '#mock-core/runtime/projects';
import { requireApproval } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { cannedRun, PHP_VERSION, type CannedContext, type CannedStep } from './canned';
import { environmentTarget } from './environments';
import { FAKE_CODE_FOLDERS, FAKE_PHP, type FakeCodeFolder, type FakePhp } from './fixtures';
import { scratchpad } from './scratchpads';

// code.run and code.cancel in the mock (run-code design §3.1, §3.3): the same target resolution, protection and event
// routing as the core, playing a canned script instead of PHP.

export interface CodeRunParams {
  code: string;
  scratchpadId?: string | undefined;
  projectId?: string | undefined;
  environmentKey?: string | undefined;
  target?: CodeRunTarget | undefined;
  level?: CodeRunLevel | undefined;
  rollback?: boolean | undefined;
}

interface CodeRun {
  runId: string;
  origin: OriginPort;
  startedAt: number;
  timers: Set<ReturnType<typeof setTimeout>>;
  php: boolean;
  outcome: CodeRunOutcome;
}

const NO_FOLDER: FakeCodeFolder = { laravel: false, dockerServices: [], classNames: [], shared: [] };

/** What the fake folder holds for the code applet; an unknown or temp folder holds nothing. */
export function codeFolder(path: string): FakeCodeFolder {
  return FAKE_CODE_FOLDERS[path.replace(/[\\/]+$/, '')] ?? NO_FOLDER;
}

/** The PHP code.phpBinary names (TOOL_NOT_FOUND when it isn't there), else the one detection finds, or null. */
export function configuredPhp(mock: MockState): FakePhp | null {
  const binary = mock.settings['code.phpBinary'];
  if (binary !== '') {
    const found = FAKE_PHP.find((php) => php.binary === binary);
    if (!found)
      throw suiteError('TOOL_NOT_FOUND', `No PHP at ${binary}`, {
        hint: 'Check the PHP binary in Settings.',
      });
    return found;
  }
  return mock.scenario.name === 'errors' ? null : (FAKE_PHP[0] ?? null);
}

const runStores = new WeakMap<MockState, Map<string, CodeRun>>();

function stop(runs: Map<string, CodeRun>, run: CodeRun): void {
  for (const timer of run.timers) clearTimeout(timer);
  run.timers.clear();
  runs.delete(run.runId);
}

/** The mock's live runs; the first use registers their clean-up with the mock's lifecycle. */
function runsOf(mock: MockState): Map<string, CodeRun> {
  let runs = runStores.get(mock);
  if (!runs) {
    const store = new Map<string, CodeRun>();
    runs = store;
    runStores.set(mock, store);
    mock.lifecycle.released.push((origin) => {
      for (const run of [...store.values()]) if (run.origin.id === origin.id) stop(store, run);
    });
    mock.lifecycle.closed.push(() => {
      for (const run of [...store.values()]) stop(store, run);
    });
  }
  return runs;
}

interface Plan extends Omit<CannedContext, 'rollback' | 'delay' | 'name'> {
  /** The Project environment and the target as the prompt shows it; null for local and global runs. */
  protect: { target: string; context: { projectId: string; environmentKey: string } } | null;
}

/** Resolves where a run happens and what would make it fail before it starts (the core's planRun). */
function planRun(mock: MockState, params: CodeRunParams): Plan {
  const errors = mock.scenario.name === 'errors';
  const local = (): Plan['failure'] =>
    errors || configuredPhpOrNull(mock) === null ? { code: 'phpNotFound' } : null;
  if (params.projectId !== undefined) projectRecord(mock, params.projectId);
  if (params.target)
    return { laravel: codeFolder(params.target.path).laravel, failure: local(), protect: null };
  if (params.projectId === undefined || params.environmentKey === undefined)
    return { laravel: false, failure: local(), protect: null };

  const { project, info } = environmentTarget(mock, params.projectId, params.environmentKey);
  const { settings } = info;
  const laravel = codeFolder(project.rootPath).laravel;
  if (info.problem !== null)
    return { laravel, failure: { code: 'targetInvalid', detail: info.problem }, protect: null };
  let failure: Plan['failure'] = null;
  let target: string;
  switch (settings.target) {
    case 'server':
      target = `${info.serverName ?? ''}:${settings.path}`;
      if (errors) failure = { code: 'sshFailed', detail: 'SSH_AUTH_FAILED' };
      break;
    case 'docker':
      target = `${settings.service}:${settings.path}`;
      if (errors) failure = { code: 'serviceNotRunning', detail: settings.service };
      break;
    default:
      target = project.rootPath;
      failure = local();
  }
  return {
    laravel,
    failure,
    protect: { target, context: { projectId: params.projectId, environmentKey: params.environmentKey } },
  };
}

function configuredPhpOrNull(mock: MockState): FakePhp | null {
  try {
    return configuredPhp(mock);
  } catch {
    return null;
  }
}

function finish(mock: MockState, runs: Map<string, CodeRun>, run: CodeRun, outcome: CodeRunOutcome): void {
  stop(runs, run);
  mock.events.toOrigin(run.origin, 'code.run.finished', {
    runId: run.runId,
    durationMs: Date.now() - run.startedAt,
    php: run.php ? { version: PHP_VERSION } : null,
    outcome,
  });
}

function emit(mock: MockState, run: CodeRun, event: CodeRunEvent): void {
  if (event.type === 'status' && event.code === 'started') run.php = true;
  if (event.type === 'status' && CODE_FAILURE_STATUSES.has(event.code)) run.outcome = 'failed';
  if (event.type === 'exception') run.outcome = 'exception';
  mock.events.toOrigin(run.origin, 'code.run.event', { runId: run.runId, event });
}

/** Plays the steps one after another; the last one finishes the run unless it waits forever. */
function play(
  mock: MockState,
  runs: Map<string, CodeRun>,
  run: CodeRun,
  steps: CannedStep[],
  index = 0,
): void {
  const step = steps[index];
  if (!step) return finish(mock, runs, run, run.outcome);
  if ('wait' in step) return;
  const timer = setTimeout(() => {
    run.timers.delete(timer);
    emit(mock, run, step.event);
    play(mock, runs, run, steps, index + 1);
  }, step.delayMs);
  run.timers.add(timer);
}

/** Asks for confirmation if needed, then starts the run on the next tick so `{ runId }` arrives first. */
export async function startRun(
  mock: MockState,
  params: CodeRunParams,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<{ runId: string }> {
  // Fails closed until C7 plays Read-only runs (query-lens design §5.2).
  if (runLevel(params) === 'readOnly') throw suiteError('UNSUPPORTED', 'Read-only runs arrive with WP 8.7');
  const name = params.scratchpadId === undefined ? 'scratchpad' : scratchpad(mock, params.scratchpadId).name;
  const plan = planRun(mock, params);
  if (plan.protect)
    await requireApproval(
      mock,
      {
        applet: 'code',
        riskClass: 'execute',
        target: plan.protect.target,
        context: plan.protect.context,
        summary: `${name} on ${plan.protect.target}`,
      },
      origin,
      signal,
    );
  const steps = cannedRun(params.code, {
    laravel: plan.laravel,
    rollback: runLevel(params) === 'dryRun',
    failure: plan.failure,
    name,
    delay: () => 15 + Math.floor(mock.rng() * 26) + mock.scenario.latency(mock.rng),
  });
  const runs = runsOf(mock);
  const run: CodeRun = {
    runId: mock.runtimeId('code-run'),
    origin,
    startedAt: Date.now(),
    timers: new Set(),
    php: false,
    outcome: 'ok',
  };
  runs.set(run.runId, run);
  const start = setTimeout(() => {
    run.timers.delete(start);
    const timeout = setTimeout(
      () => finish(mock, runs, run, 'timeout'),
      mock.settings['code.timeoutSeconds'] * 1000,
    );
    run.timers.add(timeout);
    play(mock, runs, run, steps);
  }, 0);
  run.timers.add(start);
  return { runId: run.runId };
}

/** Cancels a run of this window's; NOT_FOUND for an unknown, finished or another window's run. */
export function cancelRun(mock: MockState, runId: string, origin: OriginPort): void {
  const runs = runsOf(mock);
  const run = runs.get(runId);
  if (!run || run.origin.id !== origin.id) throw suiteError('NOT_FOUND', `Run ${runId} not found`);
  finish(mock, runs, run, 'cancelled');
}
