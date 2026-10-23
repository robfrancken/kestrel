import { defineHandlers } from '#core/server/handlers';
import { reviewService } from '../service';

// Whether a commit was signed off, as the release gate sees it (review Phase 2 plan §3.7). It only reads.

export default defineHandlers({
  'review.approvals.forCommit': (query, { services, signal }) =>
    reviewService(services).approvals.forCommit(query, signal),
});
