import { suiteError, type StatementSummary } from '@suite/contracts';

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

/** Splits and classifies `sql` with the connection's dialect. */
export function classifyFor(services: CoreServices, connectionId: string, sql: string): StatementSummary[] {
  return summarize(sql, services.connections.dialect(connectionId).sqlToolsDialect);
}

export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
