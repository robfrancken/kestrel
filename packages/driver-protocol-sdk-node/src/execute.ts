import { Buffer } from 'node:buffer';

import { suiteError, type CellValue } from '@suite/contracts';
import { INITIAL_CREDIT } from '@suite/driver-api/protocol';

import { sessionFor, type Handler, type ServerContext } from './context';

// Streaming a statement's rows (WP 5.1 §3.3.5, docs/protocols/external-driver.md §7). Each `rows.batch` spends a
// credit: an execution starts with INITIAL_CREDIT and the host grants one more with each `rows.credit`. `onRows`
// awaits a credit before every message it sends and resolves only after its last one, so the descriptor's own
// backpressure carries over, and the driver never holds more than its credits unsent. A batch whose JSON passes the
// batch limit goes out as several messages.

/** The most bytes one `rows.batch`'s rows carry. */
export const BATCH_BYTES = 4 * 1024 * 1024;
/** Room for the notification around the rows: `{"jsonrpc":"2.0","method":"rows.batch","params":{…}}`. */
export const ENVELOPE_BYTES = 256;

/** One `session.execute` in flight. */
export interface Execution {
  sessionId: string;
  /** The statement's signal: aborted when the session closes or the server stops. */
  controller: AbortController;
  credits: number;
  waiters: { resolve(): void; reject(error: unknown): void }[];
  /** Set once the execution is cancelled or stopped: every later credit wait rejects with it. */
  failure: Error | null;
}

/**
 * `rows` cut into chunks whose JSON is at most `maxBytes` each; a row larger than that goes alone. Throws
 * QUERY_ERROR for a row that can't fit one line of `maxLineBytes`, which protocol 1.0 can't carry.
 */
export function splitRows(
  rows: readonly CellValue[][],
  maxBytes: number = BATCH_BYTES,
  maxLineBytes: number = Number.POSITIVE_INFINITY,
): CellValue[][][] {
  const chunks: CellValue[][][] = [];
  let chunk: CellValue[][] = [];
  // `[` and `]` around the rows; each row after the first adds a comma.
  let size = 2;
  for (const row of rows) {
    const bytes = Buffer.byteLength(JSON.stringify(row));
    if (bytes + 2 + ENVELOPE_BYTES > maxLineBytes)
      throw suiteError('QUERY_ERROR', 'A row is larger than one protocol message can carry');
    if (chunk.length > 0 && size + 1 + bytes > maxBytes) {
      chunks.push(chunk);
      chunk = [];
      size = 2;
    }
    size += bytes + (chunk.length > 0 ? 1 : 0);
    chunk.push(row);
  }
  if (chunk.length > 0) chunks.push(chunk);
  return chunks;
}

/** Waits for the execution's next credit and spends it. */
function takeCredit(execution: Execution): Promise<void> {
  if (execution.failure) return Promise.reject(execution.failure);
  if (execution.credits > 0) {
    execution.credits -= 1;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => execution.waiters.push({ resolve, reject }));
}

/** A host `rows.credit`: wakes the waiting batch, or banks the credit. One for an unknown execution is ignored. */
export function grantCredit(ctx: ServerContext, executionId: string): void {
  const execution = ctx.executions.get(executionId);
  if (!execution || execution.failure) return;
  const waiter = execution.waiters.shift();
  if (waiter) waiter.resolve();
  else execution.credits += 1;
}

/**
 * Ends the waits of every execution on `sessionId` (every execution, when null) with `error`, and with `abort` also
 * aborts their statements' signals.
 */
export function failExecutions(
  ctx: ServerContext,
  sessionId: string | null,
  error: Error,
  abort: boolean,
): void {
  for (const execution of ctx.executions.values()) {
    if (sessionId !== null && execution.sessionId !== sessionId) continue;
    execution.failure ??= error;
    for (const waiter of execution.waiters.splice(0)) waiter.reject(execution.failure);
    if (abort) execution.controller.abort();
  }
}

export const execute: Handler<'session.execute'> = async (ctx, params) => {
  const { session } = sessionFor(ctx, params.sessionId);
  const { executionId } = params;
  if (ctx.executions.has(executionId)) throw suiteError('INVALID_INPUT', 'That execution is already running');
  const execution: Execution = {
    sessionId: params.sessionId,
    controller: new AbortController(),
    credits: INITIAL_CREDIT,
    waiters: [],
    failure: null,
  };
  ctx.executions.set(executionId, execution);
  try {
    const result = await session.execute(params.sql, {
      signal: execution.controller.signal,
      batchSize: params.batchSize,
      ...(params.params === undefined ? {} : { params: params.params }),
      onColumns: (columns) => ctx.notify('rows.columns', { executionId, columns }),
      onRows: async (rows) => {
        for (const chunk of splitRows(rows, ctx.limits.batchBytes, ctx.limits.messageBytes)) {
          await takeCredit(execution);
          ctx.notify('rows.batch', { executionId, rows: chunk });
        }
      },
      onNotice: (message) => ctx.notify('session.notice', { executionId, message }),
    });
    return {
      result: {
        returnedRows: result.returnedRows,
        rowsAffected: result.rowsAffected,
        command: result.command,
        lastInsertId: result.lastInsertId,
      },
      transaction: session.transactionState(),
    };
  } finally {
    ctx.executions.delete(executionId);
  }
};

export const cancel: Handler<'session.cancel'> = async (ctx, params) => {
  const open = sessionFor(ctx, params.sessionId);
  // A batch waiting for a credit stops waiting: the host may send no more credits for a cancelled execution.
  failExecutions(ctx, open.id, suiteError('CANCELLED', 'The statement was cancelled'), false);
  const { descriptor } = open.engine;
  await descriptor.cancel(open.session, () => descriptor.connect(open.params, open.controller.signal));
  return {};
};
