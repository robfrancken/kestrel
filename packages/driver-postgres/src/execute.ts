import { suiteError, type CellValue, type ColumnMeta } from '@suite/contracts';
import type { ExecuteOptions, ExecuteResult } from '@suite/driver-api';
import type pg from 'pg';
import Cursor from 'pg-cursor';

import { bindValues } from './bind';
import type { FieldInfo } from './columns';
import type { ColumnTypes } from './profiles/types';
import { RAW_TYPES } from './raw-types';
import type { PgType } from './types';
import { toCellValue } from './values';

// Running one statement (spec 02 §7.3, WP 1.1 item 3). Every statement first goes through Parse + Describe, which
// returns its row description without running it; then it runs through a pg-cursor portal, read `batchSize` rows at a
// time, with each `onRows` awaited before the next read. A statement without a row description runs the same way and
// completes on the first read, so nothing is ever buffered whole and nothing runs twice. Bound values (WP 5.13) go
// only into the portal's Bind: Describe parses the text alone, and the server infers each placeholder's type.

/** What `execute` needs from the session. */
export interface ExecuteContext {
  client: pg.Client;
  resolver: ColumnTypes;
  database: string | null;
  /** The last CommandComplete tag the connection saw. */
  takeCommandTag(): string | null;
  /** Called when `signal` aborts while the server is working on the statement. */
  requestCancel(): void;
  setNoticeHandler(handler: ((message: string) => void) | null): void;
  /** How many ReadyForQuery messages the connection has seen. */
  readyCount(): number;
  /** Resolves once a ReadyForQuery after the `since`-th has arrived. */
  waitForReady(since: number): Promise<void>;
}

interface RawField {
  name: string;
  dataTypeID: number;
  tableID: number;
  columnID: number;
}

/** Parse + Describe (statement) + Sync: the row description of `text`, or null for NoData. */
class Describe implements pg.Submittable {
  private fields: FieldInfo[] | null = null;
  private settle: { resolve: (fields: FieldInfo[] | null) => void; reject: (error: unknown) => void } | null =
    null;
  readonly done = new Promise<FieldInfo[] | null>((resolve, reject) => {
    this.settle = { resolve, reject };
  });

  constructor(private readonly text: string) {}

  submit(connection: pg.Connection): void {
    connection.parse({ name: '', text: this.text, types: [] }, true);
    connection.describe({ type: 'S', name: '' }, true);
    connection.sync();
  }

  handleRowDescription(message: { fields: RawField[] }): void {
    this.fields = message.fields.map(({ name, dataTypeID, tableID, columnID }) => ({
      name,
      dataTypeID,
      tableID,
      columnID,
    }));
  }

  handleError(error: unknown): void {
    this.settle?.reject(error);
    this.settle = null;
  }

  handleReadyForQuery(): void {
    this.settle?.resolve(this.fields);
    this.settle = null;
  }

  handleDataRow(): void {}
  handleCommandComplete(): void {}
  handleEmptyQuery(): void {}
  handlePortalSuspended(): void {}
}

/** Strips leading whitespace and comments, so the statement's first keyword can be checked. */
function leadingText(sql: string): string {
  let text = sql;
  for (;;) {
    const trimmed = text.replace(/^\s+/, '');
    if (trimmed.startsWith('--')) text = trimmed.replace(/^--[^\n]*\n?/, '');
    else if (trimmed.startsWith('/*')) text = trimmed.replace(/^\/\*[\s\S]*?\*\//, '');
    else return trimmed;
  }
}

function rejectCopy(sql: string): void {
  const text = leadingText(sql);
  if (/^copy\b/i.test(text) && /\b(from\s+stdin|to\s+stdout)\b/i.test(text))
    throw suiteError(
      'UNSUPPORTED',
      'COPY … FROM STDIN and COPY … TO STDOUT need a client-side data stream.',
      {
        hint: 'Use the import and export tools, or COPY from or to a file on the database server.',
      },
    );
}

/** 'INSERT 0 5' → INSERT, 5; 'CREATE TABLE' → CREATE TABLE, null. */
export function parseCommandTag(tag: string | null): { command: string | null; rowsAffected: number | null } {
  if (!tag) return { command: null, rowsAffected: null };
  const match = /^(.*?)((?: \d+)*)$/.exec(tag);
  const numbers = (match?.[2] ?? '').trim().split(' ').filter(Boolean);
  const last = numbers[numbers.length - 1];
  return { command: match?.[1] || tag, rowsAffected: last === undefined ? null : Number(last) };
}

export async function executeStatement(
  ctx: ExecuteContext,
  sql: string,
  opts: ExecuteOptions,
  mapError: (error: unknown) => Error,
): Promise<ExecuteResult> {
  rejectCopy(sql);
  const values = bindValues(opts.params);
  const cancelled = () => suiteError('CANCELLED', 'The statement was cancelled.');
  if (opts.signal.aborted) throw cancelled();

  let serverBusy = false;
  let streamed = 0;
  /** A server error rejects before its ReadyForQuery arrives; wait for it so the transaction state is current. */
  const failed = async (error: unknown, since: number): Promise<never> => {
    await ctx.waitForReady(since);
    throw mapError(error);
  };
  const onAbort = () => {
    if (serverBusy) ctx.requestCancel();
  };
  opts.signal.addEventListener('abort', onAbort);
  ctx.setNoticeHandler(opts.onNotice ? (message) => opts.onNotice?.(message) : null);
  try {
    serverBusy = true;
    const describedAt = ctx.readyCount();
    const fields = await ctx.client
      .query(new Describe(sql))
      .done.catch((error: unknown) => failed(error, describedAt));
    serverBusy = false;
    if (opts.signal.aborted) throw cancelled();

    let columns: ColumnMeta[] | null = null;
    let types: PgType[] = [];
    if (fields) {
      const lookedUpAt = ctx.readyCount();
      ({ columns, types } = await ctx.resolver
        .describe(fields, ctx.database)
        .catch((error: unknown) => failed(error, lookedUpAt)));
      // The lookup is a round trip of its own: a cancel during it must stop the statement before it runs.
      if (opts.signal.aborted) throw cancelled();
      opts.onColumns(columns);
    }

    ctx.takeCommandTag();
    const cursor = ctx.client.query(
      new Cursor<(string | null)[]>(sql, values, { rowMode: 'array', types: RAW_TYPES }),
    );
    const batchSize = Math.max(1, Math.floor(opts.batchSize));
    for (;;) {
      serverBusy = true;
      let raw: (string | null)[][];
      const readAt = ctx.readyCount();
      try {
        raw = await cursor.read(batchSize);
      } catch (error) {
        return await failed(error, readAt);
      } finally {
        serverBusy = false;
      }
      if (raw.length > 0) {
        streamed += raw.length;
        const rows = raw.map((row) =>
          row.map((value, i): CellValue => toCellValue(value, types[i] ?? ctx.resolver.typeOf(0))),
        );
        try {
          await opts.onRows(rows);
        } catch (error) {
          await cursor.close().catch(() => undefined);
          throw error;
        }
      }
      if (opts.signal.aborted) {
        await cursor.close().catch(() => undefined);
        throw cancelled();
      }
      // A short read means CommandComplete has arrived; a full one may be followed by more, or by an empty read.
      if (raw.length < batchSize) break;
    }
    const { command, rowsAffected } = parseCommandTag(ctx.takeCommandTag());
    // A portal's tag counts only the rows of its last Execute; a row-returning statement affected what it streamed.
    return {
      returnedRows: fields !== null,
      rowsAffected: fields !== null ? streamed : rowsAffected,
      command,
      lastInsertId: null,
    };
  } finally {
    opts.signal.removeEventListener('abort', onAbort);
    ctx.setNoticeHandler(null);
  }
}
