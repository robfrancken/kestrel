import {
  isSuiteError,
  type CellValue,
  type ConfirmationRequired,
  type SuiteError,
  type ObjectRef,
  type RowChange,
} from '@suite/contracts';

import type { CoreClient, ServiceRegistry } from '../../shell/types';
import type { EditStore, Staged } from './store';
import { toRowChangesWithOrigin, type ChangeOrigin } from './to-row-changes';
import type { EditWarning } from './validate';

// Review, then commit (WP 2.2 item 6, spec 02 §5.13). The review showing edits.preview is the user's confirmation,
// so commit sends the preview's token straight away; only when the preview says the connection name must be typed
// does executionConfirm run first. What you review is what runs: commit sends exactly the previewed changes and
// refuses if anything was staged since. On success the staged state is cleared and the core's returned rows are
// handed back, mapped to the rows they came from; on failure everything stays staged.

export interface EditTarget {
  ref: ObjectRef;
  keyColumns: readonly string[];
}

export interface ReviewState {
  changes: RowChange[];
  origins: ChangeOrigin[];
  statements: string[];
  confirmation: ConfirmationRequired | null;
  warnings: EditWarning[];
  /** The staged snapshot the preview was made from. */
  snapshot: Staged;
}

export type CommitOutcome =
  | {
      status: 'applied';
      /** Updated source rows, with the values the database returned (or the staged ones when it returned none). */
      updated: { row: number; values: Record<string, CellValue> }[];
      /** Inserted rows by temporary id, with their real key when the database returned the row. */
      inserted: { id: string; key: Record<string, CellValue> | null; values: Record<string, CellValue> }[];
      deleted: number[];
    }
  | { status: 'cancelled' }
  /** Nothing ran: the changes differ from the preview, or the core wants a fresh review. */
  | { status: 'stale' }
  | { status: 'failed'; error: SuiteError };

export interface EditCommit {
  preview(): Promise<ReviewState>;
  commit(): Promise<CommitOutcome>;
  /** The current preview, if it still matches the staged changes. */
  current(): ReviewState | null;
  reset(): void;
}

const asSuiteError = (cause: unknown): SuiteError =>
  isSuiteError(cause)
    ? cause
    : { code: 'INTERNAL', message: cause instanceof Error ? cause.message : String(cause), retryable: false };

/** Staged values as plain cells (DEFAULT is the database's to fill). */
function plainValues(values: Record<string, unknown>): Record<string, CellValue> {
  const out: Record<string, CellValue> = {};
  for (const [name, value] of Object.entries(values))
    if (!(typeof value === 'object' && value !== null && '$default' in value)) out[name] = value as CellValue;
  return out;
}

export function createEditCommit(
  deps: { core: CoreClient; services: ServiceRegistry },
  store: EditStore,
  target: () => EditTarget,
): EditCommit {
  let previewed: ReviewState | null = null;

  const current = (): ReviewState | null =>
    previewed && previewed.snapshot === store.snapshot() ? previewed : null;

  return {
    current,
    reset() {
      previewed = null;
    },
    async preview() {
      previewed = null;
      const { ref, keyColumns } = target();
      const snapshot = store.snapshot();
      const entries = toRowChangesWithOrigin(snapshot, store.columns(), keyColumns);
      const changes = entries.map((e) => e.change);
      const { statements, confirmation } = await deps.core.edits.preview({ ref, changes });
      previewed = {
        changes,
        origins: entries.map((e) => e.origin),
        statements,
        confirmation,
        warnings: store.warnings(),
        snapshot,
      };
      return previewed;
    },
    async commit() {
      const review = current();
      if (!review) return { status: 'stale' };
      const { ref, keyColumns } = target();
      const { confirmation } = review;
      if (confirmation?.requireTypedName) {
        const confirmed = await deps.services
          .get('executionConfirm')
          .confirm({ ...confirmation, origin: 'grid' });
        if (!confirmed) return { status: 'cancelled' };
      }
      try {
        const result = await deps.core.edits.commit({
          ref,
          changes: review.changes,
          ...(confirmation ? { confirmationToken: confirmation.token } : {}),
        });
        // The token is spent either way.
        previewed = null;
        if (result.status !== 'applied') return { status: 'stale' };
        const returned = new Map(result.results.map((r) => [r.index, r.row]));
        const outcome: Extract<CommitOutcome, { status: 'applied' }> = {
          status: 'applied',
          updated: [],
          inserted: [],
          deleted: [],
        };
        review.changes.forEach((change, index) => {
          const origin = review.origins[index];
          const row = returned.get(index) ?? null;
          if (change.op === 'delete' && origin?.row !== null && origin) outcome.deleted.push(origin.row);
          else if (change.op === 'update' && origin && origin.row !== null)
            outcome.updated.push({ row: origin.row, values: row ?? plainValues(change.set) });
          else if (change.op === 'insert' && origin && origin.id !== null)
            outcome.inserted.push({
              id: origin.id,
              key:
                row && keyColumns.length > 0
                  ? Object.fromEntries(keyColumns.map((k) => [k, row[k] ?? null]))
                  : null,
              values: row ?? plainValues(change.values),
            });
        });
        store.discard();
        return outcome;
      } catch (cause) {
        previewed = null;
        return { status: 'failed', error: asSuiteError(cause) };
      }
    },
  };
}
