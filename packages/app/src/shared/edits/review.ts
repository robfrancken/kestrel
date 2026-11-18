import type { EnvironmentTag, SuiteError } from '@suite/contracts';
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
  /** With `changes` (UI-4b): the fold the SQL sits behind, e.g. "Show the SQL that runs". */
  showSql?: string;
  /** A new row's line, in place of its key. */
  inserted?: string;
  /** A deleted row's line, after its key. */
  deleted?: string;
  /** A value set to the column's DEFAULT. */
  defaultValue?: string;
  /** With `changes` (UI-21): where they run, as chips under the title; the description is then for screen readers. */
  place?: { database: string; environment: EnvironmentTag | null };
}

type Translate = (key: string, params?: Record<string, unknown>, plural?: number) => string;

const format = (n: number): string => new Intl.NumberFormat().format(n);

/**
 * The dialog's labels from the owner's catalog under `prefix` (UI-4b, board NebReview): "Save 2 changes to orders?",
 * "In staging-shop, on Staging. They take effect as soon as you save." (the environment's name from the shell's
 * catalog; without a saved connection, no environment), then the changes in words and the SQL fold.
 */
export function reviewLabels(
  t: Translate,
  prefix: string,
  target: { count: number; table: string; database: string; environment: EnvironmentTag | null },
): ReviewLabels {
  const { count, table, database, environment } = target;
  const counted = (key: string): string => t(`${prefix}.${key}`, { count: format(count) }, count);
  return {
    title: t(`${prefix}.title`, { count: format(count), table }, count),
    description: environment
      ? t(`${prefix}.description`, { database, environment: t(`shell.environment.${environment}`) })
      : t(`${prefix}.descriptionNoEnvironment`, { database }),
    commit: counted('commit'),
    discard: counted('discard'),
    cancel: t(`${prefix}.cancel`),
    warnings: t(`${prefix}.warnings`),
    loading: t(`${prefix}.loading`),
    showSql: t(`${prefix}.showSql`),
    inserted: t(`${prefix}.inserted`),
    deleted: t(`${prefix}.deleted`),
    defaultValue: t(`${prefix}.defaultValue`),
    place: { database, environment },
  };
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
