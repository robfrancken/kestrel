import { suiteError } from '@suite/contracts';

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
