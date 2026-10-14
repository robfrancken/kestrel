import type { LedgerSink } from '@suite/egress';

import type { AppStore } from '../store/types';

/** The core's ledger sink: the app store's egress_ledger table (suite principles §3.4). */
export function storeLedgerSink(store: Pick<AppStore, 'egressLedger'>): LedgerSink {
  return {
    use: (use) => store.egressLedger.record(use),
    rows: () => store.egressLedger.list(),
  };
}
