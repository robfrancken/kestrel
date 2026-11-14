import { defineHandlers } from '#core/server/handlers';
import { imagesOf } from '../images/wire';

// Image sites (2.73.0; review Phase 3 plan §3.5, WP 13.24): a pull request's image, by digest, as an untrusted site.
// The plan reads only; apply asks at `execute`, at least `confirm`, and runs pull, start and health; only the window
// that applied it may cancel its run.

export default defineHandlers({
  'sites.images.plan': (request, { services }) => imagesOf(services).plan(request),
  'sites.images.apply': ({ planId }, { services, origin, signal }) =>
    imagesOf(services).apply(planId, origin, signal),
  'sites.images.cancel': ({ runId }, { services, origin }) => imagesOf(services).cancel(runId, origin),
});
