import { pathGrantsOf } from '#core/files';
import { defineHandlers } from '#core/server/handlers';
import { reviewService } from '../service';

// Screenshots per step, kept locally without their metadata (review Phase 2 plan §3.4, REVIEW-11, REVIEW-12). Export
// writes only into a folder the user chose in main's folder dialog within the last hour: the grant is checked first.
export default defineHandlers({
  'review.evidence.add': (params, { services }) => reviewService(services).evidence.add(params),
  'review.evidence.list': ({ sessionId }, { services }) => reviewService(services).evidence.list(sessionId),
  'review.evidence.get': ({ evidenceId }, { services }) => reviewService(services).evidence.get(evidenceId),
  'review.evidence.remove': ({ evidenceId }, { services }) =>
    reviewService(services).evidence.remove(evidenceId),
  'review.evidence.export': async ({ sessionId, path }, { services }) => {
    const real = await pathGrantsOf(services).require(path, 'folder');
    return reviewService(services).evidence.export(sessionId, { chosen: path, real });
  },
});
