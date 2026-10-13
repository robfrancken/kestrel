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

export function executeStatement(
  session: MysqlSession,
  sql: string,
  opts: ExecuteOptions,
): Promise<ExecuteResult> {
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
