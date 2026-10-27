import type { AppStore, ReviewEvidenceRow } from '#core/store/types';

// Review Phase 2 plan §3.4, "Retention" (Q7), and §1.2 item 11: a closed pull request's screenshots (and, from review
// Phase 3, its captures) go review.evidence.retentionDays after it closed (when the watcher ticks and at core start);
// its sessions go after the longer of that and 90 days (on refresh and by the watcher), so pruning a session never
// takes its evidence before the retention the user chose.

const DAY_MS = 24 * 60 * 60 * 1000;
/** Sessions of closed pull requests are kept at least this long, for their history. */
const SESSION_DAYS_MIN = 90;

const daysBefore = (now: Date, days: number): string => new Date(now.getTime() - days * DAY_MS).toISOString();

/** Screenshots and captures of pull requests closed before this (ISO) are deleted. */
const evidenceExpiresBefore = (store: AppStore, now: Date): string =>
  daysBefore(now, store.settings.get()['review.evidence.retentionDays']);

/** The screenshots of pull requests closed longer than the retention ago. */
export const expiredEvidence = (store: AppStore, now: Date): ReviewEvidenceRow[] =>
  store.reviewEvidence.olderThan(evidenceExpiresBefore(store, now));

/** Review Phase 3 plan §3.1.6: deletes the captures of pull requests closed longer than the retention ago; how many. */
export const pruneCaptures = (store: AppStore, now: Date): number =>
  store.reviewCaptures.removeClosedBefore(evidenceExpiresBefore(store, now));

/** Sessions of pull requests closed before this (ISO) are pruned. */
export const sessionsExpireBefore = (store: AppStore, now: Date): string =>
  daysBefore(now, Math.max(SESSION_DAYS_MIN, store.settings.get()['review.evidence.retentionDays']));
