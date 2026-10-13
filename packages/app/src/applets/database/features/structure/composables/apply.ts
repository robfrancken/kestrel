import {
  isSuiteError,
  type ConfirmationRequired,
  type SuiteError,
  type StructureOperation,
} from '@suite/contracts';
import { shallowRef, type ShallowRef } from 'vue';

import type { FeatureContext } from '../../../../../shell/types';
import { plain } from '../types';

// Review, then apply (WP 2.4 item 3, spec 02 §5.13–5.14). The review dialog showing structure.preview is the user's
// confirmation, so apply sends the preview's token straight away; only when the preview says the connection name
// must be typed does executionConfirm run first. Apply refuses an operation that differs from the one previewed.

export interface PreviewState {
  op: StructureOperation;
  statements: string[];
  warnings: string[];
  transactional: boolean;
  confirmation: ConfirmationRequired | null;
}

export type ApplyOutcome =
  | { status: 'applied'; executed: number }
  | { status: 'cancelled' }
  /** Nothing ran: the operation changed after its preview, or the core wants a fresh review. */
  | { status: 'stale' }
  /** `executed`: how many statements stayed applied (data.executedStatements), when the core said. */
  | { status: 'failed'; error: SuiteError; executed: number | null; total: number };

export interface StructureApply {
  readonly state: ShallowRef<PreviewState | null>;
  preview(op: StructureOperation): Promise<PreviewState>;
  /** Whether `op` is exactly the previewed operation. */
  isCurrent(op: StructureOperation): boolean;
  apply(op: StructureOperation): Promise<ApplyOutcome>;
  reset(): void;
}

const keyOf = (op: StructureOperation): string => JSON.stringify(op);

const asSuiteError = (cause: unknown): SuiteError =>
  isSuiteError(cause) ? cause : { code: 'INTERNAL', message: String(cause), retryable: false };

export function createStructureApply(
  feature: FeatureContext,
  target: { connectionId: string; database: string | null },
): StructureApply {
  const state = shallowRef<PreviewState | null>(null);
  let previewedKey: string | null = null;

  const isCurrent = (op: StructureOperation): boolean => previewedKey !== null && previewedKey === keyOf(op);

  return {
    state,
    isCurrent,
    async preview(op) {
      const sent = plain(op);
      state.value = null;
      previewedKey = null;
      const result = await feature.core.structure.preview({ ...target, op: sent });
      const next: PreviewState = { op: sent, ...result };
      state.value = next;
      previewedKey = keyOf(sent);
      return next;
    },
    async apply(op) {
      const previewed = state.value;
      if (!previewed || !isCurrent(op)) return { status: 'stale' };
      const { confirmation } = previewed;
      if (confirmation?.requireTypedName) {
        const confirmed = await feature.services
          .get('executionConfirm')
          .confirm({ ...confirmation, origin: 'structure' });
        if (!confirmed) return { status: 'cancelled' };
      }
      try {
        const result = await feature.core.structure.apply({
          ...target,
          op: previewed.op,
          ...(confirmation ? { confirmationToken: confirmation.token } : {}),
        });
        state.value = null;
        previewedKey = null;
        if (result.status !== 'applied') return { status: 'stale' };
        return { status: 'applied', executed: result.executed };
      } catch (cause) {
        // The token was spent: anything further needs a fresh review.
        state.value = null;
        previewedKey = null;
        const error = asSuiteError(cause);
        const executed = error.data?.['executedStatements'];
        return {
          status: 'failed',
          error,
          executed: typeof executed === 'number' ? executed : null,
          total: previewed.statements.length,
        };
      }
    },
    reset() {
      state.value = null;
      previewedKey = null;
    },
  };
}
