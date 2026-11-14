import { suiteError } from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';

import { flag } from './options';

// What a connection's `file` opens (WP 5.4 plan §2.4): `:memory:`, a data file shown as one view in an in-memory
// database, or a DuckDB database file. The core has already replaced the path with its grant's real path.

export type DataReader = 'read_parquet' | 'read_csv' | 'read_json';

export type Target =
  | { kind: 'memory' }
  | { kind: 'database'; path: string; create: boolean }
  | { kind: 'data'; path: string; reader: DataReader };

/** The data files a connection opens as a table, by lower-cased extension. */
export const DATA_READERS: Readonly<Record<string, DataReader>> = {
  parquet: 'read_parquet',
  csv: 'read_csv',
  tsv: 'read_csv',
  json: 'read_json',
  jsonl: 'read_json',
  ndjson: 'read_json',
};

export function targetOf(params: Pick<ConnectParams, 'file' | 'options'>): Target {
  const path = params.file?.trim() ?? '';
  if (path === '') throw suiteError('INVALID_INPUT', 'A DuckDB connection needs a database or data file');
  if (path === ':memory:') return { kind: 'memory' };
  const extension = /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase() ?? '';
  const reader = DATA_READERS[extension];
  if (reader) return { kind: 'data', path, reader };
  return { kind: 'database', path, create: flag(params.options.create, false, 'create') };
}
