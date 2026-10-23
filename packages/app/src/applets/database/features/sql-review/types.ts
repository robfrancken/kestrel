import type { SafetyReason } from '@suite/contracts';

/** The tab type, and its testid's prefix. */
export const SQL_REVIEW_TAB = 'sqlReview';

/** What database.openSqlReview carries (the catalogue's payload). */
export interface SqlReviewHandoff {
  sql: string;
  flags: { statement: number; reason: SafetyReason }[];
}

/**
 * The tab's payload: the hand-off's SQL and flags, where it came from for people ("shop · Production"), and the
 * environment's connection, which Open as a query uses; null when the environment has none.
 */
export interface SqlReviewPayload extends SqlReviewHandoff {
  context: string | null;
  connectionId: string | null;
}
