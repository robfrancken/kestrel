import type { LedgerUse } from './ledger';

// A process-wide view of every use any gate in this process records, for the network recorder (@suite/egress/testing).
// Nothing listens unless a test, or a test build with SUITE_EGRESS_RECORD, installs the recorder.

type Tap = (use: LedgerUse) => void;

const taps = new Set<Tap>();

export function tapUse(use: LedgerUse): void {
  for (const tap of taps) tap(use);
}

/** Starts listening; the returned function stops. */
export function addTap(tap: Tap): () => void {
  taps.add(tap);
  return () => taps.delete(tap);
}
