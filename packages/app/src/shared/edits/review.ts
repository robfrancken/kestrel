import type { SuiteError } from '@suite/contracts';
import { shallowRef, type ShallowRef } from 'vue';

import type { CommitOutcome, EditCommit, ReviewState } from './commit';

// The review dialog's state (WP 2.2 item 6): open it to preview, then commit or discard. Labels come from the owner,
// localized there, because shared code has no locale catalog of its own (like the grid's `labels`).

export interface ReviewLabels {
  title: string;
  description: string;
  /** e.g. "Commit 3 changes". */
  commit: string;
  discard: string;
  cancel: string;
  warnings: string;
  loading: string;
}

export interface ReviewController {
  readonly open: ShallowRef<boolean>;
  readonly loading: ShallowRef<boolean>;
  readonly busy: ShallowRef<boolean>;
  readonly review: ShallowRef<ReviewState | null>;
  readonly error: ShallowRef<SuiteError | null>;
  /** Opens the dialog and previews the staged changes. */
  start(): Promise<void>;
  /** Commits the preview; the dialog closes when it applied and stays open with the error when it failed. */
  commit(): Promise<CommitOutcome>;
  close(): void;
}

const asError = (cause: unknown): SuiteError =>
  typeof cause === 'object' && cause !== null && 'code' in cause && 'message' in cause
    ? (cause as SuiteError)
    : { code: 'INTERNAL', message: cause instanceof Error ? cause.message : String(cause), retryable: false };

export function createReview(session: EditCommit): ReviewController {
  const open = shallowRef(false);
  const loading = shallowRef(false);
  const busy = shallowRef(false);
  const review = shallowRef<ReviewState | null>(null);
  const error = shallowRef<SuiteError | null>(null);

  async function start(): Promise<void> {
    open.value = true;
    loading.value = true;
    error.value = null;
    review.value = null;
    try {
      review.value = await session.preview();
    } catch (cause) {
      error.value = asError(cause);
    } finally {
      loading.value = false;
    }
  }

  return {
    open,
    loading,
    busy,
    review,
    error,
    start,
    async commit() {
      busy.value = true;
      error.value = null;
      try {
        const outcome = await session.commit();
        if (outcome.status === 'applied') {
          open.value = false;
          review.value = null;
        } else if (outcome.status === 'failed') error.value = outcome.error;
        else if (outcome.status === 'stale') await start();
        return outcome;
      } finally {
        busy.value = false;
      }
    },
    close() {
      open.value = false;
      review.value = null;
      error.value = null;
      session.reset();
    },
  };
}
