import { suiteError, toSuiteError } from '@suite/contracts';

import type { Logger } from '#core/services';
import type { RuntimeConnectionManager } from '../connection-manager';
import { notOpenError, type ConnectionRuntime } from '../connection-runtime';
import type { RuntimeSession } from '../managed-session';

// Cancelling a statement on the server (spec 01 §4.2): the query runner's cancel, and explain.plan's (WP 5.9).

/** How long a cancel waits for the driver's own cancel before the core stops waiting for the statement. */
export const CANCEL_FALLBACK_MS = 500;
/** How long a cancel waits for the server at all; past it the session is closed instead. */
export const CANCEL_GIVE_UP_MS = 2000;

/**
 * descriptor.cancel with a short-lived auxiliary connection to the same database, which the driver closes. True
 * when the server answered in time; false after CANCEL_GIVE_UP_MS, when the caller closes the session instead. The
 * auxiliary connection is only used while `still()` says the caller's own call is on the driver (its SlotStart
 * `onDriver`), so a late cancel can't stop the next call, nor one queued ahead of the caller's.
 */
export async function cancelOnServer(
  runtime: ConnectionRuntime,
  session: RuntimeSession,
  still: () => boolean,
): Promise<boolean> {
  const giveUp = new AbortController();
  const stillRunning = (): boolean => !giveUp.signal.aborted && still();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      giveUp.abort();
      resolve(false);
    }, CANCEL_GIVE_UP_MS);
  });
  const cancelled = runtime.descriptor
    .cancel(session.driver, async () => {
      const connector = runtime.connector;
      if (!connector) throw notOpenError(session.connectionId);
      const aux = await runtime.descriptor.connect(await connector.params(session.database), giveUp.signal);
      if (!stillRunning()) {
        await aux.close().catch(() => undefined);
        throw suiteError('CANCELLED', 'The statement already ended');
      }
      return aux;
    })
    .then(() => true as const);
  try {
    return await Promise.race([cancelled, timedOut]);
  } finally {
    clearTimeout(timer);
    cancelled.catch(() => undefined);
  }
}

/**
 * Stops one call on `session`, as query.cancel and explain.plan do. A call still queued behind another one never
 * reached the driver: `abort()` is enough, and a server cancel would stop the call ahead of it. On the driver, the
 * server stops it; past CANCEL_FALLBACK_MS the caller stops waiting (`abort()`), and if the server didn't answer at all
 * the session is closed, as the statement may still hold the connection: a fresh one replaces it on the next use.
 */
export async function stopCall(
  deps: { connections: RuntimeConnectionManager; logger: Logger },
  session: RuntimeSession,
  onDriver: (() => boolean) | null,
  abort: () => void,
): Promise<void> {
  if (!onDriver?.()) return abort();
  const fallback = setTimeout(abort, CANCEL_FALLBACK_MS);
  let stopped = false;
  try {
    stopped = await cancelOnServer(deps.connections.ready(session.connectionId), session, onDriver);
  } catch (caught) {
    deps.logger.warn('Cancelling a statement on the server failed', { code: toSuiteError(caught).code });
  } finally {
    clearTimeout(fallback);
    abort();
  }
  if (!stopped) await deps.connections.closeSession(session.connectionId, session.key).catch(() => undefined);
}
