import type { SuiteErrorException } from '@suite/contracts';

import type { AppStore } from '#core/store/types';

// The approve-once core of every program the user approves in a main dialog before it runs: the pre-connect command
// (Database 1.x amendment 2, runtime/pre-connect/confirm.ts) and the configured programs (ROB-121, approve.ts).
// Renderers have no route to `main.*`, so a compromised one can neither show nor answer the dialog, and approvals live
// in a core-only table (`program_approvals`) that no RPC method writes. Without a main process nothing is approved, so
// nothing runs. A native message box doesn't scroll, so what is too long to review is refused before anything is asked.
// A decline holds for the core's session (ROB-121, the security review of #115): the same hash is refused at once, so
// a compromised renderer, or a re-render loop, can't show the dialog over and over. A change to what is run gives a new
// hash, which asks again, and so does a restart: declines live in the core's memory, never in the store.

/** The most a dialog may show: characters and lines of the pieces it lists (an `Approval`'s `shown`). */
const CONFIRM_MAX_CHARACTERS = 2_048;
const CONFIRM_MAX_LINES = 40;

/**
 * How an approval can fail; each caller words its own error (`askOnce`). `declinedBefore`: the user declined this hash
 * earlier in the core's session, so nothing was asked (PROMPT_CANCELLED, with a hint to change it or restart).
 */
export type Refusal =
  'CANCELLED' | 'PROMPT_CANCELLED' | 'UNSUPPORTED' | 'tooLongToConfirm' | 'declinedBefore';

/** The most a dialog may show, for `tooLongToConfirm` messages. */
export const REVIEW_LIMIT = `over ${CONFIRM_MAX_CHARACTERS.toLocaleString('en')} characters or ${CONFIRM_MAX_LINES} lines`;

export interface Approval {
  /** The key the user's Run is stored under in `program_approvals`. */
  hash: string;
  /** What main's dialog lists, each on its own line. */
  shown: readonly string[];
  /** Aborts the question; the dialog closes. */
  signal: AbortSignal | undefined;
  /** Shows main's dialog. */
  ask(signal: AbortSignal | undefined): Promise<{ confirmed: unknown }>;
  /** The error for each way the approval can fail. */
  refused(reason: Refusal): SuiteErrorException;
}

/**
 * The hashes the user declined, per core: keyed by the store's approvals, one per core instance, which every caller
 * shares (also through a `Pick` of the store).
 */
const declined = new WeakMap<object, Set<string>>();

/** The hashes declined in this core's session. */
function declinedIn(store: Pick<AppStore, 'programApprovals'>): Set<string> {
  let hashes = declined.get(store.programApprovals);
  if (hashes === undefined) {
    hashes = new Set();
    declined.set(store.programApprovals, hashes);
  }
  return hashes;
}

/** Whether a dialog could show all of `shown` at once (security review M1; the schemas allow far more). */
function reviewable(shown: readonly string[]): boolean {
  const characters = shown.reduce((sum, piece) => sum + piece.length, 0);
  return shown.length <= CONFIRM_MAX_LINES && characters <= CONFIRM_MAX_CHARACTERS;
}

/**
 * The approve-once core of the pre-connect command and the configured programs (ROB-121): returns at once when the
 * hash was approved before, otherwise after the user chose Run in main's dialog, and only then stores the hash.
 * Rejects `refused('tooLongToConfirm')` without asking when the dialog would show over 2,048 characters or 40 lines,
 * PROMPT_CANCELLED when the user declined, `refused('declinedBefore')` without asking when they declined this hash
 * earlier in the core's session, CANCELLED when `signal` aborts, UNSUPPORTED when main can't ask (no main process, or
 * any other failure). Only a decline is remembered.
 */
export async function askOnce(approval: Approval, store: Pick<AppStore, 'programApprovals'>): Promise<void> {
  const { signal } = approval;
  if (signal?.aborted) throw approval.refused('CANCELLED');
  // Before the approvals: what no one could review never runs.
  if (!reviewable(approval.shown)) throw approval.refused('tooLongToConfirm');
  if (store.programApprovals.has(approval.hash)) return;
  const declinedHere = declinedIn(store);
  if (declinedHere.has(approval.hash)) throw approval.refused('declinedBefore');
  // The production client doesn't validate results, so the answer is typed loosely and only `true` approves.
  let confirmed: unknown;
  try {
    ({ confirmed } = await approval.ask(signal));
  } catch {
    if (signal?.aborted) throw approval.refused('CANCELLED');
    // Main's error is dropped: whatever it says, nothing can be approved here.
    throw approval.refused('UNSUPPORTED');
  }
  if (signal?.aborted) throw approval.refused('CANCELLED');
  if (confirmed !== true) {
    declinedHere.add(approval.hash);
    throw approval.refused('PROMPT_CANCELLED');
  }
  store.programApprovals.add(approval.hash);
}
