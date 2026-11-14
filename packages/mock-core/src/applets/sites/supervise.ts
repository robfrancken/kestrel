import { suiteError, toolData, type SiteProcess, type SiteRuntime } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { postNotification } from '#mock-core/runtime/notifications';
import { requireApproval } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { CRASH_LINES, REQUEST_PATHS } from './fixtures';
import { appendLog } from './logs';
import { endShare } from './phase3-state';
import { crashLoopNotice } from './notices';
import {
  approvalContextOf,
  broadcastState,
  folderOf,
  processesOf,
  processId,
  processRuntime,
  recipeKey,
  recipeLines,
  runtimeOf,
  siteRecord,
  sitesError,
  sitesOf,
  siteView,
  type SiteRecord,
} from './store';

// Start, stop and restart in the mock (local sites design §5): the same states, ports, problems and events as the
// core's supervisor, with timers in place of processes. A fixture's crashing process exits each time it starts:
// restarts back off, and five exits end in `crashed` with `crashLoop`.

const CRASH_LOOP = 5;
const REQUEST_EVERY_MS = 500;
/** How far a busy port may move (§5.1): basePort + 799. */
const PORT_RANGE = 800;

const startMs = (mock: MockState): number => mock.scenario.stepMs * 5;

function later(mock: MockState, siteId: string, key: string, ms: number, run: () => void): void {
  const timers = sitesOf(mock).timers;
  const id = processId(siteId, key);
  const set = timers.get(id) ?? new Set();
  timers.set(id, set);
  const timer = setTimeout(() => {
    set.delete(timer);
    run();
  }, ms);
  set.add(timer);
}

function clearTimers(mock: MockState, siteId: string, key: string): void {
  const set = sitesOf(mock).timers.get(processId(siteId, key));
  for (const timer of set ?? []) clearTimeout(timer);
  set?.clear();
}

/** Ports that running processes of any site hold now. */
function portsInUse(mock: MockState): Set<number> {
  const ports = new Set<number>();
  for (const processes of sitesOf(mock).runtime.values())
    for (const runtime of processes.values())
      if (runtime.port !== null && runtime.state !== 'stopped') ports.add(runtime.port);
  return ports;
}

const clock = (date: Date): string => date.toISOString().slice(11, 19);

function requestLine(mock: MockState, port: number, n: number): string {
  const path = REQUEST_PATHS[n % REQUEST_PATHS.length] ?? '/';
  return `[${mock.now().toUTCString()}] 127.0.0.1:${52_000 + (n % 1000)} [200]: GET ${path} (port ${port})`;
}

/** Plays one spawn of a process: ready after a moment, then serving (or crashing, for a crashing fixture). */
function spawn(mock: MockState, record: SiteRecord, process: SiteProcess, php: string | null): void {
  const store = sitesOf(mock);
  const runtime = processRuntime(mock, record.id, process.key);
  const now = mock.now();
  let port: number | null = null;
  if (process.preferredPort !== null) {
    const busy = portsInUse(mock);
    port = process.preferredPort;
    const limit = mock.settings['sites.basePort'] + PORT_RANGE;
    while (busy.has(port) && port < limit) port += 1;
    if (busy.has(port)) {
      Object.assign(runtime, { state: 'crashed', pid: null, port: null, problem: 'portInUse' });
      appendLog(mock, record.id, process.key, [`No free port from ${process.preferredPort} to ${limit}`]);
      broadcastState(mock, record.id);
      return;
    }
    if (port !== process.preferredPort)
      appendLog(mock, record.id, process.key, [`Port ${process.preferredPort} was busy; using ${port}`]);
  }
  Object.assign(runtime, {
    state: process.readiness === 'spawned' ? 'running' : 'starting',
    pid: (store.pid += 1),
    port,
    since: now.toISOString(),
    exitCode: null,
    problem: null,
  });
  const facts = [clock(now), php === null ? null : `PHP ${php}`, port === null ? null : `port ${port}`];
  appendLog(mock, record.id, process.key, [`— started ${facts.filter(Boolean).join(' · ')} —`]);
  broadcastState(mock, record.id);
  const crashes = folderOf(mock, record)?.crashes.includes(process.key) ?? false;
  if (crashes) {
    later(mock, record.id, process.key, startMs(mock), () => crash(mock, record, process, php));
    return;
  }
  if (process.readiness === 'port')
    later(mock, record.id, process.key, startMs(mock), () => {
      runtime.state = 'running';
      runtime.since = mock.now().toISOString();
      broadcastState(mock, record.id);
      if (process.key === 'web' || process.key === 'dev') serve(mock, record.id, process.key, port ?? 0, 0);
    });
}

/** A running web process logs a request now and then, as a browser using the site would make it. */
function serve(mock: MockState, siteId: string, key: string, port: number, n: number): void {
  later(mock, siteId, key, REQUEST_EVERY_MS, () => {
    if (processRuntime(mock, siteId, key).state !== 'running') return;
    appendLog(mock, siteId, key, [requestLine(mock, port, n)]);
    serve(mock, siteId, key, port, n + 1);
  });
}

function crash(mock: MockState, record: SiteRecord, process: SiteProcess, php: string | null): void {
  const runtime = processRuntime(mock, record.id, process.key);
  appendLog(mock, record.id, process.key, CRASH_LINES);
  runtime.exitCode = 255;
  runtime.pid = null;
  runtime.port = null;
  runtime.since = mock.now().toISOString();
  if (!mock.settings['sites.autoRestart']) {
    runtime.state = 'crashed';
    broadcastState(mock, record.id);
    return;
  }
  runtime.restarts += 1;
  if (runtime.restarts >= CRASH_LOOP) {
    runtime.state = 'crashed';
    runtime.problem = 'crashLoop';
    broadcastState(mock, record.id);
    postNotification(mock, crashLoopNotice(mock, record, process.key));
    return;
  }
  runtime.state = 'restarting';
  broadcastState(mock, record.id);
  // 1 s, 2 s, 4 s … in the core; scaled to the scenario's step here.
  const backoff = mock.scenario.stepMs * 2 ** runtime.restarts;
  later(mock, record.id, process.key, backoff, () => spawn(mock, record, process, php));
}

/** The processes a start or stop acts on: the one named, or every enabled one. */
function targets(mock: MockState, record: SiteRecord, key: string | undefined): SiteProcess[] {
  const processes = processesOf(mock, record);
  if (key === undefined) return processes.filter((process) => process.enabled);
  const process = processes.find((p) => p.key === key);
  if (!process) throw suiteError('NOT_FOUND', `Site ${record.name} has no process ${key}`);
  return [process];
}

/** Starts without asking: the scenario's seeded sites, a branch run's last step, a restart after Stop. */
export function startProcesses(mock: MockState, record: SiteRecord, key?: string): SiteRuntime {
  const site = siteView(mock, record);
  const usesPhp = site.kind === 'laravel' || site.kind === 'php';
  for (const process of targets(mock, record, key)) {
    const state = processRuntime(mock, record.id, process.key).state;
    if (state === 'starting' || state === 'running' || state === 'restarting') continue;
    processRuntime(mock, record.id, process.key).restarts = 0;
    spawn(mock, record, process, usesPhp ? (site.php.runtime?.version ?? null) : null);
  }
  return runtimeOf(mock, record);
}

/** sites.start: refuses what can't run, asks the `execute` rung (allow on local), then spawns. */
export async function start(
  mock: MockState,
  siteId: string,
  key: string | undefined,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<SiteRuntime> {
  const record = siteRecord(mock, siteId);
  const site = siteView(mock, record);
  if (site.missing) throw sitesError('IO_ERROR', `The folder of ${site.name} is gone`, 'folderMissing');
  const usesPhp = site.kind === 'laravel' || site.kind === 'php';
  if (usesPhp && (site.php.runtime === null || !site.php.runtime.usable))
    throw sitesError(
      'TOOL_NOT_FOUND',
      'No PHP that can serve this site was found',
      'phpNotFound',
      'Install PHP, or pick a PHP binary in the site’s settings.',
      toolData('php'),
    );
  targets(mock, record, key);
  // §10.1: the recipe's and the user's own commands need main's "Run a program?" box once per exact list. The mock has
  // no main process, so it plays the user approving it.
  if (recipeLines(mock, record).length > 0) sitesOf(mock).approvals.add(recipeKey(mock, record));
  await requireApproval(
    mock,
    {
      applet: 'sites',
      riskClass: 'execute',
      target: site.name,
      context: approvalContextOf(record),
      summary: `Start ${site.name}`,
    },
    origin,
    signal,
  );
  return startProcesses(mock, record, key);
}

/** sites.stop: answers once every targeted process is stopped. */
export function stop(mock: MockState, siteId: string, key?: string): void {
  const record = siteRecord(mock, siteId);
  const processes =
    key === undefined
      ? processesOf(mock, record).filter((p) => processRuntime(mock, siteId, p.key).state !== 'stopped')
      : targets(mock, record, key);
  if (processes.length === 0) return;
  // A share never outlives its site's web process (Phase 3 plan §3.4).
  if (processes.some((process) => process.key === 'web' || process.key === 'dev'))
    endShare(mock, siteId, 'siteStopped');
  for (const process of processes) {
    clearTimers(mock, siteId, process.key);
    processRuntime(mock, siteId, process.key).state = 'stopping';
  }
  broadcastState(mock, siteId);
  for (const process of processes)
    Object.assign(processRuntime(mock, siteId, process.key), {
      state: 'stopped',
      pid: null,
      port: null,
      since: mock.now().toISOString(),
      problem: null,
    });
  broadcastState(mock, siteId);
}

/**
 * Plays a fix task (§10.4): a process that runs once beside the site's, prints `lines`, and stops with exit code 0.
 * `done` runs as it stops, before its state goes out.
 */
export function playTask(
  mock: MockState,
  record: SiteRecord,
  key: string,
  lines: readonly string[],
  done: () => void,
): void {
  const runtime = processRuntime(mock, record.id, key);
  Object.assign(runtime, {
    state: 'running',
    pid: (sitesOf(mock).pid += 1),
    port: null,
    since: mock.now().toISOString(),
    exitCode: null,
    problem: null,
  });
  appendLog(mock, record.id, key, [`— started ${clock(mock.now())} —`]);
  broadcastState(mock, record.id);
  lines.forEach((line, n) =>
    later(mock, record.id, key, mock.scenario.stepMs * (n + 1), () =>
      appendLog(mock, record.id, key, [line]),
    ),
  );
  later(mock, record.id, key, mock.scenario.stepMs * (lines.length + 1), () => {
    done();
    Object.assign(runtime, { state: 'stopped', pid: null, exitCode: 0, since: mock.now().toISOString() });
    broadcastState(mock, record.id);
  });
}

/** Stops everything a site runs, before its record goes. */
export function stopAll(mock: MockState, siteId: string): void {
  stop(mock, siteId);
  for (const id of [...sitesOf(mock).timers.keys()])
    if (id.startsWith(`${siteId}/`)) clearTimers(mock, siteId, id.slice(siteId.length + 1));
  sitesOf(mock).runtime.delete(siteId);
}
