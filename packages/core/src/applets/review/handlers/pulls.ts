import { defineHandlers } from '#core/server/handlers';
import { reviewService } from '../service';

// Pull requests and their base branch's checklists (review design §2.1 items 4 and 6).
export default defineHandlers({
  'review.pulls.list': ({ repository, filter }, { services, signal }) =>
    reviewService(services).pulls.list(repository, filter, signal),
  'review.pulls.get': ({ repository, number }, { services, signal }) =>
    reviewService(services).pulls.get(repository, number, signal),
  'review.checklists.list': ({ repository, baseRef }, { services, signal }) =>
    reviewService(services).checklists(repository, baseRef, signal),
});
