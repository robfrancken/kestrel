import type { CellValue, ColumnMeta, QueryProgress } from '@suite/contracts';
import type { ConnectParams, ExecuteOptions } from '@suite/driver-api';

import { connectClickhouse } from '../src/connect';
import type { ClickhouseSession } from '../src/session';
import type { FakeClickhouse } from './support/fake-clickhouse';
import { params } from './support/params';

/** A session connected to `fake`, with the connect's own requests cleared from its calls. */
export async function connected(
  fake: FakeClickhouse,
  overrides: Partial<ConnectParams> = {},
): Promise<ClickhouseSession> {
  const session = await connectClickhouse(
    params({ fetch: fake.fetch, ...overrides }),
    new AbortController().signal,
  );
  fake.calls.length = 0;
  return session;
}

export interface Collected extends ExecuteOptions {
  columns: ColumnMeta[] | null;
  batches: CellValue[][][];
  notices: string[];
  progress: QueryProgress[];
}

/** ExecuteOptions that keep everything a statement hands back. */
export function collect(overrides: Partial<ExecuteOptions> = {}): Collected {
  const collected: Collected = {
    signal: new AbortController().signal,
    batchSize: 100,
    columns: null,
    batches: [],
    notices: [],
    progress: [],
    onColumns: (columns) => void (collected.columns = columns),
    onRows: (rows) => {
      collected.batches.push(rows);
      return Promise.resolve();
    },
    onNotice: (notice) => void collected.notices.push(notice),
    onProgress: (progress) => void collected.progress.push(progress),
    ...overrides,
  };
  return collected;
}
