import type { EgressProtocol, EgressPurpose, LedgerEntry } from '@suite/contracts';

import { sourceKey } from './rules';

// The Network ledger's rows (suite principles §3.4): one per host, port, protocol, applet and source, counting the
// connections made and the attempts refused. Host and port only: never a path, query string, user or password.

export interface LedgerUse {
  host: string;
  port: number;
  protocol: EgressProtocol;
  purpose: EgressPurpose;
  at: string;
  outcome: 'connected' | 'blocked';
}

/** A ledger row as a sink keeps it: the gate adds whether it's allowed now, and owners add their names. */
export type LedgerRow = Omit<LedgerEntry, 'sourceName' | 'allowed'>;

/** Where a gate writes its rows: the core's store, the main process's file, an array in tests. */
export interface LedgerSink {
  use(entry: LedgerUse): void;
  rows(): LedgerRow[];
}

/** The identity of a row: what a sink upserts on. */
export const rowKey = (row: Pick<LedgerRow, 'host' | 'port' | 'protocol' | 'applet' | 'source'>): string =>
  JSON.stringify([row.host, row.port, row.protocol, row.applet, sourceKey(row.source)]);

/** Applies one use to a row (or starts it): counts accumulate, firstSeen stays, the latest reason wins. */
export function applyUse(row: LedgerRow | undefined, use: LedgerUse): LedgerRow {
  const connected = use.outcome === 'connected' ? 1 : 0;
  return {
    host: use.host,
    port: use.port,
    protocol: use.protocol,
    applet: use.purpose.applet,
    reason: use.purpose.reason,
    source: use.purpose.source,
    firstSeen: row?.firstSeen ?? use.at,
    lastUsed: use.at,
    count: (row?.count ?? 0) + connected,
    blocked: (row?.blocked ?? 0) + (1 - connected),
  };
}

/** A sink in memory: tests, and the main process's rows before they reach its file. */
export function memoryLedgerSink(initial: LedgerRow[] = []): LedgerSink {
  const rows = new Map(initial.map((row) => [rowKey(row), row]));
  return {
    use(use) {
      const key = rowKey({ ...use, applet: use.purpose.applet, source: use.purpose.source });
      rows.set(key, applyUse(rows.get(key), use));
    },
    rows: () => [...rows.values()].map((row) => ({ ...row })),
  };
}
