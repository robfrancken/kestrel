import type { ExecuteOptions } from '@suite/driver-api';
import type pg from 'pg';
import Cursor from 'pg-cursor';
import { describe, expect, it } from 'vitest';

import type { ColumnResolver } from '../src/columns';
import { mapPostgresError } from '../src/errors';
import { executeStatement, type ExecuteContext } from '../src/execute';
import { builtinType, OID } from '../src/types';

// The lookup between Describe and the cursor (review findings Important 1 and 2), with the client stubbed so the
// timing is exact.

interface Submitted {
  handleRowDescription?(message: { fields: unknown[] }): void;
  handleReadyForQuery?(): void;
}

function context(describe: ColumnResolver['describe']) {
  const submitted: unknown[] = [];
  const client = {
    query(submittable: Submitted) {
      submitted.push(submittable);
      if (!(submittable instanceof Cursor)) {
        // The Describe step: one int4 column of table 500, then ReadyForQuery.
        queueMicrotask(() => {
          submittable.handleRowDescription?.({
            fields: [{ name: 'a', dataTypeID: OID.int4, tableID: 500, columnID: 1 }],
          });
          submittable.handleReadyForQuery?.();
        });
      }
      return submittable;
    },
  } as unknown as pg.Client;
  const ctx: ExecuteContext = {
    client,
    resolver: { describe, typeOf: () => builtinType(OID.int4) } as unknown as ColumnResolver,
    database: 'db',
    takeCommandTag: () => null,
    requestCancel: () => undefined,
    setNoticeHandler: () => undefined,
    readyCount: () => 0,
    waitForReady: () => Promise.resolve(),
  };
  return { ctx, submitted };
}

const options = (signal: AbortSignal): ExecuteOptions => ({
  signal,
  batchSize: 100,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
});

describe('executeStatement between Describe and the cursor', () => {
  it('honours a cancel that arrives during the column lookup, before the statement runs', async () => {
    const controller = new AbortController();
    const { ctx, submitted } = context(() => {
      controller.abort();
      return Promise.resolve({ columns: [], types: [] });
    });
    await expect(
      executeStatement(ctx, 'UPDATE t SET a = 1 RETURNING a', options(controller.signal), (e) =>
        mapPostgresError(e, ''),
      ),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(submitted.some((s) => s instanceof Cursor)).toBe(false);
  });

  it('maps an error from the column lookup to a SuiteError', async () => {
    const lost = Object.assign(new Error('terminating connection due to administrator command'), {
      code: '57P01',
    });
    const { ctx } = context(() => Promise.reject(lost));
    await expect(
      executeStatement(ctx, 'SELECT a FROM t', options(new AbortController().signal), (e) =>
        mapPostgresError(e, ''),
      ),
    ).rejects.toMatchObject({ code: 'CONNECTION_LOST', retryable: true });
  });
});
