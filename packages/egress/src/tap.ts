import type { LedgerUse } from './ledger';

// Process-wide hooks for tests and test builds (@suite/egress/testing): a view of every use any gate in this process
// records, for the network recorder, and the listed-loopback default. Nothing listens and nothing is listed unless a
// test, or a test build (SUITE_EGRESS_RECORD, SUITE_EGRESS_LOOPBACK=listed), turns them on.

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

let loopbackListed = false;

/** What a gate that doesn't choose does with loopback connections. */
export const defaultLoopback = (): 'exempt' | 'listed' => (loopbackListed ? 'listed' : 'exempt');

export function setLoopbackListed(listed: boolean): void {
  loopbackListed = listed;
}
