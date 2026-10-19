import type { CodeWrite } from '@suite/contracts';

// Query-lens design §6.2 "Writes": two runs' writes summaries (§5.4) side by side, per (connection, table, operation).

/** One (connection, table, operation) in either run: null on the side that didn't write it. */
export interface WriteDiff {
  /** Stable across runs, for the view to key its rows by. */
  key: string;
  before: CodeWrite | null;
  after: CodeWrite | null;
}

/**
 * The writes of both runs, in order of first appearance: the earlier run's, then the later run's new ones. A run
 * without a writes summary (null: not a Dry run, Apply or Write run) contributes nothing.
 */
export function diffWrites(
  before: readonly CodeWrite[] | null,
  after: readonly CodeWrite[] | null,
): WriteDiff[] {
  // The loader sums every statement per (connection, operation, table), so each side has one write per key.
  const rows = new Map<string, WriteDiff>();
  for (const write of before ?? []) {
    const key = keyOf(write);
    rows.set(key, { key, before: write, after: null });
  }
  for (const write of after ?? []) {
    const key = keyOf(write);
    const row = rows.get(key);
    if (row) row.after = write;
    else rows.set(key, { key, before: null, after: write });
  }
  return [...rows.values()];
}

function keyOf(write: CodeWrite): string {
  return JSON.stringify([write.connection, write.table, write.operation]);
}
