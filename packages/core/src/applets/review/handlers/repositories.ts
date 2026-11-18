import { defineHandlers } from '#core/server/handlers';
import { reviewService } from '../service';

// Choosing a repository (review design §2.1 item 3): a Project's, or one typed as owner/name or a URL.
export default defineHandlers({
  'review.repositories.resolve': (params, { services, signal }) =>
    reviewService(services).repositories.resolve(params, signal),
  'review.repositories.list': ({ accountId }, { services, signal }) =>
    reviewService(services).repositories.list(accountId, signal),
});
