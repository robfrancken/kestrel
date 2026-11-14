import type { AppStore, ReviewEvidenceRow } from '#core/store/types';

// Review Phase 2 plan §3.4, "Retention" (Q7), and §1.2 item 11: a closed pull request's screenshots (and, from review
// Phase 3, its captures; from WP 14.14a, its findings) go review.evidence.retentionDays after it closed (when the
// watcher ticks and at core start); its sessions go after the longer of that and 90 days (on refresh and by the
// watcher), so pruning a session never takes its evidence before the retention the user chose.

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

/**
 * Deletes the captures (review Phase 3 plan §3.1.6) and findings (WP 14.14a) of pull requests closed longer than the
 * retention ago; how many of each.
 */
export const pruneRecords = (store: AppStore, now: Date): { captures: number; findings: number } => {
  const before = evidenceExpiresBefore(store, now);
  return {
    captures: store.reviewCaptures.removeClosedBefore(before),
    findings: store.reviewFindings.removeClosedBefore(before),
  };
};

/** Sessions of pull requests closed before this (ISO) are pruned. */
export const sessionsExpireBefore = (store: AppStore, now: Date): string =>
  daysBefore(now, Math.max(SESSION_DAYS_MIN, store.settings.get()['review.evidence.retentionDays']));
