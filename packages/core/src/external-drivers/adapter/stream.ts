import { suiteError, type SuiteError } from '@suite/contracts';
import type { ExecuteOptions, ExecuteResult } from '@suite/driver-api';
import { INITIAL_CREDIT, parseRows } from '@suite/driver-api/protocol';

import { cutUtf8 } from '#core/util/utf8';
import type { ProtocolClient, ResultOf } from '../client';
import { CANCEL_TIMEOUT_MS, CLOSED_SESSIONS_KEPT, NOTICE_MAX_BYTES, NOTICES_MAX } from '../limits';

// Streaming over protocol 1.0 (WP 5.1 §3.3.5): an execution's columns, row batches and notices, by the host's
// execution id, and each session's `session.lost`, routed for every session of one driver process. A batch needs a
// credit: two at the start, one more after each `onRows` the core awaited, so neither side holds more than two. A
// batch before its columns, with no credit, with rows that don't match them, or for an execution that has ended is a
// violation. The one tolerance: a batch for an execution the host cancelled is dropped.

/** Executions cancelled lately whose batches are still dropped, within their credits, rather than violations. */
const CANCELLED_KEPT = 256;

interface Execution {
  batchSize: number;
  columns: number | null;
  credits: number;
  queue: Promise<void>;
  /** The driver answered: anything more for it is a violation. */
  finished: boolean;
  cancelled: boolean;
  failure: Error | undefined;
  notices: number;
  dropped: number;
  opts: Pick<ExecuteOptions, 'onColumns' | 'onRows' | 'onNotice'>;
  cancel(): void;
}

interface Router {
  next: number;
  executions: Map<string, Execution>;
  /** Cancelled executions, oldest first: their batches still spend their credits (review of #480). */
  cancelled: Map<string, Execution>;
  sessions: Map<string, (message: string | undefined) => void>;
  /** Sessions this driver closed lately: a `session.lost` for one is dropped quietly. */
  closed: Set<string>;
}

/** Adds to a bounded, insertion-ordered collection, letting the oldest go past `max`. */
function keep<K>(items: Set<K> | Map<K, unknown>, max: number): void {
  while (items.size > max) items.delete(items.keys().next().value as K);
}

const routers = new WeakMap<ProtocolClient, Router>();

function routerOf(client: ProtocolClient): Router {
  const found = routers.get(client);
  if (found) return found;
  const router: Router = {
    next: 1,
    executions: new Map(),
    cancelled: new Map(),
    sessions: new Map(),
    closed: new Set(),
  };
  routers.set(client, router);
  /**
   * The running execution a notification names. Undefined for one the host cancelled: what it sends is dropped, and a
   * batch still spends a credit, one beyond them being a violation. A violation for any other.
   */
  const execution = (id: string, what: string, batch = false): Execution | undefined => {
    const found = router.executions.get(id);
    if (found && !found.finished && !found.cancelled) return found;
    const cancelled = router.cancelled.get(id);
    if (!cancelled) client.violation(`${what} for an execution that isn’t running`);
    else if (batch && cancelled.credits <= 0) client.violation('A batch without a credit');
    else if (batch) cancelled.credits--;
    return undefined;
  };
  client.onNotification('rows.columns', ({ executionId, columns }) => {
    const run = execution(executionId, 'Columns');
    if (!run) return;
    if (run.columns !== null) return client.violation('Columns sent twice for one execution');
    run.columns = columns.length;
    run.opts.onColumns(columns);
  });
  client.onNotification('rows.batch', ({ executionId, rows }) => {
    const run = execution(executionId, 'A batch', true);
    if (!run) return;
    if (run.columns === null) return client.violation('A batch before its columns');
    if (run.credits <= 0) return client.violation('A batch without a credit');
    const parsed = parseRows(rows, run.columns);
    if (parsed === null) return client.violation('A batch whose rows don’t match its columns');
    if (parsed.length > run.batchSize) return client.violation('A batch of more rows than the batch size');
    run.credits--;
    run.queue = run.queue.then(async () => {
      if (run.cancelled || run.failure !== undefined) return;
      try {
        await run.opts.onRows(parsed);
      } catch (error) {
        // The core couldn't take the rows: stop the execution, and fail with the core's error.
        run.failure = error instanceof Error ? error : new Error('The rows couldn’t be kept');
        run.cancel();
        return;
      }
      if (run.finished || run.cancelled) return;
      run.credits++;
      client.notify('rows.credit', { executionId, batches: 1 });
    });
  });
  client.onNotification('session.notice', ({ executionId, message }) => {
    const run = execution(executionId, 'A notice');
    if (!run) return;
    if (run.notices >= NOTICES_MAX) {
      run.dropped++;
      return;
    }
    run.notices++;
    run.opts.onNotice?.(cutUtf8(client.redact(message), NOTICE_MAX_BYTES));
  });
  client.onNotification('session.lost', ({ sessionId, message }) => {
    const lost = router.sessions.get(sessionId);
    if (!lost) {
      if (!router.closed.has(sessionId)) client.violation('A lost session the driver never opened');
      return;
    }
    lost(message === undefined ? undefined : cutUtf8(client.redact(message), NOTICE_MAX_BYTES));
  });
  return router;
}

/** Routes the session's `session.lost` to `lost`; the returned function stops it. */
export function trackSession(
  client: ProtocolClient,
  sessionId: string,
  lost: (message: string | undefined) => void,
): () => void {
  const router = routerOf(client);
  router.sessions.set(sessionId, lost);
  return () => {
    router.sessions.delete(sessionId);
    router.closed.add(sessionId);
    keep(router.closed, CLOSED_SESSIONS_KEPT);
  };
}

/**
 * `session.execute` with its stream. Aborting sends `session.cancel`; if the execution hasn't ended 5 s later, it
 * rejects with CANCELLED and `onStuck` marks the session lost.
 */
export function executeRemote(
  client: ProtocolClient,
  sessionId: string,
  sql: string,
  opts: ExecuteOptions,
  onStuck: () => void,
): Promise<ResultOf<'session.execute'> & { result: ExecuteResult }> {
  const router = routerOf(client);
  const executionId = `x${router.next++}`;
  return new Promise((resolve, reject) => {
    let stuck: ReturnType<typeof setTimeout> | undefined;
    const run: Execution = {
      batchSize: opts.batchSize,
      columns: null,
      credits: INITIAL_CREDIT,
      queue: Promise.resolve(),
      finished: false,
      cancelled: false,
      failure: undefined,
      notices: 0,
      dropped: 0,
      opts,
      cancel() {
        if (run.cancelled || run.finished) return;
        run.cancelled = true;
        router.cancelled.set(executionId, run);
        keep(router.cancelled, CANCELLED_KEPT);
        client
          .request('session.cancel', { sessionId }, { timeoutMs: CANCEL_TIMEOUT_MS })
          .catch(() => undefined);
        stuck = setTimeout(() => {
          done();
          onStuck();
          reject(run.failure ?? suiteError('CANCELLED', 'The driver didn’t stop the statement in time'));
        }, CANCEL_TIMEOUT_MS);
      },
    };
    const onAbort = (): void => run.cancel();
    const done = (): void => {
      run.finished = true;
      if (stuck) clearTimeout(stuck);
      opts.signal.removeEventListener('abort', onAbort);
      router.executions.delete(executionId);
    };
    router.executions.set(executionId, run);
    opts.signal.addEventListener('abort', onAbort, { once: true });
    client
      .request('session.execute', {
        sessionId,
        executionId,
        sql,
        batchSize: opts.batchSize,
        ...(opts.params === undefined ? {} : { params: [...opts.params] }),
      })
      .then(
        async (answer) => {
          run.finished = true;
          await run.queue;
          if (run.dropped > 0)
            opts.onNotice?.(
              `${run.dropped} more notices were left out (at most ${NOTICES_MAX} per statement).`,
            );
          return answer;
        },
        async (error: SuiteError) => {
          run.finished = true;
          await run.queue;
          throw error;
        },
      )
      .then(
        (answer) => {
          done();
          if (run.failure !== undefined) reject(run.failure);
          else resolve(answer);
        },
        (error: unknown) => {
          done();
          reject(run.failure ?? (error as Error));
        },
      );
    if (opts.signal.aborted) run.cancel();
  });
}
