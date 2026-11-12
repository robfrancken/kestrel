import { BROWSER_BLOCKED_MAX } from '@suite/contracts';
import type { LedgerSink, LedgerUse } from '@suite/egress';

import type { AppStore } from '../store/types';

/**
 * The most refused hosts the Network ledger lists per review window, as many as its strip shows: its page can try any
 * host, so the others it tries aren't listed (security review of #585 and #586).
 */
export const REVIEW_WINDOW_BLOCKED_ROWS = BROWSER_BLOCKED_MAX;

/** The core's ledger sink: the app store's egress_ledger table (suite principles §3.4). */
export function storeLedgerSink(store: Pick<AppStore, 'egressLedger'>): LedgerSink {
  // Each review window's refused hosts listed so far. A window lasts one run, as its id does.
  const refused = new Map<string, Set<string>>();
  const listed = (use: LedgerUse): boolean => {
    const { source } = use.purpose;
    if (use.outcome !== 'blocked' || source.kind !== 'reviewWindow') return true;
    const key = `${use.protocol}://${use.host}:${use.port}`;
    const hosts = refused.get(source.id) ?? new Set<string>();
    refused.set(source.id, hosts);
    if (!hosts.has(key) && hosts.size >= REVIEW_WINDOW_BLOCKED_ROWS) return false;
    hosts.add(key);
    return true;
  };
  return {
    use: (use) => {
      if (listed(use)) store.egressLedger.record(use);
    },
    rows: () => store.egressLedger.list(),
  };
}
