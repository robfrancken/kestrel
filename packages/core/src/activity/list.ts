import { PROCESSES_MAX, type BoundedList, type ServerProcess } from '@suite/contracts';

import type { ConnectionRuntime } from '#core/runtime/connection-runtime';
import { jobApplicationName } from '#core/transfer/tools/secrets';
import { cutUtf8 } from '#core/util/utf8';
import { rememberListed } from './listed';
import { adminMethod, onMeta, type ActivityDeps } from './methods';

// activity.list (WP 5.10 plan §2.3): the driver's process list, read on the meta session, with every session of this
// connection marked as its own; then idle sessions left out unless asked, the busy ones first, at most PROCESSES_MAX,
// and the query text of the whole list under LIST_TEXT_BUDGET_BYTES, so one response stays under 16 MB (spec 02
// §4.5). The ids returned are remembered for kill's checks.

/** The most query text one list carries, in UTF-8. */
export const LIST_TEXT_BUDGET_BYTES = 8 * 1024 * 1024;

/** Busy first, then open transactions, then the rest. */
const RANK: Record<ServerProcess['state'], number> = {
  waiting: 0,
  active: 0,
  idleInTransaction: 1,
  idle: 2,
  other: 2,
};

/**
 * The server's sessions, the app's own marked as its own (review of #198): this connection's, open or still opening;
 * those of every other open connection to the same server; and the tool sessions of its running jobs (pg_dump,
 * pg_restore, psql), which connect with their job's application name.
 */
export async function readProcesses(
  deps: ActivityDeps,
  runtime: ConnectionRuntime,
  signal: AbortSignal,
): Promise<ServerProcess[]> {
  const processList = adminMethod(runtime, 'processList');
  const processes = await onMeta(deps, runtime, signal, (driver, opts) => processList(driver, opts));
  const own = deps.connections.appBackendIds(runtime.connectionId);
  const tools = new Set(
    deps.jobs
      .list()
      .filter((job) => job.status === 'running')
      .map((job) => jobApplicationName(job.jobId)),
  );
  const isOwn = (process: ServerProcess): boolean =>
    own.has(process.id) || (process.applicationName !== null && tools.has(process.applicationName));
  return processes.map((process) => (process.own || !isOwn(process) ? process : { ...process, own: true }));
}

function compare(a: ServerProcess, b: ServerProcess): number {
  return (
    RANK[a.state] - RANK[b.state] ||
    (b.durationMs ?? -1) - (a.durationMs ?? -1) ||
    a.id.localeCompare(b.id, undefined, { numeric: true })
  );
}

export function shapeList(
  processes: readonly ServerProcess[],
  includeIdle: boolean,
): BoundedList<ServerProcess> {
  const kept = processes.filter((process) => includeIdle || process.state !== 'idle').sort(compare);
  const items = kept.slice(0, PROCESSES_MAX);
  const total = items.reduce((sum, process) => sum + Buffer.byteLength(process.query ?? '', 'utf8'), 0);
  if (total <= LIST_TEXT_BUDGET_BYTES) return { items, truncated: kept.length > PROCESSES_MAX };
  const each = Math.floor(LIST_TEXT_BUDGET_BYTES / items.length);
  return {
    items: items.map((process) => {
      if (process.query === null) return process;
      const query = cutUtf8(process.query, each);
      return query === process.query ? process : { ...process, query, queryTruncated: true };
    }),
    truncated: kept.length > PROCESSES_MAX,
  };
}

export async function listProcesses(
  deps: ActivityDeps,
  params: { connectionId: string; includeIdle?: boolean },
  signal: AbortSignal,
): Promise<BoundedList<ServerProcess>> {
  const runtime = deps.connections.ready(params.connectionId);
  const list = shapeList(await readProcesses(deps, runtime, signal), params.includeIdle ?? false);
  rememberListed(runtime, list.items);
  return list;
}
