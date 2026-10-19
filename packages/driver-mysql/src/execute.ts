import { suiteError, type CellValue } from '@suite/contracts';
import type { ExecuteOptions, ExecuteResult } from '@suite/driver-api';
import type { ResultSetHeader } from 'mysql2';

import { commandOf, toColumnMeta, type ColumnField } from './columns';
import { mapQueryError } from './errors';
import type { MysqlSession } from './session';
import { toCellValue } from './values';

// `execute` (WP 1.2 item 3): one statement, streamed. Each batch of `batchSize` rows pauses the connection until the
// awaited `onRows` returns, so a slow consumer holds the rows in the server's socket buffer, not in memory here.
// Warnings are read with SHOW WARNINGS when the statement reports any, and passed to onNotice.

/**
 * Whether a statement may change the session's sql_mode, after which the session reads its server facts again
 * (ROB-96): it names sql_mode, or runs a prepared or dynamic statement (EXECUTE). A routine gets the caller's sql_mode
 * back when it returns. A match inside a string or a comment only costs one more read.
 */
export const maySetSqlMode = (sql: string): boolean => /\b(sql_mode|execute)\b/i.test(sql);

/** How long reading the server facts again may take: after a cancel the connection can stay busy for a while. */
export const SERVER_REREAD_TIMEOUT_MS = 3000;

/**
 * Reads the server facts again; when that fails or takes longer than SERVER_REREAD_TIMEOUT_MS, sql_mode is unknown
 * and read as the escaping mode, the safe one. A read that answers late still puts in the facts it read.
 */
async function readServerAgain(session: MysqlSession): Promise<void> {
  const unknown = (): void => {
    session.server = { ...session.server, sqlMode: '' };
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      unknown();
      resolve();
    }, SERVER_REREAD_TIMEOUT_MS);
  });
  await Promise.race([session.readServer().catch(unknown), timedOut]);
  clearTimeout(timer);
}

export async function executeStatement(
  session: MysqlSession,
  sql: string,
  opts: ExecuteOptions,
): Promise<ExecuteResult> {
  try {
    return await streamStatement(session, sql, opts);
  } finally {
    // However the statement ended: a SET that completes as the user cancels, or a batch that fails after changing
    // sql_mode, still leaves the session in the new mode (ROB-100).
    if (maySetSqlMode(sql)) await readServerAgain(session);
  }
}

function streamStatement(session: MysqlSession, sql: string, opts: ExecuteOptions): Promise<ExecuteResult> {
  const { connection } = session;
  return new Promise<ExecuteResult>((resolve, reject) => {
    let fields: ColumnField[] | null = null;
    let returnedRows = false;
    let header: ResultSetHeader | null = null;
    let batch: CellValue[][] = [];
    let consumer: Promise<void> = Promise.resolve();
    let consumerError: unknown = null;
    const batchSize = Math.max(1, opts.batchSize);

    const deliver = (rows: CellValue[][]) => {
      connection.pause();
      consumer = opts
        .onRows(rows)
        .catch((error: unknown) => {
          consumerError ??= error;
        })
        .finally(() => connection.resume());
    };

    if (opts.signal.aborted) return reject(suiteError('CANCELLED', 'The statement was cancelled.'));
    // An aborted signal stops row delivery; the server-side KILL QUERY is descriptor.cancel's job.
    const onAbort = () => {
      session.requestCancel();
      consumerError ??= suiteError('CANCELLED', 'The statement was cancelled.');
    };
    opts.signal.addEventListener('abort', onAbort, { once: true });
    let failed = false;

    session.beginStatement();
    const query = connection.query({ sql, rowsAsArray: true });
    query.on('fields', (packets?: unknown[]) => {
      if (!packets || returnedRows) return; // later result sets of a CALL aren't streamed
      fields = packets as ColumnField[];
      returnedRows = true;
      opts.onColumns(fields.map(toColumnMeta));
    });
    query.on('result', (row: unknown, index?: number) => {
      if (!Array.isArray(row)) {
        header ??= row as ResultSetHeader;
        session.noteStatus((row as ResultSetHeader).serverStatus);
        return;
      }
      if ((index ?? 0) !== 0 || !fields || consumerError) return;
      const columns = fields;
      batch.push((row as (Buffer | null)[]).map((cell, i) => toCellValue(cell, columns[i] as ColumnField)));
      if (batch.length >= batchSize) {
        const full = batch;
        batch = [];
        deliver(full);
      }
    });
    query.on('error', (error: Error) => {
      failed = true;
      opts.signal.removeEventListener('abort', onAbort);
      session.endStatement();
      session.statementFailed(error);
      reject(mapQueryError(error, sql));
    });
    query.on('end', () => {
      if (failed) return;
      opts.signal.removeEventListener('abort', onAbort);
      // MySQL answers KILL QUERY on a bare SLEEP() with a normal result, so the request decides.
      const cancelled = session.endStatement();
      void (async () => {
        await consumer;
        if (cancelled) throw suiteError('CANCELLED', 'The statement was cancelled.');
        if (batch.length > 0 && !consumerError) {
          const rest = batch;
          batch = [];
          await opts.onRows(rest).catch((error: unknown) => {
            consumerError ??= error;
          });
        }
        if (consumerError) throw consumerError instanceof Error ? consumerError : new Error('onRows failed');
        const warnings = returnedRows ? session.lastEofWarnings() : (header?.warningStatus ?? 0);
        if (warnings > 0 && opts.onNotice) {
          for (const row of await session.query('SHOW WARNINGS')) {
            const message = row[2];
            if (typeof message === 'string') opts.onNotice(message);
          }
        }
        const insertId = header ? Number(header.insertId) : 0;
        return {
          returnedRows,
          rowsAffected: returnedRows ? null : (header?.affectedRows ?? null),
          command: commandOf(sql),
          lastInsertId: !returnedRows && header && insertId > 0 ? String(header.insertId) : null,
        };
      })().then(resolve, reject);
    });
  });
}
