import { suiteError, type EngineId, type StatementSummary } from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';

import { jobSessionKey } from '../jobs';
import { summarize } from '../runtime/safety';
import type { CoreServices, InternalSessionKey, JobHandle, ManagedSession, OriginPort } from '../services';

// What the transfer jobs share: opening the connection for the window that asked, the job's own session, and
// cancellation.

/** Opens the connection for `origin` unless it is open already. */
export async function ensureOpen(
  services: CoreServices,
  connectionId: string,
  origin: OriginPort,
): Promise<void> {
  if (!services.connections.info(connectionId)) await services.connections.open(connectionId, origin);
}

/** The job's `job:<id>` session (spec 01 §4.9); closed by the job manager when the job ends. */
export function jobSession(
  services: CoreServices,
  connectionId: string,
  job: JobHandle,
  database: string | null,
): Promise<ManagedSession> {
  return services.connections.session(
    connectionId,
    jobSessionKey(job.jobId),
    database === null ? {} : { database },
  );
}

/** Throws CANCELLED once the job's signal has aborted. */
export function throwIfCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw suiteError('CANCELLED', 'The job was cancelled');
}

/**
 * Closes the job's session when the job is cancelled, so a statement blocked in the driver ends at once instead of
 * when it next hands over rows. Returns the function that removes the listener.
 */
export function closeSessionOnAbort(
  services: CoreServices,
  connectionId: string,
  job: JobHandle,
): () => void {
  const key: InternalSessionKey = jobSessionKey(job.jobId);
  const onAbort = (): void => {
    services.connections.closeSession(connectionId, key, 'rollback').catch(() => undefined);
  };
  job.signal.addEventListener('abort', onAbort, { once: true });
  return () => job.signal.removeEventListener('abort', onAbort);
}

/**
 * The dialect for SQL text that leaves the session it was written for, to run in another session or another client
 * (copied and exported INSERTs, ROB-100): the engine's dialect for no session, whose literals read the same under
 * every session setting (MySQL's sql_mode, Postgres's standard_conforming_strings). The connection needn't be open.
 * `engine` is the one that produced the rows (a result records it, ROB-112), never the saved connection's as it is
 * now. Without it there is no such dialect, and no standard SQL to fall back on: MySQL reads a backslash in a quoted
 * string as an escape, so doubled quotes alone can break out. That is refused (ROB-107).
 */
export function portableDialect(services: Pick<CoreServices, 'drivers'>, engine: EngineId | null): Dialect {
  if (engine === null)
    throw suiteError(
      'UNSUPPORTED',
      "These rows can't be written as SQL: the connection they came from isn't known",
      {
        hint: 'Run the query again on a saved connection, or use another format.',
      },
    );
  return services.drivers.get(engine).createDialect(null);
}

/** Splits and classifies `sql` with the connection's dialect. */
export function classifyFor(services: CoreServices, connectionId: string, sql: string): StatementSummary[] {
  return summarize(sql, services.connections.dialect(connectionId).sqlToolsDialect);
}

/** How many line feeds `text` holds. */
export const newlines = (text: string): number => {
  let n = 0;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n++;
  return n;
};

export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
