import { defineReleaseGate } from '#core/gates/registry';
import { gateMode } from './approvals';
import { reviewService } from './service';

// Review design §3.10 and the Phase 2 plan §3.7 (REVIEW-15): `review`'s release gate, found by the registry by this
// file's name. Its mode is the Project's `review.gates` for the environment (`off` gives no result); its check is
// review.approvals.forCommit for the deployed commit, so deploy's plan row and the approval view can't disagree.

export default defineReleaseGate({
  id: 'review',
  mode(req, services) {
    const mode = gateMode(services.store, req.projectId, req.environmentKey);
    return mode === 'off' ? null : mode;
  },
  check: (req, { services, mode, signal }) => reviewService(services).approvals.gate(req, mode, signal),
});
