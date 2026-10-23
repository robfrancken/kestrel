import { toSuiteError, type ApprovalStatus, type SuiteError } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { HandoffArgs } from '#app/shell/types';
import { integration } from '../composables/context';

// The approval view (review Phase 2 plan §3.8, REVIEW-15): `review.approvalFor { branch?, sha? }` with the envelope's
// Project and environment asks review.approvals.forCommit, the lookup deploy's gate uses too, and the dialog shows the
// answer. A commit alone doesn't name its repository, so without a Project it asks nothing. It never writes.

export type ApprovalPayload = { sha?: string; branch?: string };

export interface ApprovalRequest {
  projectId: string | null;
  environmentKey: string | null;
  /** `sha` wins when the payload gives both. */
  ref: { sha: string } | { branch: string };
}

/** The ref a payload names; the catalogue's schema already refused one with neither. */
export const refOf = (payload: ApprovalPayload): ApprovalRequest['ref'] =>
  payload.sha !== undefined ? { sha: payload.sha } : { branch: payload.branch ?? '' };

export const useApprovalStore = defineStore('review.approval', () => {
  const request = shallowRef<ApprovalRequest | null>(null);
  const status = shallowRef<ApprovalStatus | null>(null);
  const error = shallowRef<SuiteError | null>(null);
  const loading = shallowRef(false);
  /** Each opening's number, so the dialog starts afresh and a late answer for an earlier one is dropped. */
  const seq = shallowRef(0);

  async function show(args: HandoffArgs<ApprovalPayload>): Promise<void> {
    const mine = ++seq.value;
    const ref = refOf(args.payload);
    const projectId = args.projectId ?? null;
    const environmentKey = projectId === null ? null : (args.environmentKey ?? null);
    request.value = { projectId, environmentKey, ref };
    status.value = null;
    error.value = null;
    if (projectId === null) return;
    loading.value = true;
    try {
      const found = await integration().core.review.approvals.forCommit({
        projectId,
        ...(environmentKey === null ? {} : { environmentKey }),
        ...ref,
      });
      if (mine === seq.value) status.value = found;
    } catch (failure) {
      if (mine === seq.value) error.value = toSuiteError(failure);
    } finally {
      if (mine === seq.value) loading.value = false;
    }
  }

  function close(): void {
    seq.value++;
    request.value = null;
    status.value = null;
    error.value = null;
    loading.value = false;
  }

  return { request, status, error, loading, seq, show, close };
});
