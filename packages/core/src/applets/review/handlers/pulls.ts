import { defineHandlers, pendingHandlers } from '#core/server/handlers';
import { reviewService } from '../service';

// Pull requests and their base branch's checklists (review design §2.1 items 4 and 6). Home's list across repositories
// (review Phase 2 plan §3.8) lands in WP 14.13 (Phase 2 PR 4); until then it rejects UNSUPPORTED.
export default defineHandlers({
  ...pendingHandlers('14.13', ['review.pulls.toTest']),
  'review.pulls.list': ({ repository, filter }, { services, signal }) =>
    reviewService(services).pulls.list(repository, filter, signal),
  'review.pulls.get': ({ repository, number }, { services, signal }) =>
    reviewService(services).pulls.get(repository, number, signal),
  'review.checklists.list': ({ repository, baseRef }, { services, signal }) =>
    reviewService(services).checklists(repository, baseRef, signal),
});
